'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../src/server');
const { seedSample } = require('../src/seed');
const { todayStr, addDays } = require('../src/db');

let server, base, db, tmp;
const H = { 'Content-Type': 'application/json', 'X-Operator': encodeURIComponent('テスト太郎') };

async function call(method, url, body, headers = H) {
  const res = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* csv など */ }
  return { status: res.status, json, text, headers: res.headers };
}

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'inq-'));
  ({ server, db } = createApp({ dbFile: ':memory:', backupDir: path.join(tmp, 'backups') }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  seedSample(db);
});
after(() => { server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('サンプルデータが入っている', async () => {
  const list = await call('GET', '/api/inquiries');
  assert.equal(list.status, 200);
  assert.ok(list.json.length >= 20);
  const a = await call('GET', '/api/assignees');
  assert.equal(a.json.length, 4);
});

test('登録→取得→編集→削除と履歴の自動記録', async () => {
  const today = todayStr();
  const c = await call('POST', '/api/inquiries', { title: '<b>テスト</b>', customer: '架空商事', priority: 'high', due_date: addDays(today, 2), assignee_id: 1 });
  assert.equal(c.status, 201);
  const id = c.json.id;
  assert.equal(c.json.title, '<b>テスト</b>'); // そのまま保存（表示側でエスケープ）
  assert.equal(c.json.status, 'new');
  assert.equal(c.json.overdue, false);
  assert.equal(c.json.history[0].actor, 'テスト太郎');

  const u = await call('PUT', `/api/inquiries/${id}`, { status: 'in_progress', assignee_id: 2, due_date: addDays(today, -1) });
  assert.equal(u.status, 200);
  assert.equal(u.json.overdue, true);
  assert.equal(u.json.days_left, -1);
  const bodies = u.json.history.map((h) => h.body);
  assert.ok(bodies.some((b) => b.includes('未対応 → 対応中')));
  assert.ok(bodies.some((b) => b.startsWith('担当者：')));
  assert.ok(bodies.some((b) => b.startsWith('回答期限：')));

  const n = await call('POST', `/api/inquiries/${id}/history`, { body: '電話で折り返しました' });
  assert.equal(n.status, 201);
  assert.equal(n.json.history[0].body, '電話で折り返しました');
  assert.equal(n.json.history[0].kind, 'note');

  const done = await call('PUT', `/api/inquiries/${id}`, { status: 'done' });
  assert.equal(done.json.overdue, false);
  assert.ok(done.json.closed_at);
  const reopen = await call('PUT', `/api/inquiries/${id}`, { status: 'waiting' });
  assert.equal(reopen.json.closed_at, null);

  const d = await call('DELETE', `/api/inquiries/${id}`);
  assert.equal(d.status, 200);
  assert.equal((await call('GET', `/api/inquiries/${id}`)).status, 404);
});

test('入力検証', async () => {
  assert.equal((await call('POST', '/api/inquiries', { title: '' })).status, 400);
  assert.equal((await call('POST', '/api/inquiries', { title: 'x', status: 'bad' })).status, 400);
  assert.equal((await call('POST', '/api/inquiries', { title: 'x', due_date: '2026-02-30' })).status, 400);
  assert.equal((await call('POST', '/api/inquiries', { title: 'x', assignee_id: 9999 })).status, 400);
  assert.equal((await call('POST', '/api/inquiries', { title: 'x'.repeat(121) })).status, 400);
  assert.equal((await call('POST', '/api/inquiries', { title: 'x' }, { 'Content-Type': 'application/json' })).status, 400); // 操作者なし
  assert.equal((await call('POST', '/api/inquiries', { title: 'x' }, { 'X-Operator': 'a', 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await call('PUT', '/api/inquiries/99999', { title: 'x' })).status, 404);
});

test('検索・絞り込み・期限超過', async () => {
  const all = (await call('GET', '/api/inquiries')).json;
  const overdue = (await call('GET', '/api/inquiries?overdue=1')).json;
  assert.ok(overdue.length > 0);
  assert.ok(overdue.every((r) => r.overdue && r.status !== 'done'));
  assert.equal(overdue.length, all.filter((r) => r.overdue).length);

  const open = (await call('GET', '/api/inquiries?status=open')).json;
  assert.ok(open.every((r) => r.status !== 'done'));
  const two = (await call('GET', '/api/inquiries?status=new,waiting')).json;
  assert.ok(two.every((r) => ['new', 'waiting'].includes(r.status)));

  const none = (await call('GET', '/api/inquiries?assignee=none')).json;
  assert.ok(none.length > 0 && none.every((r) => r.assignee_id === null));
  const a1 = (await call('GET', '/api/inquiries?assignee=1')).json;
  assert.ok(a1.every((r) => r.assignee_id === 1));

  const hit = (await call('GET', '/api/inquiries?q=' + encodeURIComponent('請求書'))).json;
  assert.ok(hit.length >= 2 && hit.every((r) => (r.title + r.customer + r.body + r.contact).includes('請求書')));
  const pct = (await call('GET', '/api/inquiries?q=' + encodeURIComponent('%'))).json;
  assert.equal(pct.length, 0); // ワイルドカードとして解釈しない

  const high = (await call('GET', '/api/inquiries?priority=high&sort=priority')).json;
  assert.ok(high.every((r) => r.priority === 'high'));

  // 既定の並び：期限が近い順、完了は最後
  const firstDone = all.findIndex((r) => r.status === 'done');
  assert.ok(all.slice(firstDone).every((r) => r.status === 'done'));
});

test('集計', async () => {
  const s = (await call('GET', '/api/stats')).json;
  const all = (await call('GET', '/api/inquiries')).json;
  assert.equal(s.cards.total, all.length);
  assert.equal(s.cards.new, all.filter((r) => r.status === 'new').length);
  assert.equal(s.cards.overdue, all.filter((r) => r.overdue).length);
  assert.equal(s.cards.due_today, all.filter((r) => r.status !== 'done' && r.due_date === todayStr()).length);
  const open = all.filter((r) => r.status !== 'done').length;
  assert.equal(s.dueBuckets.reduce((a, b) => a + b.count, 0), open);
  const sumAssignee = s.byAssignee.reduce((a, r) => a + r.new + r.in_progress + r.waiting, 0);
  assert.equal(sumAssignee, open);
  assert.ok(s.urgent.every((r) => r.due_date <= todayStr()));
});

test('CSV出力（BOM・エスケープ・数式対策）', async () => {
  const c = await call('POST', '/api/inquiries', { title: '=cmd|calc', customer: 'A"B,C', body: '1行目\n2行目' });
  const r = await call('GET', '/api/export.csv');
  assert.equal(r.status, 200);
  assert.ok(r.headers.get('content-type').includes('text/csv'));
  const raw = Buffer.from(await (await fetch(base + '/api/export.csv')).arrayBuffer());
  assert.deepEqual([...raw.subarray(0, 3)], [0xEF, 0xBB, 0xBF]); // Excel用のBOM
  assert.ok(r.text.startsWith('"ID"'));
  assert.ok(r.text.includes('"\'=cmd|calc"'));
  assert.ok(r.text.includes('"A""B,C"'));
  const filtered = await call('GET', '/api/export.csv?status=done');
  assert.ok(!filtered.text.includes('=cmd|calc'));
  await call('DELETE', `/api/inquiries/${c.json.id}`);
});

test('バックアップと復元', async () => {
  const bk = await call('GET', '/api/backup');
  assert.equal(bk.status, 200);
  assert.equal(bk.json.app, 'inquiry-navi');
  const before = (await call('GET', '/api/inquiries')).json.length;

  await call('POST', '/api/inquiries', { title: '復元で消えるはずの件' });
  assert.equal((await call('GET', '/api/inquiries')).json.length, before + 1);

  const rs = await call('POST', '/api/restore', bk.json);
  assert.equal(rs.status, 200);
  assert.equal(rs.json.inquiries, before);
  assert.equal((await call('GET', '/api/inquiries')).json.length, before);
  assert.ok(fs.readdirSync(path.join(tmp, 'backups')).some((f) => f.startsWith('pre-restore-')));

  // 不正なファイルは拒否し、データを壊さない
  assert.equal((await call('POST', '/api/restore', { foo: 1 })).status, 400);
  const broken = structuredClone(bk.json);
  broken.inquiries[0].status = 'zzz';
  assert.equal((await call('POST', '/api/restore', broken)).status, 400);
  assert.equal((await call('GET', '/api/inquiries')).json.length, before);
});

test('担当者の追加・無効化', async () => {
  const c = await call('POST', '/api/assignees', { name: '渡辺' });
  assert.equal(c.status, 201);
  assert.equal((await call('POST', '/api/assignees', { name: '渡辺' })).status, 409);
  const u = await call('PUT', `/api/assignees/${c.json.id}`, { active: false });
  assert.equal(u.json.active, 0);
});

test('静的ファイル配信とパストラバーサル対策', async () => {
  const root = await fetch(base + '/');
  assert.equal(root.status, 200);
  assert.ok((root.headers.get('content-security-policy') || '').includes("default-src 'self'"));
  const bad = await fetch(base + '/..%2f..%2fpackage.json');
  assert.ok([403, 404].includes(bad.status));
  const bad2 = await fetch(base + '/%2e%2e/package.json');
  assert.ok([403, 404].includes(bad2.status));
});
