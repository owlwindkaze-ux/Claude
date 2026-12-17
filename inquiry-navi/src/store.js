'use strict';
const {
  STATUSES, PRIORITIES, CHANNELS, LABEL, HttpError,
  todayStr, addDays, diffDays, isValidDate,
} = require('./db');

const PRIORITY_RANK = "CASE i.priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END";

function nowIso() {
  return new Date().toISOString();
}

function tx(db, fn) {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

// ---------- 入力検証 ----------

function str(v, name, max, { required = false } = {}) {
  if (v === undefined || v === null) v = '';
  if (typeof v !== 'string') throw new HttpError(400, `${name}は文字列で入力してください`);
  v = v.trim();
  if (required && !v) throw new HttpError(400, `${name}は必須です`);
  if (v.length > max) throw new HttpError(400, `${name}は${max}文字以内で入力してください`);
  return v;
}

function oneOf(v, list, name) {
  if (!list.includes(v)) throw new HttpError(400, `${name}の値が正しくありません`);
  return v;
}

function dateOrNull(v, name) {
  if (v === undefined || v === null || v === '') return null;
  if (!isValidDate(v)) throw new HttpError(400, `${name}は YYYY-MM-DD 形式の正しい日付で入力してください`);
  return v;
}

function checkAssignee(db, v) {
  if (v === undefined || v === null || v === '') return null;
  const id = Number(v);
  if (!Number.isInteger(id)) throw new HttpError(400, '担当者の値が正しくありません');
  if (!db.prepare('SELECT 1 FROM assignees WHERE id = ?').get(id)) {
    throw new HttpError(400, '指定された担当者が存在しません');
  }
  return id;
}

function parseId(v) {
  const id = Number(v);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, '見つかりません');
  return id;
}

// ---------- 整形 ----------

function decorate(row, today) {
  const open = row.status !== 'done';
  const daysLeft = row.due_date ? diffDays(row.due_date, today) : null;
  return {
    ...row,
    overdue: Boolean(open && daysLeft !== null && daysLeft < 0),
    days_left: open ? daysLeft : null,
  };
}

const SELECT_INQ = `
  SELECT i.*, a.name AS assignee_name
  FROM inquiries i LEFT JOIN assignees a ON a.id = i.assignee_id`;

// ---------- 担当者 ----------

function listAssignees(db) {
  return db.prepare('SELECT id, name, active FROM assignees ORDER BY active DESC, id').all();
}

function createAssignee(db, input) {
  const name = str(input.name, '担当者名', 30, { required: true });
  try {
    const r = db.prepare('INSERT INTO assignees (name) VALUES (?)').run(name);
    return db.prepare('SELECT id, name, active FROM assignees WHERE id = ?').get(Number(r.lastInsertRowid));
  } catch (e) {
    if (/UNIQUE/i.test(String(e.message))) throw new HttpError(409, '同じ名前の担当者が既にいます');
    throw e;
  }
}

function updateAssignee(db, idRaw, input) {
  const id = parseId(idRaw);
  const cur = db.prepare('SELECT * FROM assignees WHERE id = ?').get(id);
  if (!cur) throw new HttpError(404, '担当者が見つかりません');
  const name = input.name === undefined ? cur.name : str(input.name, '担当者名', 30, { required: true });
  const active = input.active === undefined ? cur.active : input.active ? 1 : 0;
  try {
    db.prepare('UPDATE assignees SET name = ?, active = ? WHERE id = ?').run(name, active, id);
  } catch (e) {
    if (/UNIQUE/i.test(String(e.message))) throw new HttpError(409, '同じ名前の担当者が既にいます');
    throw e;
  }
  return db.prepare('SELECT id, name, active FROM assignees WHERE id = ?').get(id);
}

// ---------- 問い合わせ ----------

function buildFilter(query) {
  const where = [];
  const params = [];
  const today = todayStr();

  const q = (query.q || '').trim();
  if (q) {
    const like = `%${q.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
    where.push(`(i.title LIKE ? ESCAPE '\\' OR i.customer LIKE ? ESCAPE '\\' OR i.contact LIKE ? ESCAPE '\\' OR i.body LIKE ? ESCAPE '\\')`);
    params.push(like, like, like, like);
  }

  const status = query.status || '';
  if (status === 'open') where.push("i.status <> 'done'");
  else if (status) {
    const list = status.split(',').filter((s) => STATUSES.includes(s));
    if (list.length) {
      where.push(`i.status IN (${list.map(() => '?').join(',')})`);
      params.push(...list);
    }
  }

  const assignee = query.assignee || '';
  if (assignee === 'none') where.push('i.assignee_id IS NULL');
  else if (assignee && Number.isInteger(Number(assignee))) {
    where.push('i.assignee_id = ?');
    params.push(Number(assignee));
  }

  if (query.priority && PRIORITIES.includes(query.priority)) {
    where.push('i.priority = ?');
    params.push(query.priority);
  }

  if (query.overdue === '1') {
    where.push("i.status <> 'done' AND i.due_date IS NOT NULL AND i.due_date < ?");
    params.push(today);
  }
  if (query.due === 'today') {
    where.push("i.status <> 'done' AND i.due_date = ?");
    params.push(today);
  }
  if (query.due === 'week') {
    where.push("i.status <> 'done' AND i.due_date >= ? AND i.due_date <= ?");
    params.push(today, addDays(today, 7));
  }

  const orders = {
    due: `(i.status = 'done') ASC, (i.due_date IS NULL) ASC, i.due_date ASC, ${PRIORITY_RANK} ASC, i.id ASC`,
    priority: `(i.status = 'done') ASC, ${PRIORITY_RANK} ASC, (i.due_date IS NULL) ASC, i.due_date ASC, i.id ASC`,
    updated: 'i.updated_at DESC, i.id DESC',
    created: 'i.created_at DESC, i.id DESC',
  };
  const order = orders[query.sort] || orders.due;

  return {
    sql: where.length ? `WHERE ${where.join(' AND ')}` : '',
    params, order, today,
  };
}

function listInquiries(db, query = {}) {
  const f = buildFilter(query);
  const rows = db.prepare(`${SELECT_INQ} ${f.sql} ORDER BY ${f.order}`).all(...f.params);
  return rows.map((r) => decorate(r, f.today));
}

function getInquiry(db, idRaw) {
  const id = parseId(idRaw);
  const row = db.prepare(`${SELECT_INQ} WHERE i.id = ?`).get(id);
  if (!row) throw new HttpError(404, '問い合わせが見つかりません');
  const history = db.prepare('SELECT * FROM history WHERE inquiry_id = ? ORDER BY id DESC').all(id);
  return { ...decorate(row, todayStr()), history };
}

function addHistory(db, inquiryId, kind, body, actor) {
  db.prepare('INSERT INTO history (inquiry_id, kind, body, actor, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(inquiryId, kind, body, actor, nowIso());
}

function createInquiry(db, input, actor) {
  const now = nowIso();
  const data = {
    title: str(input.title, '件名', 120, { required: true }),
    customer: str(input.customer, '顧客名', 80),
    contact: str(input.contact, '連絡先', 120),
    channel: oneOf(input.channel || 'phone', CHANNELS, '受付方法'),
    body: str(input.body, '内容', 4000),
    assignee_id: checkAssignee(db, input.assignee_id),
    priority: oneOf(input.priority || 'medium', PRIORITIES, '優先度'),
    status: oneOf(input.status || 'new', STATUSES, '対応状況'),
    due_date: dateOrNull(input.due_date, '回答期限'),
    received_at: dateOrNull(input.received_at, '受付日') || todayStr(),
  };
  return tx(db, () => {
    const r = db.prepare(`INSERT INTO inquiries
      (title, customer, contact, channel, body, assignee_id, priority, status, due_date, received_at, created_at, updated_at, closed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(data.title, data.customer, data.contact, data.channel, data.body, data.assignee_id,
        data.priority, data.status, data.due_date, data.received_at, now, now,
        data.status === 'done' ? now : null);
    const id = Number(r.lastInsertRowid);
    addHistory(db, id, 'system', '問い合わせを登録しました', actor);
    return getInquiry(db, id);
  });
}

function updateInquiry(db, idRaw, input, actor) {
  const id = parseId(idRaw);
  const cur = db.prepare('SELECT * FROM inquiries WHERE id = ?').get(id);
  if (!cur) throw new HttpError(404, '問い合わせが見つかりません');

  const has = (k) => Object.prototype.hasOwnProperty.call(input, k);
  const next = { ...cur };
  if (has('title')) next.title = str(input.title, '件名', 120, { required: true });
  if (has('customer')) next.customer = str(input.customer, '顧客名', 80);
  if (has('contact')) next.contact = str(input.contact, '連絡先', 120);
  if (has('channel')) next.channel = oneOf(input.channel, CHANNELS, '受付方法');
  if (has('body')) next.body = str(input.body, '内容', 4000);
  if (has('assignee_id')) next.assignee_id = checkAssignee(db, input.assignee_id);
  if (has('priority')) next.priority = oneOf(input.priority, PRIORITIES, '優先度');
  if (has('status')) next.status = oneOf(input.status, STATUSES, '対応状況');
  if (has('due_date')) next.due_date = dateOrNull(input.due_date, '回答期限');
  if (has('received_at')) next.received_at = dateOrNull(input.received_at, '受付日') || cur.received_at;

  const now = nowIso();
  if (next.status === 'done' && cur.status !== 'done') next.closed_at = now;
  if (next.status !== 'done') next.closed_at = null;

  const nameOf = (aid) => (aid ? db.prepare('SELECT name FROM assignees WHERE id = ?').get(aid)?.name : null) || '未割当';
  const notes = [];
  if (next.status !== cur.status) notes.push(`対応状況：${LABEL.status[cur.status]} → ${LABEL.status[next.status]}`);
  if (next.assignee_id !== cur.assignee_id) notes.push(`担当者：${nameOf(cur.assignee_id)} → ${nameOf(next.assignee_id)}`);
  if (next.priority !== cur.priority) notes.push(`優先度：${LABEL.priority[cur.priority]} → ${LABEL.priority[next.priority]}`);
  if (next.due_date !== cur.due_date) notes.push(`回答期限：${cur.due_date || '未設定'} → ${next.due_date || '未設定'}`);
  const edited = ['title', 'customer', 'contact', 'channel', 'body', 'received_at'].some((k) => next[k] !== cur[k]);
  if (edited) notes.push('内容を編集しました');

  return tx(db, () => {
    db.prepare(`UPDATE inquiries SET title=?, customer=?, contact=?, channel=?, body=?, assignee_id=?,
      priority=?, status=?, due_date=?, received_at=?, updated_at=?, closed_at=? WHERE id=?`)
      .run(next.title, next.customer, next.contact, next.channel, next.body, next.assignee_id,
        next.priority, next.status, next.due_date, next.received_at, notes.length ? now : cur.updated_at,
        next.closed_at, id);
    for (const n of notes) addHistory(db, id, 'system', n, actor);
    return getInquiry(db, id);
  });
}

function deleteInquiry(db, idRaw) {
  const id = parseId(idRaw);
  const r = db.prepare('DELETE FROM inquiries WHERE id = ?').run(id);
  if (!Number(r.changes)) throw new HttpError(404, '問い合わせが見つかりません');
}

function addNote(db, idRaw, input, actor) {
  const id = parseId(idRaw);
  if (!db.prepare('SELECT 1 FROM inquiries WHERE id = ?').get(id)) {
    throw new HttpError(404, '問い合わせが見つかりません');
  }
  const body = str(input.body, 'メモ', 2000, { required: true });
  tx(db, () => {
    addHistory(db, id, 'note', body, actor);
    db.prepare('UPDATE inquiries SET updated_at = ? WHERE id = ?').run(nowIso(), id);
  });
  return getInquiry(db, id);
}

// ---------- 集計 ----------

function stats(db) {
  const today = todayStr();
  const week = addDays(today, 7);
  const one = (sql, ...p) => Number(db.prepare(sql).get(...p).c);

  const byStatus = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  for (const r of db.prepare('SELECT status, COUNT(*) AS c FROM inquiries GROUP BY status').all()) {
    byStatus[r.status] = Number(r.c);
  }

  const sevenAgo = addDays(today, -6) + 'T00:00:00.000Z';
  const cards = {
    total: Object.values(byStatus).reduce((a, b) => a + b, 0),
    new: byStatus.new,
    in_progress: byStatus.in_progress,
    waiting: byStatus.waiting,
    active: byStatus.in_progress + byStatus.waiting,
    overdue: one("SELECT COUNT(*) c FROM inquiries WHERE status <> 'done' AND due_date < ?", today),
    due_today: one("SELECT COUNT(*) c FROM inquiries WHERE status <> 'done' AND due_date = ?", today),
    done_7d: one("SELECT COUNT(*) c FROM inquiries WHERE status = 'done' AND closed_at >= ?", sevenAgo),
    unassigned: one("SELECT COUNT(*) c FROM inquiries WHERE status <> 'done' AND assignee_id IS NULL"),
  };

  const byAssignee = db.prepare(`
    SELECT a.id, a.name,
      SUM(CASE WHEN i.status = 'new' THEN 1 ELSE 0 END) AS new,
      SUM(CASE WHEN i.status = 'in_progress' THEN 1 ELSE 0 END) AS in_progress,
      SUM(CASE WHEN i.status = 'waiting' THEN 1 ELSE 0 END) AS waiting,
      SUM(CASE WHEN i.status <> 'done' AND i.due_date < ? THEN 1 ELSE 0 END) AS overdue
    FROM assignees a LEFT JOIN inquiries i ON i.assignee_id = a.id
    WHERE a.active = 1 OR i.id IS NOT NULL
    GROUP BY a.id ORDER BY a.id`).all(today)
    .map((r) => ({ id: r.id, name: r.name, new: Number(r.new || 0), in_progress: Number(r.in_progress || 0), waiting: Number(r.waiting || 0), overdue: Number(r.overdue || 0) }));
  const un = db.prepare(`
    SELECT SUM(CASE WHEN status='new' THEN 1 ELSE 0 END) AS new,
      SUM(CASE WHEN status='in_progress' THEN 1 ELSE 0 END) AS in_progress,
      SUM(CASE WHEN status='waiting' THEN 1 ELSE 0 END) AS waiting,
      SUM(CASE WHEN status <> 'done' AND due_date < ? THEN 1 ELSE 0 END) AS overdue
    FROM inquiries WHERE assignee_id IS NULL`).get(today);
  if (Number(un.new || 0) + Number(un.in_progress || 0) + Number(un.waiting || 0) > 0) {
    byAssignee.push({ id: null, name: '未割当', new: Number(un.new || 0), in_progress: Number(un.in_progress || 0), waiting: Number(un.waiting || 0), overdue: Number(un.overdue || 0) });
  }

  const bucket = (cond, ...p) => one(`SELECT COUNT(*) c FROM inquiries WHERE status <> 'done' AND ${cond}`, ...p);
  const dueBuckets = [
    { key: 'overdue', label: '期限超過', count: bucket('due_date < ?', today) },
    { key: 'today', label: '今日', count: bucket('due_date = ?', today) },
    { key: 'd1_3', label: '1〜3日', count: bucket('due_date >= ? AND due_date <= ?', addDays(today, 1), addDays(today, 3)) },
    { key: 'd4_7', label: '4〜7日', count: bucket('due_date >= ? AND due_date <= ?', addDays(today, 4), week) },
    { key: 'later', label: '8日〜', count: bucket('due_date > ?', week) },
    { key: 'none', label: '未設定', count: bucket('due_date IS NULL') },
  ];

  const urgent = db.prepare(`${SELECT_INQ}
    WHERE i.status <> 'done' AND i.due_date IS NOT NULL AND i.due_date <= ?
    ORDER BY i.due_date ASC, ${PRIORITY_RANK} ASC, i.id ASC LIMIT 8`).all(today)
    .map((r) => decorate(r, today));

  return { today, cards, byStatus, byAssignee, dueBuckets, urgent };
}

// ---------- CSV / バックアップ ----------

function csvCell(v) {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // 数式インジェクション対策
  return `"${s.replace(/"/g, '""')}"`;
}

function toCsv(db, query = {}) {
  const rows = listInquiries(db, query);
  const head = ['ID', '件名', '顧客名', '連絡先', '受付方法', '内容', '担当者', '優先度', '回答期限', '対応状況', '期限超過', '受付日', '登録日時', '更新日時', '完了日時'];
  const lines = [head.map(csvCell).join(',')];
  for (const r of rows) {
    lines.push([
      r.id, r.title, r.customer, r.contact, LABEL.channel[r.channel], r.body,
      r.assignee_name || '未割当', LABEL.priority[r.priority], r.due_date || '',
      LABEL.status[r.status], r.overdue ? '超過' : '', r.received_at,
      r.created_at, r.updated_at, r.closed_at || '',
    ].map(csvCell).join(','));
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

function dumpAll(db) {
  return {
    app: 'inquiry-navi',
    version: 1,
    exported_at: nowIso(),
    assignees: db.prepare('SELECT id, name, active FROM assignees ORDER BY id').all(),
    inquiries: db.prepare('SELECT * FROM inquiries ORDER BY id').all(),
    history: db.prepare('SELECT * FROM history ORDER BY id').all(),
  };
}

function restoreAll(db, data) {
  if (!data || data.app !== 'inquiry-navi' || data.version !== 1
    || !Array.isArray(data.assignees) || !Array.isArray(data.inquiries) || !Array.isArray(data.history)) {
    throw new HttpError(400, 'このアプリのバックアップファイルではありません');
  }
  const int = (v, name) => {
    if (!Number.isInteger(v)) throw new HttpError(400, `バックアップの${name}が正しくありません`);
    return v;
  };
  const ts = (v, name) => {
    if (typeof v !== 'string' || Number.isNaN(Date.parse(v))) throw new HttpError(400, `バックアップの${name}が正しくありません`);
    return v;
  };
  const assigneeIds = new Set();
  const inquiryIds = new Set();

  // 先に全件を検証してから、1トランザクションで入れ替える
  const assignees = data.assignees.map((a) => {
    const id = int(a.id, '担当者ID');
    assigneeIds.add(id);
    return [id, str(a.name, '担当者名', 30, { required: true }), a.active ? 1 : 0];
  });
  const inquiries = data.inquiries.map((r) => {
    const id = int(r.id, '問い合わせID');
    inquiryIds.add(id);
    const aid = r.assignee_id === null || r.assignee_id === undefined ? null : int(r.assignee_id, '担当者ID');
    return [
      id, str(r.title, '件名', 120, { required: true }), str(r.customer, '顧客名', 80), str(r.contact, '連絡先', 120),
      oneOf(r.channel, CHANNELS, '受付方法'), str(r.body, '内容', 4000),
      aid !== null && assigneeIds.has(aid) ? aid : null,
      oneOf(r.priority, PRIORITIES, '優先度'), oneOf(r.status, STATUSES, '対応状況'),
      dateOrNull(r.due_date, '回答期限'), dateOrNull(r.received_at, '受付日') || todayStr(),
      ts(r.created_at, '登録日時'), ts(r.updated_at, '更新日時'), r.closed_at ? ts(r.closed_at, '完了日時') : null,
    ];
  });
  const history = data.history
    .filter((h) => inquiryIds.has(h.inquiry_id))
    .map((h) => [int(h.id, '履歴ID'), h.inquiry_id, ['note', 'system'].includes(h.kind) ? h.kind : 'note',
      str(h.body, '履歴', 4000, { required: true }), str(h.actor, '操作者', 40), ts(h.created_at, '履歴日時')]);

  tx(db, () => {
    db.exec('DELETE FROM history; DELETE FROM inquiries; DELETE FROM assignees;');
    const ia = db.prepare('INSERT INTO assignees (id, name, active) VALUES (?, ?, ?)');
    for (const a of assignees) ia.run(...a);
    const ii = db.prepare(`INSERT INTO inquiries
      (id, title, customer, contact, channel, body, assignee_id, priority, status, due_date, received_at, created_at, updated_at, closed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const r of inquiries) ii.run(...r);
    const ih = db.prepare('INSERT INTO history (id, inquiry_id, kind, body, actor, created_at) VALUES (?, ?, ?, ?, ?, ?)');
    for (const h of history) ih.run(...h);
  });
  return { assignees: assignees.length, inquiries: inquiries.length, history: history.length };
}

module.exports = {
  listAssignees, createAssignee, updateAssignee,
  listInquiries, getInquiry, createInquiry, updateInquiry, deleteInquiry, addNote,
  stats, toCsv, dumpAll, restoreAll,
};
