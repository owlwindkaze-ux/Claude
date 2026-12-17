'use strict';
/* 問い合わせ対応ナビ - フロントエンド（外部ライブラリなし）
   入力内容は textContent で描画し、HTMLとして解釈しない。 */

const STATUS = { new: '未対応', in_progress: '対応中', waiting: '返答待ち', done: '完了' };
const PRIORITY = { high: '高', medium: '中', low: '低' };
const CHANNEL = { phone: '電話', email: 'メール', chat: 'チャット', visit: '来訪', other: 'その他' };
const STATUS_COLOR = { new: 'var(--s-new)', in_progress: 'var(--s-progress)', waiting: 'var(--s-waiting)', done: 'var(--s-done)' };
const WD = ['日', '月', '火', '水', '木', '金', '土'];
const FILTER_KEYS = ['q', 'status', 'assignee', 'priority', 'overdue', 'due', 'sort'];

const state = {
  assignees: [],
  operator: localStorage.getItem('operator') || '',
  filters: {},
  mounted: null, // 一覧画面のDOM参照
};

// ---------- DOM ヘルパー ----------
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'value') el.value = v;
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  append(el, kids);
  return el;
}
function append(el, kids) {
  for (const k of kids.flat(Infinity)) {
    if (k === null || k === undefined || k === false) continue;
    el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
}
const SVGNS = 'http://www.w3.org/2000/svg';
function s(tag, attrs, ...kids) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v);
  append(el, kids);
  return el;
}
const ICONS = {
  dashboard: 'M4 4h7v9H4zM13 4h7v5h-7zM13 11h7v9h-7zM4 15h7v5H4z',
  list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
  data: 'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6',
  warn: 'M12 3 2 20h20L12 3zM12 10v5M12 17.5v.01',
  back: 'M15 5l-7 7 7 7',
  inbox: 'M3 13l3-8h12l3 8v6H3zM3 13h5l1 3h6l1-3h5',
};
function icon(name) {
  return s('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, s('path', { d: ICONS[name] }));
}

// ---------- 通信 ----------
async function api(method, url, body) {
  const headers = { 'X-Operator': encodeURIComponent(state.operator || '不明') };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new Error('サーバーに接続できません。起動しているか確認してください');
  }
  let data = null;
  try { data = await res.json(); } catch { /* ignore */ }
  if (!res.ok) throw new Error((data && data.error) || `エラーが発生しました (${res.status})`);
  return data;
}

// ---------- 表示用の整形 ----------
function fmtDate(d) {
  if (!d) return '';
  const [y, m, day] = d.split('-').map(Number);
  return `${m}/${day}(${WD[new Date(y, m - 1, day).getDay()]})`;
}
function fmtDateTime(iso) {
  const d = new Date(iso);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
function dueEl(r) {
  if (!r.due_date) return h('span', { class: 'due', text: '期限なし' });
  if (r.status === 'done') return h('span', { class: 'due', text: fmtDate(r.due_date) });
  if (r.overdue) return h('span', { class: 'due over' }, icon('warn'), `${fmtDate(r.due_date)} ${-r.days_left}日超過`);
  if (r.days_left === 0) return h('span', { class: 'due today', text: `${fmtDate(r.due_date)} 今日まで` });
  return h('span', { class: 'due', text: `${fmtDate(r.due_date)} あと${r.days_left}日` });
}
function statusBadge(st) { return h('span', { class: `badge st-${st}`, text: STATUS[st] }); }
function priBadge(p) {
  const shape = { high: 'M12 4l9 16H3z', medium: 'M12 6a6 6 0 100 12 6 6 0 000-12z', low: 'M12 20L3 4h18z' }[p];
  const svg = s('svg', { viewBox: '0 0 24 24', fill: 'currentColor', 'aria-hidden': 'true' }, s('path', { d: shape }));
  return h('span', { class: `pri pri-${p}` }, svg, PRIORITY[p]);
}

function toast(msg, bad = false) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.className = 'toast show' + (bad ? ' bad' : '');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { t.className = 'toast'; }, bad ? 5000 : 2600);
}

// ---------- ツールチップ ----------
(function initTip() {
  const tip = document.getElementById('tip');
  document.addEventListener('pointerover', (e) => {
    const t = e.target.closest && e.target.closest('[data-tip]');
    if (!t) return;
    tip.textContent = t.dataset.tip;
    tip.hidden = false;
  });
  document.addEventListener('pointermove', (e) => {
    if (tip.hidden) return;
    tip.style.left = Math.min(e.clientX + 12, window.innerWidth - 270) + 'px';
    tip.style.top = (e.clientY + 14) + 'px';
  });
  document.addEventListener('pointerout', (e) => {
    if (e.target.closest && e.target.closest('[data-tip]')) tip.hidden = true;
  });
  window.addEventListener('scroll', () => { tip.hidden = true; }, true);
})();

// ---------- ルーティング ----------
function parseHash() {
  const raw = location.hash.replace(/^#/, '') || '/dashboard';
  const [pathPart, qs = ''] = raw.split('?');
  const seg = pathPart.split('/').filter(Boolean);
  return { view: seg[0] || 'dashboard', id: seg[1] ? Number(seg[1]) : null, params: new URLSearchParams(qs) };
}
function filtersFromParams(params) {
  const f = {};
  for (const k of FILTER_KEYS) if (params.get(k)) f[k] = params.get(k);
  return f;
}
function filterQs(f) {
  const p = new URLSearchParams();
  for (const k of FILTER_KEYS) if (f[k]) p.set(k, f[k]);
  return p.toString();
}
function listHref(id, f = state.filters) {
  const qs = filterQs(f);
  return `#/list${id ? '/' + id : ''}${qs ? '?' + qs : ''}`;
}

const NAV = [
  { key: 'dashboard', href: '#/dashboard', label: 'ダッシュボード', short: '集計', icon: 'dashboard' },
  { key: 'list', href: '#/list', label: '問い合わせ', short: '問い合わせ', icon: 'list' },
  { key: 'data', href: '#/data', label: 'データ管理', short: 'データ', icon: 'data' },
];
const TITLES = { dashboard: 'ダッシュボード', list: '問い合わせ一覧', data: 'データ管理' };

function renderNav(active) {
  for (const [id, short] of [['sideNav', false], ['tabBar', true]]) {
    const box = document.getElementById(id);
    box.replaceChildren(...NAV.map((n) => {
      const a = h('a', { class: 'nav-link', href: n.href, 'aria-current': n.key === active ? 'page' : null },
        icon(n.icon), short ? n.short : n.label);
      if (n.key === 'list') a.append(h('span', { class: 'nav-badge', 'data-badge': '', hidden: true }));
      return a;
    }));
  }
  refreshBadge();
}
async function refreshBadge() {
  try {
    const st = await api('GET', '/api/stats');
    document.querySelectorAll('[data-badge]').forEach((b) => {
      b.hidden = st.cards.overdue === 0;
      b.textContent = st.cards.overdue;
      b.setAttribute('aria-label', `期限超過 ${st.cards.overdue}件`);
      b.title = `期限超過 ${st.cards.overdue}件`;
    });
  } catch { /* 表示のみ */ }
}

async function route() {
  const r = parseHash();
  const view = ['dashboard', 'list', 'data'].includes(r.view) ? r.view : 'dashboard';
  document.getElementById('pageTitle').textContent = TITLES[view];
  document.title = `${TITLES[view]} | 問い合わせ対応ナビ`;
  if (view === 'list' && state.mounted) {
    state.filters = filtersFromParams(r.params);
    syncControls();
    await Promise.all([loadList(r.id), loadDetail(r.id)]);
    return;
  }
  state.mounted = null;
  renderNav(view);
  const box = document.getElementById('view');
  box.replaceChildren(h('p', { class: 'skeleton', text: '読み込み中…' }));
  try {
    if (view === 'dashboard') await renderDashboard(box);
    else if (view === 'list') await mountList(box, r);
    else await renderData(box);
  } catch (e) {
    box.replaceChildren(h('div', { class: 'card' }, h('div', { class: 'empty' }, h('strong', { text: '表示できませんでした' }), e.message)));
  }
  if (view !== 'list') window.scrollTo(0, 0);
}

// ---------- ダッシュボード ----------
async function renderDashboard(box) {
  const st = await api('GET', '/api/stats');
  const c = st.cards;
  const card = (label, value, note, href, color, alert) => h('a', { class: 'stat' + (alert ? ' alert' : ''), href, style: null },
    (() => { const el = h('span', { class: 'k', text: label }); return el; })(),
    h('div', { class: 'v' }, String(value), h('small', { text: '件' })),
    h('div', { class: 'n', text: note }));
  const mk = (label, value, note, href, color, alert) => {
    const el = card(label, value, note, href, color, alert);
    el.style.setProperty('--c', color);
    return el;
  };

  const stats = h('div', { class: 'stat-grid' },
    mk('未対応', c.new, c.unassigned ? `うち担当未割当 ${c.unassigned}件` : '担当未割当はありません', '#/list?status=new&sort=due', 'var(--s-new)'),
    mk('期限超過', c.overdue, c.overdue ? '最優先で確認してください' : '期限超過はありません', '#/list?overdue=1', '#d92d20', c.overdue > 0),
    mk('今日が期限', c.due_today, '本日中に回答が必要', '#/list?due=today', '#f2a600'),
    mk('対応中・返答待ち', c.active, `対応中 ${c.in_progress} / 返答待ち ${c.waiting}`, '#/list?status=in_progress,waiting', 'var(--s-progress)'),
    mk('直近7日の完了', c.done_7d, `累計 ${c.total}件中`, '#/list?status=done&sort=updated', 'var(--s-done)'));

  // 状況別ドーナツ
  const total = c.total;
  const R = 62, C = 2 * Math.PI * R;
  const ring = s('svg', { class: 'donut', viewBox: '0 0 160 160', role: 'img', 'aria-label': `状況別の件数。合計${total}件` });
  ring.append(s('circle', { cx: 80, cy: 80, r: R, fill: 'none', stroke: '#eef1f5', 'stroke-width': 22 }));
  let acc = 0;
  for (const k of Object.keys(STATUS)) {
    const n = st.byStatus[k];
    if (!n) continue;
    const len = (n / total) * C;
    const seg = s('circle', {
      cx: 80, cy: 80, r: R, fill: 'none', stroke: STATUS_COLOR[k].replace('var(--s-new)', '#257de0').replace('var(--s-progress)', '#f47230').replace('var(--s-waiting)', '#00b894').replace('var(--s-done)', '#9aa3b0'),
      'stroke-width': 22, 'stroke-dasharray': `${Math.max(len - 2, 0.5)} ${C}`, 'stroke-dashoffset': -acc, transform: 'rotate(-90 80 80)', 'data-tip': `${STATUS[k]}：${n}件`,
    });
    ring.append(seg);
    acc += len;
  }
  ring.append(s('text', { x: 80, y: 80, 'text-anchor': 'middle', 'font-size': 30, 'font-weight': 700, fill: '#18212f' }, String(total)));
  ring.append(s('text', { x: 80, y: 100, 'text-anchor': 'middle', 'font-size': 11, fill: '#576274' }, '全件'));
  const legend = h('ul', { class: 'legend' }, Object.keys(STATUS).map((k) => h('li', {},
    h('i', { style: null, 'data-c': k }), STATUS[k], h('b', { text: `${st.byStatus[k]}` }),
    h('span', { class: 'pc', text: total ? `${Math.round((st.byStatus[k] / total) * 100)}%` : '0%' }))));
  legend.querySelectorAll('i').forEach((i) => { i.style.background = STATUS_COLOR[i.dataset.c]; });
  const cardStatus = h('section', { class: 'card' },
    h('div', { class: 'card-h' }, h('h2', { text: '状況別の件数' }), h('span', { class: 'sub', text: '全期間' })),
    h('div', { class: 'card-b' }, h('div', { class: 'donut-wrap' }, ring, legend)));

  // 担当者別
  const maxTotal = Math.max(1, ...st.byAssignee.map((a) => a.new + a.in_progress + a.waiting));
  const rows = st.byAssignee.map((a) => {
    const tot = a.new + a.in_progress + a.waiting;
    const track = h('div', { class: 'hbar-track' });
    for (const k of ['new', 'in_progress', 'waiting']) {
      if (!a[k]) continue;
      const seg = h('div', { class: `seg c-${k}`, 'data-tip': `${a.name} / ${STATUS[k]}：${a[k]}件` });
      seg.style.width = `${(a[k] / maxTotal) * 100}%`;
      track.append(seg);
    }
    const link = a.id ? `#/list?assignee=${a.id}&status=open` : '#/list?assignee=none&status=open';
    return h('a', { class: 'hbar-row', href: link, style: null },
      h('span', { class: 'hbar-name', text: a.name }), track,
      h('span', { class: 'hbar-total' }, String(tot), a.overdue ? h('span', { class: 'od', text: `超過${a.overdue}` }) : null));
  });
  rows.forEach((r) => { r.style.color = 'inherit'; r.style.textDecoration = 'none'; });
  const cardAssignee = h('section', { class: 'card' },
    h('div', { class: 'card-h' }, h('h2', { text: '担当者別の未完了件数' }), h('span', { class: 'sub', text: '完了を除く' })),
    h('div', { class: 'card-b' },
      rows.length ? h('div', { class: 'hbars' }, rows) : h('p', { class: 'empty', text: '未完了の問い合わせはありません' }),
      h('div', { class: 'chart-legend' }, ['new', 'in_progress', 'waiting'].map((k) => {
        const i = h('i'); i.style.background = STATUS_COLOR[k];
        return h('span', {}, i, STATUS[k]);
      }))));

  // 期限別
  const maxB = Math.max(1, ...st.dueBuckets.map((b) => b.count));
  const cols = st.dueBuckets.map((b) => {
    const col = h('div', { class: 'col' });
    col.style.height = `${(b.count / maxB) * 130}px`;
    const el = h('div', { class: `vbar ${b.key === 'overdue' ? 'od' : ''} ${b.key === 'none' ? 'none' : ''}`, 'data-tip': `${b.label}：${b.count}件` },
      h('span', { class: 'val', text: String(b.count) }), col);
    return el;
  });
  const cardDue = h('section', { class: 'card' },
    h('div', { class: 'card-h' }, h('h2', { text: '回答期限の分布' }), h('span', { class: 'sub', text: '完了を除く' })),
    h('div', { class: 'card-b' }, h('div', { class: 'vbars' }, cols),
      h('div', { class: 'vlabels' }, st.dueBuckets.map((b) => h('span', { text: b.label })))));

  // 要対応
  const urgent = st.urgent.length
    ? h('ul', { class: 'urgent' }, st.urgent.map((r) => h('li', {}, h('a', { href: listHref(r.id, {}) },
      h('span', { class: 't', text: r.title }),
      h('span', { class: 'm', text: `${r.customer || '顧客名なし'} ・ ${r.assignee_name || '未割当'} ・ ${STATUS[r.status]}` }),
      dueEl(r)))))
    : h('p', { class: 'empty' }, h('strong', { text: '期限超過・今日が期限の問い合わせはありません' }), '今日はこのまま進められます。');
  const cardUrgent = h('section', { class: 'card' },
    h('div', { class: 'card-h' }, h('h2', { text: '要対応（期限超過・今日が期限）' }),
      h('a', { class: 'sub', href: '#/list?overdue=1', text: '一覧で見る' })),
    h('div', { class: 'card-b' }, urgent));

  box.replaceChildren(stats,
    h('div', { class: 'dash-grid' }, cardStatus, cardAssignee, cardDue),
    h('div', { style: null }, cardUrgent));
  box.lastChild.style.marginTop = '14px';
}

// ---------- 一覧 + 詳細 ----------
const SORTS = { due: '回答期限が近い順', priority: '優先度が高い順', updated: '更新が新しい順', created: '登録が新しい順' };

function selectEl(id, options, value, label) {
  const sel = h('select', { id, 'aria-label': label });
  for (const [v, t] of options) sel.append(h('option', { value: v, text: t }));
  sel.value = value ?? '';
  return sel;
}

async function mountList(box, r) {
  state.filters = filtersFromParams(r.params);
  const f = state.filters;
  const q = h('input', { type: 'search', class: 'search', id: 'f-q', placeholder: '件名・顧客名・連絡先・内容で検索', 'aria-label': '検索', value: f.q || '' });
  const status = selectEl('f-status', [['', '状況：すべて'], ['open', '未完了のみ'], ['new', '未対応'], ['in_progress', '対応中'], ['waiting', '返答待ち'], ['in_progress,waiting', '対応中＋返答待ち'], ['done', '完了']], f.status, '対応状況');
  const assignee = selectEl('f-assignee', [['', '担当：すべて'], ['none', '未割当'], ...state.assignees.map((a) => [String(a.id), a.name + (a.active ? '' : '（無効）')])], f.assignee, '担当者');
  const priority = selectEl('f-priority', [['', '優先度：すべて'], ['high', '高'], ['medium', '中'], ['low', '低']], f.priority, '優先度');
  const due = selectEl('f-due', [['', '期限：すべて'], ['today', '今日が期限'], ['week', '7日以内']], f.due, '回答期限');
  const sort = selectEl('f-sort', Object.entries(SORTS), f.sort || 'due', '並び順');
  const od = h('input', { type: 'checkbox', id: 'f-overdue' });
  od.checked = f.overdue === '1';
  const odLabel = h('label', { class: 'chk' }, od, '期限超過のみ');
  const count = h('span', { id: 'count', 'aria-live': 'polite' });
  const csv = h('a', { class: 'btn small', id: 'csvLink', href: '/api/export.csv' }, 'CSV出力（この条件）');
  const clear = h('button', { class: 'btn small', type: 'button', text: '条件をクリア' });

  const apply = () => {
    const nf = {};
    if (q.value.trim()) nf.q = q.value.trim();
    if (status.value) nf.status = status.value;
    if (assignee.value) nf.assignee = assignee.value;
    if (priority.value) nf.priority = priority.value;
    if (due.value) nf.due = due.value;
    if (od.checked) nf.overdue = '1';
    if (sort.value && sort.value !== 'due') nf.sort = sort.value;
    state.filters = nf;
    history.replaceState(null, '', listHref(parseHash().id, nf));
    loadList(parseHash().id);
  };
  let timer;
  q.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(apply, 250); });
  [status, assignee, priority, due, sort, od].forEach((el) => el.addEventListener('change', apply));
  clear.addEventListener('click', () => {
    q.value = ''; status.value = ''; assignee.value = ''; priority.value = ''; due.value = ''; od.checked = false; sort.value = 'due';
    apply();
  });

  const filters = h('section', { class: 'card filters', 'aria-label': '検索と絞り込み' },
    h('div', { class: 'row1' }, q, status, assignee, priority, due, sort, odLabel),
    h('div', { class: 'row2' }, count, h('div', { class: 'acts' }, clear, csv)));
  const listBox = h('div', { class: 'card listcard', id: 'listBox' });
  const panel = h('aside', { class: 'card panel hidden', id: 'panel', 'aria-label': '詳細と対応履歴' });
  const left = h('div', {}, filters, listBox);
  box.replaceChildren(h('div', { class: 'split' }, left, panel));
  state.mounted = { q, status, assignee, priority, due, sort, od, count, csv, listBox, panel };
  await Promise.all([loadList(r.id), loadDetail(r.id)]);
}

function syncControls() {
  const m = state.mounted; const f = state.filters;
  m.q.value = f.q || ''; m.status.value = f.status || ''; m.assignee.value = f.assignee || '';
  m.priority.value = f.priority || ''; m.due.value = f.due || ''; m.sort.value = f.sort || 'due'; m.od.checked = f.overdue === '1';
}

async function loadList(selectedId) {
  const m = state.mounted;
  if (!m) return;
  const qs = filterQs(state.filters);
  m.csv.setAttribute('href', '/api/export.csv' + (qs ? '?' + qs : ''));
  let rows;
  try {
    rows = await api('GET', '/api/inquiries' + (qs ? '?' + qs : ''));
  } catch (e) {
    m.listBox.replaceChildren(h('div', { class: 'empty' }, h('strong', { text: '一覧を取得できませんでした' }), e.message));
    return;
  }
  if (state.mounted !== m) return;
  const filtered = Object.keys(state.filters).filter((k) => k !== 'sort').length > 0;
  m.count.textContent = `${rows.length}件${filtered ? '（絞り込み中）' : ''}`;
  if (!rows.length) {
    m.listBox.replaceChildren(h('div', { class: 'empty' },
      h('strong', { text: filtered ? '条件に合う問い合わせがありません' : 'まだ問い合わせがありません' }),
      filtered ? '条件を変えるか、「条件をクリア」を押してください。' : '右上の「新規登録」から最初の1件を登録しましょう。'));
    return;
  }
  const sel = selectedId || parseHash().id;
  m.listBox.replaceChildren(
    h('div', { class: 'lhead', 'aria-hidden': 'true' }, h('span', { text: '優先度' }), h('span', { text: '件名・顧客' }), h('span', { text: '担当' }), h('span', { text: '回答期限' }), h('span', { text: '状況' })),
    ...rows.map((r) => h('a', {
      class: `lrow${r.overdue ? ' od' : ''}${r.status === 'done' ? ' dn' : ''}`, href: listHref(r.id), 'aria-current': r.id === sel ? 'true' : null, 'data-id': r.id,
    },
    h('span', { class: 'c-pri' }, priBadge(r.priority)),
    h('div', { class: 'c-ttl' }, h('div', { class: 'ttl', text: r.title }), h('div', { class: 'sub2', text: `${r.customer || '顧客名なし'} ・ ${CHANNEL[r.channel]}` })),
    h('span', { class: 'c-sub', text: `${r.customer || '顧客名なし'} ・ ${CHANNEL[r.channel]}` }),
    h('span', { class: 'c-who who' + (r.assignee_name ? '' : ' none'), text: r.assignee_name || '未割当' }),
    h('span', { class: 'c-due' }, dueEl(r)),
    h('span', { class: 'c-st' }, statusBadge(r.status)))));
}

function assigneeOptions(current) {
  const opts = [['', '未割当']];
  for (const a of state.assignees) if (a.active || a.id === current) opts.push([String(a.id), a.name + (a.active ? '' : '（無効）')]);
  return opts;
}

async function loadDetail(id) {
  const m = state.mounted;
  if (!m) return;
  const p = m.panel;
  if (!id) {
    p.classList.add('hidden');
    p.replaceChildren(h('div', { class: 'panel-empty' }, icon('inbox'), h('p', { text: '一覧から問い合わせを選ぶと、ここに詳細と対応履歴が表示されます。' })));
    // PC幅では空の案内を出す
    p.classList.remove('hidden'); p.classList.add('empty-state');
    return;
  }
  p.classList.remove('empty-state');
  let r;
  try {
    r = await api('GET', `/api/inquiries/${id}`);
  } catch (e) {
    p.classList.remove('hidden');
    p.replaceChildren(h('div', { class: 'panel-empty' }, h('p', { text: e.message }), h('a', { class: 'btn', href: listHref(null), text: '一覧へ戻る' })));
    return;
  }
  if (state.mounted !== m) return;
  p.classList.remove('hidden');

  const update = async (patch, okMsg) => {
    try {
      await api('PUT', `/api/inquiries/${id}`, patch);
      toast(okMsg || '更新しました');
      await Promise.all([loadDetail(id), loadList(id)]);
      refreshBadge();
    } catch (e) { toast(e.message, true); loadDetail(id); }
  };
  const qStatus = selectEl('q-status', Object.entries(STATUS), r.status, '対応状況');
  const qAssignee = selectEl('q-assignee', assigneeOptions(r.assignee_id), r.assignee_id ? String(r.assignee_id) : '', '担当者');
  const qPri = selectEl('q-pri', Object.entries(PRIORITY), r.priority, '優先度');
  const qDue = h('input', { type: 'date', id: 'q-due', value: r.due_date || '', 'aria-label': '回答期限' });
  qStatus.addEventListener('change', () => update({ status: qStatus.value }, `対応状況を「${STATUS[qStatus.value]}」にしました`));
  qAssignee.addEventListener('change', () => update({ assignee_id: qAssignee.value ? Number(qAssignee.value) : null }, '担当者を変更しました'));
  qPri.addEventListener('change', () => update({ priority: qPri.value }, '優先度を変更しました'));
  qDue.addEventListener('change', () => update({ due_date: qDue.value || null }, '回答期限を変更しました'));

  const note = h('textarea', { id: 'note', rows: 3, maxlength: 2000, placeholder: '対応内容を記録（例：電話で折り返し、見積を送付）', 'aria-label': '対応履歴のメモ' });
  const noteBtn = h('button', { class: 'btn primary', type: 'submit', text: '履歴に追加' });
  const noteForm = h('form', { class: 'note-form' }, note,
    h('div', { class: 'r' }, h('span', { text: `記録者：${state.operator || '不明'}` }), noteBtn));
  noteForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!note.value.trim()) { toast('メモを入力してください', true); note.focus(); return; }
    noteBtn.disabled = true;
    try {
      await api('POST', `/api/inquiries/${id}/history`, { body: note.value });
      toast('履歴に追加しました');
      await Promise.all([loadDetail(id), loadList(id)]);
    } catch (err) { toast(err.message, true); noteBtn.disabled = false; }
  });

  const tl = h('ol', { class: 'tl' }, r.history.map((x) => h('li', { class: x.kind },
    h('div', { class: 'who2' }, h('b', { text: x.actor || '不明' }), h('span', { text: fmtDateTime(x.created_at) }), x.kind === 'system' ? h('span', { text: '自動記録' }) : null),
    h('div', { class: 'txt', text: x.body }))));

  p.replaceChildren(
    h('div', { class: 'p-head' },
      h('div', { class: 'p-top' },
        h('a', { class: 'btn small p-back', href: listHref(null), 'aria-label': '一覧へ戻る' }, icon('back'), '一覧'),
        h('span', { class: 'p-id', text: `#${r.id}` }), statusBadge(r.status), priBadge(r.priority),
        h('div', { class: 'p-acts' },
          h('button', { class: 'btn small', type: 'button', onclick: () => openForm(r), text: '編集' }),
          h('button', { class: 'btn small danger', type: 'button', onclick: () => confirmDelete(r), text: '削除' }))),
      h('h2', { class: 'p-title', text: r.title })),
    r.overdue ? h('div', { class: 'alert-bar', role: 'alert' }, icon('warn'), `回答期限（${fmtDate(r.due_date)}）を${-r.days_left}日過ぎています`) : null,
    h('div', { class: 'quick' },
      h('label', { class: 'fld' }, '対応状況', qStatus),
      h('label', { class: 'fld' }, '担当者', qAssignee),
      h('label', { class: 'fld' }, '優先度', qPri),
      h('label', { class: 'fld' }, '回答期限', qDue)),
    h('dl', { class: 'info' },
      h('dt', { text: '顧客名' }), h('dd', { text: r.customer || '—' }),
      h('dt', { text: '連絡先' }), h('dd', { text: r.contact || '—' }),
      h('dt', { text: '受付方法' }), h('dd', { text: `${CHANNEL[r.channel]}（受付日 ${fmtDate(r.received_at)}）` }),
      h('dt', { text: '内容' }), h('dd', r.body ? { class: 'body', text: r.body } : { text: '—' })),
    h('section', { class: 'hist' }, h('h3', {}, h('span', { text: '対応履歴' }), h('span', { class: 'sub', text: `${r.history.length}件` })), noteForm, tl));
  p.scrollTop = 0;
}

// ---------- ダイアログ ----------
function openDialog(build) {
  const dlg = h('dialog', { class: 'dlg' });
  build(dlg);
  document.body.append(dlg);
  dlg.addEventListener('close', () => dlg.remove());
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  dlg.showModal();
  return dlg;
}

function openForm(existing) {
  const isNew = !existing;
  const today = new Date();
  const p2 = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
  const plus3 = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 3);
  const me = state.assignees.find((a) => a.name === state.operator && a.active);
  const v = existing || { title: '', customer: '', contact: '', channel: 'phone', body: '', assignee_id: me ? me.id : null, priority: 'medium', status: 'new', due_date: ymd(plus3), received_at: ymd(today) };

  openDialog((dlg) => {
    const f = {
      title: h('input', { type: 'text', id: 'm-title', maxlength: 120, required: true, value: v.title, autocomplete: 'off' }),
      customer: h('input', { type: 'text', id: 'm-customer', maxlength: 80, value: v.customer, autocomplete: 'off' }),
      contact: h('input', { type: 'text', id: 'm-contact', maxlength: 120, value: v.contact, autocomplete: 'off' }),
      channel: selectEl('m-channel', Object.entries(CHANNEL), v.channel, '受付方法'),
      received: h('input', { type: 'date', id: 'm-received', value: v.received_at }),
      body: h('textarea', { id: 'm-body', rows: 5, maxlength: 4000, text: v.body }),
      assignee: selectEl('m-assignee', assigneeOptions(v.assignee_id), v.assignee_id ? String(v.assignee_id) : '', '担当者'),
      priority: selectEl('m-priority', Object.entries(PRIORITY), v.priority, '優先度'),
      due: h('input', { type: 'date', id: 'm-due', value: v.due_date || '' }),
      status: selectEl('m-status', Object.entries(STATUS), v.status, '対応状況'),
    };
    const err = h('p', { class: 'err', role: 'alert' });
    const submit = h('button', { class: 'btn primary', type: 'submit', text: isNew ? '登録する' : '保存する' });
    const field = (label, el, req) => h('label', { class: 'fld' }, h('span', {}, label, req ? h('span', { class: 'req', text: '必須' }) : null), el);
    const form = h('form', { class: 'dlg-form', novalidate: true },
      h('div', { class: 'dlg-h' }, h('h2', { text: isNew ? '問い合わせを登録' : `問い合わせを編集（#${existing.id}）` }),
        h('button', { class: 'btn small', type: 'button', onclick: () => dlg.close(), text: '閉じる' })),
      h('div', { class: 'dlg-b' },
        field('件名', f.title, true),
        h('div', { class: 'grid2 stack-sm' }, field('顧客名', f.customer), field('連絡先（電話・メール）', f.contact)),
        h('div', { class: 'grid2' }, field('受付方法', f.channel), field('受付日', f.received)),
        field('問い合わせ内容', f.body),
        h('div', { class: 'grid2' }, field('担当者', f.assignee), field('優先度', f.priority)),
        h('div', { class: 'grid2' }, field('回答期限', f.due), field('対応状況', f.status)),
        err),
      h('div', { class: 'dlg-f' }, h('button', { class: 'btn', type: 'button', onclick: () => dlg.close(), text: 'キャンセル' }), submit));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.textContent = '';
      if (!f.title.value.trim()) { err.textContent = '件名を入力してください'; f.title.focus(); return; }
      const body = {
        title: f.title.value, customer: f.customer.value, contact: f.contact.value, channel: f.channel.value,
        received_at: f.received.value || null, body: f.body.value,
        assignee_id: f.assignee.value ? Number(f.assignee.value) : null, priority: f.priority.value,
        due_date: f.due.value || null, status: f.status.value,
      };
      submit.disabled = true;
      try {
        const saved = isNew ? await api('POST', '/api/inquiries', body) : await api('PUT', `/api/inquiries/${existing.id}`, body);
        dlg.close();
        toast(isNew ? '登録しました' : '保存しました');
        refreshBadge();
        if (parseHash().view === 'list' && state.mounted) {
          if (parseHash().id === saved.id) { await Promise.all([loadDetail(saved.id), loadList(saved.id)]); }
          else location.hash = listHref(saved.id);
        } else if (isNew) location.hash = listHref(saved.id, {});
        else route();
      } catch (ex) { err.textContent = ex.message; submit.disabled = false; }
    });
    dlg.append(form);
    setTimeout(() => f.title.focus(), 0);
  });
}

function confirmDelete(r) {
  openDialog((dlg) => {
    const err = h('p', { class: 'err', role: 'alert' });
    const del = h('button', { class: 'btn danger solid', type: 'button', text: '削除する' });
    del.addEventListener('click', async () => {
      del.disabled = true;
      try {
        await api('DELETE', `/api/inquiries/${r.id}`);
        dlg.close();
        toast('削除しました');
        refreshBadge();
        location.hash = listHref(null);
      } catch (e) { err.textContent = e.message; del.disabled = false; }
    });
    dlg.append(
      h('div', { class: 'dlg-h' }, h('h2', { text: 'この問い合わせを削除しますか？' })),
      h('div', { class: 'dlg-b' }, h('p', { text: `「${r.title}」を削除します。対応履歴もすべて消え、元に戻せません。` }),
        h('p', { text: '念のため、事前に「データ管理」からバックアップを取っておくと安心です。' }), err),
      h('div', { class: 'dlg-f' }, h('button', { class: 'btn', type: 'button', onclick: () => dlg.close(), text: 'キャンセル' }), del));
  });
}

// ---------- データ管理 ----------
async function renderData(box) {
  state.assignees = await api('GET', '/api/assignees');
  const alist = h('ul', { class: 'alist' }, state.assignees.map((a) => {
    const b = h('button', { class: 'btn small', type: 'button', text: a.active ? '無効にする' : '有効にする' });
    b.addEventListener('click', async () => {
      try {
        await api('PUT', `/api/assignees/${a.id}`, { active: !a.active });
        await loadAssignees(); renderOperator();
        toast(a.active ? `${a.name}さんを無効にしました` : `${a.name}さんを有効にしました`);
        renderData(box);
      } catch (e) { toast(e.message, true); }
    });
    return h('li', {}, h('span', { class: a.active ? '' : 'off', text: a.name }), a.active ? null : h('span', { class: 'sub2', text: '（無効：新規の担当には選べません）' }), b);
  }));
  const nameIn = h('input', { type: 'text', maxlength: 30, placeholder: '担当者名（例：山田）', 'aria-label': '追加する担当者名' });
  const addForm = h('form', { class: 'add-a' }, nameIn, h('button', { class: 'btn primary', type: 'submit', text: '担当者を追加' }));
  addForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!nameIn.value.trim()) return;
    try {
      await api('POST', '/api/assignees', { name: nameIn.value });
      await loadAssignees(); renderOperator();
      toast('担当者を追加しました');
      renderData(box);
    } catch (ex) { toast(ex.message, true); }
  });

  const file = h('input', { type: 'file', accept: '.json,application/json', id: 'restoreFile', 'aria-label': '復元するバックアップファイル' });
  const restoreBtn = h('button', { class: 'btn danger', type: 'button', text: 'このファイルで復元する' });
  const result = h('p', { class: 'note', role: 'status' });
  restoreBtn.addEventListener('click', () => {
    const fl = file.files[0];
    if (!fl) { toast('復元するファイルを選んでください', true); return; }
    openDialog((dlg) => {
      const err = h('p', { class: 'err', role: 'alert' });
      const go = h('button', { class: 'btn danger solid', type: 'button', text: '復元する' });
      go.addEventListener('click', async () => {
        go.disabled = true;
        try {
          const data = JSON.parse(await fl.text());
          const r = await api('POST', '/api/restore', data);
          dlg.close();
          result.textContent = `復元しました：問い合わせ ${r.inquiries}件、履歴 ${r.history}件、担当者 ${r.assignees}名（復元前のデータは ${r.saved_previous} に自動保存）`;
          await loadAssignees(); renderOperator(); refreshBadge();
          toast('復元しました');
        } catch (e) { err.textContent = e instanceof SyntaxError ? 'JSONファイルとして読み込めません' : e.message; go.disabled = false; }
      });
      dlg.append(h('div', { class: 'dlg-h' }, h('h2', { text: 'バックアップから復元しますか？' })),
        h('div', { class: 'dlg-b' },
          h('p', { text: `現在のデータはすべて「${fl.name}」の内容に置き換わります。` }),
          h('p', { text: '復元の直前に、現在のデータを data/backups フォルダへ自動保存します。' }), err),
        h('div', { class: 'dlg-f' }, h('button', { class: 'btn', type: 'button', onclick: () => dlg.close(), text: 'キャンセル' }), go));
    });
  });

  box.replaceChildren(h('div', { class: 'stack' },
    h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', { text: 'バックアップ' })),
      h('div', { class: 'card-b' },
        h('p', { class: 'note', text: '全データ（問い合わせ・履歴・担当者）を1つのJSONファイルに保存します。大きな変更の前や、定期的に取っておくと安心です。' }),
        h('div', { class: 'btnrow' }, h('a', { class: 'btn primary', href: '/api/backup', download: '', text: 'バックアップをダウンロード' })))),
    h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', { text: '復元' })),
      h('div', { class: 'card-b' },
        h('p', { class: 'note', text: 'ダウンロードしたバックアップファイルを選ぶと、その時点の状態に戻せます。現在のデータは置き換わります。' }),
        h('div', { class: 'btnrow' }, file, restoreBtn), result)),
    h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', { text: 'CSV出力' })),
      h('div', { class: 'card-b' },
        h('p', { class: 'note', text: 'Excelでそのまま開ける形式（UTF-8・BOM付き）で全件を出力します。絞り込んだ結果だけを出すときは、「問い合わせ」画面の「CSV出力（この条件）」を使います。' }),
        h('div', { class: 'btnrow' }, h('a', { class: 'btn', href: '/api/export.csv', text: '全件をCSVで出力' })))),
    h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', { text: '担当者' })),
      h('div', { class: 'card-b' }, alist, addForm))));
}

// ---------- 起動 ----------
async function loadAssignees() {
  state.assignees = await api('GET', '/api/assignees');
}
function renderOperator() {
  const sel = document.getElementById('operator');
  const active = state.assignees.filter((a) => a.active);
  if (!active.length) { sel.replaceChildren(h('option', { value: '', text: '（担当者なし）' })); return; }
  if (!active.some((a) => a.name === state.operator)) {
    state.operator = active[0].name;
    localStorage.setItem('operator', state.operator);
  }
  sel.replaceChildren(...active.map((a) => h('option', { value: a.name, text: a.name })));
  sel.value = state.operator;
}

document.getElementById('operator').addEventListener('change', (e) => {
  state.operator = e.target.value;
  localStorage.setItem('operator', state.operator);
  toast(`操作者を ${state.operator} にしました`);
});
document.getElementById('newBtn').addEventListener('click', () => openForm(null));
document.addEventListener('keydown', (e) => {
  // スマホ幅で詳細を全画面表示しているとき、Escで一覧に戻る
  if (e.key === 'Escape' && !document.querySelector('dialog[open]') && parseHash().view === 'list' && parseHash().id) {
    location.hash = listHref(null);
  }
});
window.addEventListener('hashchange', route);

(async function start() {
  try {
    await loadAssignees();
    renderOperator();
  } catch (e) {
    document.getElementById('view').replaceChildren(h('div', { class: 'card' }, h('div', { class: 'empty' }, h('strong', { text: 'サーバーに接続できません' }), e.message)));
    return;
  }
  route();
})();
