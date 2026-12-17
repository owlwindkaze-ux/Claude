'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const STATUSES = ['new', 'in_progress', 'waiting', 'done'];
const PRIORITIES = ['high', 'medium', 'low'];
const CHANNELS = ['phone', 'email', 'chat', 'visit', 'other'];

const SCHEMA = `
CREATE TABLE IF NOT EXISTS assignees (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  name   TEXT NOT NULL UNIQUE,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS inquiries (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  title       TEXT NOT NULL,
  customer    TEXT NOT NULL DEFAULT '',
  contact     TEXT NOT NULL DEFAULT '',
  channel     TEXT NOT NULL DEFAULT 'phone',
  body        TEXT NOT NULL DEFAULT '',
  assignee_id INTEGER REFERENCES assignees(id) ON DELETE SET NULL,
  priority    TEXT NOT NULL DEFAULT 'medium',
  status      TEXT NOT NULL DEFAULT 'new',
  due_date    TEXT,
  received_at TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  closed_at   TEXT
);
CREATE TABLE IF NOT EXISTS history (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  inquiry_id  INTEGER NOT NULL REFERENCES inquiries(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL DEFAULT 'note',
  body        TEXT NOT NULL,
  actor       TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_inq_status   ON inquiries(status);
CREATE INDEX IF NOT EXISTS idx_inq_due      ON inquiries(due_date);
CREATE INDEX IF NOT EXISTS idx_inq_assignee ON inquiries(assignee_id);
CREATE INDEX IF NOT EXISTS idx_hist_inq     ON history(inquiry_id, id);
`;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON;');
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  return db;
}

/** ローカル時間の YYYY-MM-DD（環境変数 APP_TODAY でテスト用に固定可能） */
function todayStr(now = new Date()) {
  if (process.env.APP_TODAY) return process.env.APP_TODAY;
  const p = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

function addDays(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

function diffDays(a, b) {
  // a - b（日数）
  const t = (s) => Date.UTC(...s.split('-').map((v, i) => (i === 1 ? Number(v) - 1 : Number(v))));
  return Math.round((t(a) - t(b)) / 86400000);
}

function isValidDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

const LABEL = {
  status: { new: '未対応', in_progress: '対応中', waiting: '返答待ち', done: '完了' },
  priority: { high: '高', medium: '中', low: '低' },
  channel: { phone: '電話', email: 'メール', chat: 'チャット', visit: '来訪', other: 'その他' },
};

module.exports = {
  STATUSES, PRIORITIES, CHANNELS, LABEL, HttpError,
  openDb, todayStr, addDays, diffDays, isValidDate,
};
