'use strict';
// 架空のサンプルデータ（社名・氏名・連絡先はすべて架空です）
const path = require('node:path');
const { openDb, todayStr, addDays } = require('./db');

const ASSIGNEES = ['佐藤', '鈴木', '高橋', '田中'];

// [件名, 顧客, 連絡先, 受付方法, 内容, 担当(0-3/null), 優先度, 状況, 期限(今日からの日数/null), 受付(今日からの日数・負), 履歴[[日数, 操作者idx, 本文]]]
const ROWS = [
  ['請求書の宛名変更をお願いしたい', 'みどり商事株式会社 経理部', 'keiri@example.test', 'email', '3月分の請求書の宛名を新社名に変更してほしい。再発行は可能か。', 0, 'high', 'new', -2, -5, []],
  ['管理画面にログインできない', 'ひので工業株式会社', '000-0000-0001', 'phone', 'パスワード再設定メールが届かないとのこと。迷惑メールフォルダは確認済み。', 1, 'high', 'in_progress', 0, -3, [[-3, 1, '再設定メールを再送。ドメイン指定受信の確認を依頼'], [-1, 1, '受信設定の変更後も届かず。ログを確認中']]],
  ['見積書の有効期限を延長できるか', '有限会社あおぞら設計', 'aozora@example.test', 'email', '社内決裁が遅れていて期限に間に合わない。1か月延長を希望。', 2, 'medium', 'waiting', 1, -6, [[-4, 2, '上長に確認。延長可の回答をもらったので先方へ連絡'], [-2, 2, '先方の決裁待ち。金曜に再確認']]],
  ['納品日の前倒しは可能か', '株式会社さくら雑貨', '000-0000-0002', 'phone', '催事に間に合わせるため、納品を3日前倒ししたい。', 3, 'high', 'in_progress', 1, -2, [[-1, 3, '在庫と配送枠を確認中']]],
  ['利用料金の内訳を知りたい', '山川 花子 様（個人）', 'yamakawa@example.test', 'chat', '先月の請求額が普段より高い。内訳を教えてほしい。', 0, 'medium', 'new', 2, -1, []],
  ['契約更新の案内が届いていない', '株式会社つばさ運輸', 'tsubasa@example.test', 'email', '更新時期のはずだが案内がない。担当者変更で届いていない可能性。', null, 'medium', 'new', -1, -4, []],
  ['ご利用ガイドの最新版がほしい', '北野 一郎 様（個人）', 'kitano@example.test', 'chat', 'PDFの最新版の場所を教えてほしい。', 1, 'low', 'done', null, -9, [[-8, 1, '最新版のURLを案内。完了']]],
  ['返品したい商品の手続き', '合同会社こもれび', '000-0000-0003', 'phone', '型番違いで届いた。交換か返品か相談したい。', 2, 'high', 'in_progress', -1, -4, [[-3, 2, '写真を送付してもらうよう依頼'], [-2, 2, '写真を受領。型番違いを確認。交換品を手配する']]],
  ['請求書の支払期日の相談', '株式会社みなと食品', 'minato@example.test', 'email', '月末の支払いを翌月10日にずらせないか。', 3, 'medium', 'waiting', 3, -3, [[-2, 3, '経理担当に確認依頼済み']]],
  ['新機能の使い方を教えてほしい', 'ゆめ教育センター', '000-0000-0004', 'visit', '来訪時に口頭で依頼。レポート出力機能の使い方を教えてほしい。', 0, 'low', 'in_progress', 5, -2, [[-2, 0, '操作手順書を作成して送る約束']]],
  ['誤った金額で請求されている', '有限会社ほくと建材', 'hokuto@example.test', 'email', '単価改定前の金額で請求書が出ている。', 1, 'high', 'new', 0, 0, []],
  ['領収書を再発行してほしい', '中村 太郎 様（個人）', 'nakamura@example.test', 'chat', '紛失したので3か月前の領収書を再発行してほしい。', 2, 'low', 'done', null, -7, [[-6, 2, '再発行して送付済み']]],
  ['システム障害時の連絡手段を知りたい', '株式会社あかね印刷', 'akane@example.test', 'email', '障害が起きたとき、どこに連絡すればよいか確認したい。', 3, 'medium', 'new', 4, -1, []],
  ['担当者を変更したい', '株式会社ふじ電機', '000-0000-0005', 'phone', '現担当と連絡がつきにくい。担当を変更してほしい。', 0, 'medium', 'waiting', 2, -5, [[-4, 0, '責任者に相談済み。後任を調整中']]],
  ['データの一括取り込みについて', 'ひかり薬局グループ', 'hikari@example.test', 'email', '約2,000件のデータを一括で取り込みたい。可能な形式を知りたい。', 1, 'medium', 'in_progress', 6, -2, [[-1, 1, '対応可能な形式の資料を作成中']]],
  ['注文のキャンセル可否', '小川 美咲 様（個人）', 'ogawa@example.test', 'chat', '昨日の注文をキャンセルしたい。発送前か確認してほしい。', 2, 'high', 'done', null, -3, [[-3, 2, '発送前を確認しキャンセル完了']]],
  ['セミナーの録画資料はあるか', '株式会社まつり広告', 'matsuri@example.test', 'email', '先月のセミナーに参加できなかったため録画を希望。', null, 'low', 'new', 7, -1, []],
  ['請求先住所の変更', 'ひので工業株式会社', 'hinode@example.test', 'email', '来月から本社移転のため請求先住所を変更したい。', 3, 'medium', 'done', null, -6, [[-5, 3, '住所変更を反映し、確認メールを送付']]],
  ['保守契約の範囲を確認したい', '株式会社あおば物流', '000-0000-0006', 'phone', '保守契約でどこまで対応してもらえるのか知りたい。', 0, 'medium', 'in_progress', -3, -8, [[-7, 0, '契約書を確認。範囲の一覧を作成する'], [-4, 0, '社内確認が長引いている']]],
  ['クーポンが使えない', '岡田 健 様（個人）', 'okada@example.test', 'chat', 'キャンペーンコードを入力しても無効と表示される。', 1, 'medium', 'waiting', 1, -2, [[-1, 1, 'コードの有効期限を確認。先方に入力内容を再確認してもらっている']]],
  ['ログイン通知メールを止めたい', '石井 陽子 様（個人）', 'ishii@example.test', 'email', '通知が多いので停止したい。設定方法を教えてほしい。', 2, 'low', 'done', null, -5, [[-4, 2, '設定手順を案内。完了']]],
  ['導入研修の日程調整', 'ゆめ教育センター', '000-0000-0004', 'phone', '4月上旬に2回、導入研修を希望。', 3, 'medium', 'new', 9, 0, []],
  ['請求書が二重に届いた', '株式会社みどり設備', 'midori-s@example.test', 'email', '同じ請求書が2通届いた。どちらが有効か教えてほしい。', 0, 'high', 'in_progress', 0, -1, [[0, 0, '送信ログを確認中。重複送信の可能性']]],
  ['プラン変更の差額を知りたい', '有限会社こはる家具', 'koharu@example.test', 'chat', '上位プランに変更した場合の差額と開始時期。', 1, 'medium', 'done', null, -4, [[-3, 1, '見積を送付し了承を得た']]],
  ['操作画面の文字が小さい', '佐々木 和夫 様（個人）', 'sasaki@example.test', 'visit', '拡大表示の方法を知りたい。', null, 'low', 'new', null, -1, []],
];

function isoAt(dateStr, hh, mm) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, m - 1, d, hh, mm, 0).toISOString();
}

function seedSample(db) {
  const today = todayStr();
  db.exec('BEGIN');
  try {
    db.exec('DELETE FROM history; DELETE FROM inquiries; DELETE FROM assignees;');
    db.exec("DELETE FROM sqlite_sequence WHERE name IN ('history','inquiries','assignees')");
    const ids = ASSIGNEES.map((name) => Number(db.prepare('INSERT INTO assignees (name) VALUES (?)').run(name).lastInsertRowid));
    const insInq = db.prepare(`INSERT INTO inquiries
      (title, customer, contact, channel, body, assignee_id, priority, status, due_date, received_at, created_at, updated_at, closed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const insHist = db.prepare('INSERT INTO history (inquiry_id, kind, body, actor, created_at) VALUES (?, ?, ?, ?, ?)');

    ROWS.forEach(([title, customer, contact, channel, body, a, priority, status, due, recv, hist], n) => {
      const received = addDays(today, recv);
      const created = isoAt(received, 9, 10 + n);
      const lastDay = hist.length ? addDays(today, hist[hist.length - 1][0]) : received;
      const updated = isoAt(lastDay, 15, 20);
      const closed = status === 'done' ? updated : null;
      const id = Number(insInq.run(
        title, customer, contact, channel, body, a === null ? null : ids[a], priority, status,
        due === null ? null : addDays(today, due), received, created, updated, closed,
      ).lastInsertRowid);
      const actorOf = (i) => ASSIGNEES[i];
      insHist.run(id, 'system', '問い合わせを登録しました', actorOf(a === null ? 0 : a), created);
      for (const [day, who, text] of hist) {
        insHist.run(id, 'note', text, actorOf(who), isoAt(addDays(today, day), 11 + (n % 5), 5 + (n % 50)));
      }
    });
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return { assignees: ASSIGNEES.length, inquiries: ROWS.length };
}

module.exports = { seedSample };

if (require.main === module) {
  const file = process.env.DB_FILE || path.join(__dirname, '..', 'data', 'inquiry.db');
  const db = openDb(file);
  const existing = Number(db.prepare('SELECT COUNT(*) c FROM inquiries').get().c);
  if (existing > 0 && process.argv[2] !== '--force') {
    console.error(`既に ${existing} 件のデータがあります。サンプルで上書きする場合は --force を付けてください:`);
    console.error('  npm run seed -- --force');
    process.exit(1);
  }
  const r = seedSample(db);
  console.log(`サンプルデータを登録しました（担当者 ${r.assignees} 名、問い合わせ ${r.inquiries} 件）: ${file}`);
}
