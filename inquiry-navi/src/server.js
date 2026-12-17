'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { openDb, HttpError } = require('./db');
const store = require('./store');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
};
const MAX_BODY = 10 * 1024 * 1024; // 復元ファイル用

const SEC_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...SEC_HEADERS, ...headers });
  res.end(body);
}

function sendJson(res, status, obj) {
  send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const type = (req.headers['content-type'] || '').split(';')[0].trim();
    if (type !== 'application/json') return reject(new HttpError(415, 'JSON形式で送信してください'));
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new HttpError(413, 'ファイルが大きすぎます'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        const v = text ? JSON.parse(text) : {};
        if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new Error('not object');
        resolve(v);
      } catch {
        reject(new HttpError(400, 'JSONの形式が正しくありません'));
      }
    });
    req.on('error', reject);
  });
}

function actorOf(req) {
  const raw = req.headers['x-operator'];
  if (!raw) throw new HttpError(400, '操作者が指定されていません');
  let v;
  try { v = decodeURIComponent(String(raw)); } catch { v = String(raw); }
  return v.trim().slice(0, 40) || '不明';
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function createApp({ dbFile, backupDir }) {
  const db = openDb(dbFile);

  async function api(req, res, url) {
    const method = req.method;
    const parts = url.pathname.split('/').filter(Boolean).slice(1); // 'api' を除く
    const query = Object.fromEntries(url.searchParams);
    const write = method !== 'GET' && method !== 'HEAD';
    const actor = write ? actorOf(req) : '';

    if (parts[0] === 'assignees') {
      if (parts.length === 1 && method === 'GET') return sendJson(res, 200, store.listAssignees(db));
      if (parts.length === 1 && method === 'POST') return sendJson(res, 201, store.createAssignee(db, await readJson(req)));
      if (parts.length === 2 && method === 'PUT') return sendJson(res, 200, store.updateAssignee(db, parts[1], await readJson(req)));
    }

    if (parts[0] === 'inquiries') {
      if (parts.length === 1 && method === 'GET') return sendJson(res, 200, store.listInquiries(db, query));
      if (parts.length === 1 && method === 'POST') return sendJson(res, 201, store.createInquiry(db, await readJson(req), actor));
      if (parts.length === 2 && method === 'GET') return sendJson(res, 200, store.getInquiry(db, parts[1]));
      if (parts.length === 2 && method === 'PUT') return sendJson(res, 200, store.updateInquiry(db, parts[1], await readJson(req), actor));
      if (parts.length === 2 && method === 'DELETE') {
        store.deleteInquiry(db, parts[1]);
        return sendJson(res, 200, { ok: true });
      }
      if (parts.length === 3 && parts[2] === 'history' && method === 'POST') {
        return sendJson(res, 201, store.addNote(db, parts[1], await readJson(req), actor));
      }
    }

    if (parts[0] === 'stats' && method === 'GET') return sendJson(res, 200, store.stats(db));

    if (parts[0] === 'export.csv' && method === 'GET') {
      return send(res, 200, store.toCsv(db, query), {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="inquiries-${stamp()}.csv"`,
        'Cache-Control': 'no-store',
      });
    }

    if (parts[0] === 'backup' && method === 'GET') {
      return send(res, 200, JSON.stringify(store.dumpAll(db), null, 2), {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="inquiry-navi-backup-${stamp()}.json"`,
        'Cache-Control': 'no-store',
      });
    }

    if (parts[0] === 'restore' && method === 'POST') {
      const data = await readJson(req);
      // 復元前に現在のデータを自動退避
      fs.mkdirSync(backupDir, { recursive: true });
      const keep = path.join(backupDir, `pre-restore-${stamp()}.json`);
      fs.writeFileSync(keep, JSON.stringify(store.dumpAll(db)));
      const result = store.restoreAll(db, data);
      return sendJson(res, 200, { ok: true, ...result, saved_previous: path.basename(keep) });
    }

    throw new HttpError(404, 'APIが見つかりません');
  }

  function serveStatic(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method Not Allowed');
    let rel;
    try { rel = decodeURIComponent(url.pathname); } catch { return send(res, 400, 'Bad Request'); }
    if (rel === '/') rel = '/index.html';
    const file = path.normalize(path.join(PUBLIC_DIR, rel));
    if (file !== PUBLIC_DIR && !file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, 'Forbidden');
    fs.readFile(file, (err, buf) => {
      if (err) return send(res, 404, 'Not Found', { 'Content-Type': 'text/plain; charset=utf-8' });
      send(res, 200, req.method === 'HEAD' ? '' : buf, {
        'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
      });
    });
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname.startsWith('/api/')) await api(req, res, url);
      else serveStatic(req, res, url);
    } catch (e) {
      if (e instanceof HttpError) return sendJson(res, e.status, { error: e.message });
      console.error(e);
      sendJson(res, 500, { error: 'サーバーでエラーが発生しました' });
    }
  });

  return { server, db };
}

module.exports = { createApp };

if (require.main === module) {
  const root = path.join(__dirname, '..');
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || '127.0.0.1';
  const dbFile = process.env.DB_FILE || path.join(root, 'data', 'inquiry.db');
  const { server } = createApp({ dbFile, backupDir: path.join(root, 'data', 'backups') });
  server.listen(port, host, () => {
    console.log(`問い合わせ対応ナビ: http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`);
    console.log(`データファイル: ${dbFile}`);
    if (host !== '127.0.0.1' && host !== 'localhost') {
      console.log('注意: このPC以外からもアクセスできます。ログイン機能はまだありません。信頼できるネットワークでのみ使ってください。');
    }
  });
}
