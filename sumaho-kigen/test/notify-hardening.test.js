'use strict';
// 毎日の通知のやり直し・回数制限・バックアップ・削除の順番のテスト。
// GAS のサービスは test/gas-harness.js の偽物を使う。
// 実行: node --test sumaho-kigen/test/*.test.js

const test = require('node:test');
const assert = require('node:assert');
const { loadGas } = require('./gas-harness');

const plain = (v) => JSON.parse(JSON.stringify(v));
const TODAY = '2026-12-11';
const U1 = 'U' + '1'.repeat(32);
const U2 = 'U' + '2'.repeat(32);
const U3 = 'U' + '3'.repeat(32);

// ---------- logic.js：実行の管理 ----------

test('planNotifyRun: 日付が変わったら1回目として動く', () => {
  const { ctx } = loadGas(['logic.js']);
  const p = plain(ctx.planNotifyRun(null, TODAY, 1000));
  assert.strictEqual(p.run, true);
  assert.strictEqual(p.state.runs, 1);
  assert.strictEqual(p.state.date, TODAY);
  const old = plain(ctx.planNotifyRun({ date: '2026-12-10', done: true, runs: 4 }, TODAY, 1000));
  assert.strictEqual(old.run, true);
  assert.strictEqual(old.state.runs, 1);
});

test('planNotifyRun: 終わった日・実行中・回数切れは動かない', () => {
  const { ctx } = loadGas(['logic.js']);
  assert.strictEqual(ctx.planNotifyRun({ date: TODAY, done: true, runs: 1 }, TODAY, 1000).reason, 'done');
  assert.strictEqual(ctx.planNotifyRun({ date: TODAY, done: false, runs: 1, running_since: 1000 }, TODAY, 1000 + 60000).reason, 'running');
  // 実行中の印が古ければ（強制終了された）動く
  const stale = plain(ctx.planNotifyRun({ date: TODAY, done: false, runs: 1, running_since: 1000 }, TODAY, 1000 + 8 * 60000));
  assert.strictEqual(stale.run, true);
  assert.strictEqual(stale.state.runs, 2);
  assert.strictEqual(ctx.planNotifyRun({ date: TODAY, done: false, runs: 4, running_since: 0 }, TODAY, 1000).reason, 'max_runs');
});

test('finishNotifyRun: 失敗は30分後、時間切れは1分後にやり直す。全部済めば done', () => {
  const { ctx } = loadGas(['logic.js']);
  const s = { date: TODAY, runs: 1, done: false, side_done: false, running_since: 5 };
  const ok = plain(ctx.finishNotifyRun(s, { failed: 0, timedOut: false, sideDone: true }));
  assert.strictEqual(ok.state.done, true);
  assert.strictEqual(ok.resumeAfterMs, null);
  assert.strictEqual(ok.state.running_since, 0);
  assert.strictEqual(plain(ctx.finishNotifyRun(s, { failed: 2, timedOut: false, sideDone: true })).resumeAfterMs, 30 * 60000);
  assert.strictEqual(plain(ctx.finishNotifyRun(s, { failed: 0, timedOut: true, sideDone: false })).resumeAfterMs, 60000);
  const last = plain(ctx.finishNotifyRun(Object.assign({}, s, { runs: 4 }), { failed: 1, timedOut: false, sideDone: true }));
  assert.strictEqual(last.state.done, false);
  assert.strictEqual(last.resumeAfterMs, null);
});

test('retryKeyFromBytes: 同じ内容なら同じ UUID、違えば違う UUID', () => {
  const { ctx } = loadGas(['logic.js']);
  const bytes = (s) => Array.from(require('node:crypto').createHash('sha256').update(s).digest()).map((b) => (b > 127 ? b - 256 : b));
  const items = [{ reminder: { reminder_id: 'r1' }, offset: 0, markOffsets: [3, 0] }];
  const id1 = ctx.notifyIdentity(U1, TODAY, items);
  const k1 = ctx.retryKeyFromBytes(bytes(id1));
  const k2 = ctx.retryKeyFromBytes(bytes(ctx.notifyIdentity(U1, TODAY, items)));
  const k3 = ctx.retryKeyFromBytes(bytes(ctx.notifyIdentity(U1, '2026-12-12', items)));
  assert.match(k1, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.strictEqual(k1, k2);
  assert.notStrictEqual(k1, k3);
});

test('backupSlot: 日ごとに 0→1→2 と回る', () => {
  const { ctx } = loadGas(['logic.js']);
  const a = ctx.backupSlot('2026-12-11');
  assert.strictEqual(ctx.backupSlot('2026-12-12'), (a + 1) % 3);
  assert.strictEqual(ctx.backupSlot('2026-12-13'), (a + 2) % 3);
  assert.strictEqual(ctx.backupSlot('2026-12-14'), a);
});

// ---------- notify.js：送信のループ ----------

function reminder(id, userId, due) {
  return { reminder_id: id, line_user_id: userId, type: 'custom', label: 'テスト' + id, due_date: due, notify_offsets: [0], sent_log: [], status: 'active' };
}

/** notify.js を偽の store / line と一緒に読み込む */
function loadNotify(opts) {
  opts = opts || {};
  const env = loadGas(['logic.js', 'notify.js'], { props: opts.props, extra: opts.extra });
  const { ctx } = env;
  const reminders = opts.reminders || [];
  const users = opts.users || [];
  const pushes = [];
  const sentLog = [];
  let sendCount = 0;
  ctx.todayJst_ = () => TODAY;
  ctx.prop_ = (k) => env.props.getProperty(k) || '';
  ctx.listAllReminders = () => reminders;
  ctx.listUsers = () => users;
  ctx.getSendCount = () => sendCount;
  ctx.getQuotaConsumption = () => null;
  ctx.addSendCount = (m, n) => (sendCount += n);
  ctx.touchUser = () => true;
  ctx.appendSentLog = opts.appendSentLog || ((updates) => {
    updates.forEach((u) => {
      sentLog.push(u);
      const r = reminders.find((x) => x.reminder_id === u.reminder_id);
      if (r && r.sent_log.indexOf(u.offset) === -1) r.sent_log.push(u.offset);
    });
  });
  ctx.backupSheets = opts.backupSheets || (() => 0);
  ctx.clearStaleBackups = () => [];
  ctx.purgeInactiveUsers = opts.purge || (() => []);
  ctx.loadPlans_ = () => ({ programs: [] });
  ctx.getSendCountRef = () => sendCount;
  ctx.setSendCount = (n) => { sendCount = n; };
  ctx.pushText = (userId, text, key) => {
    pushes.push({ userId, key, text });
    return opts.push ? opts.push(userId, pushes.length) : true;
  };
  return Object.assign(env, { pushes, sentLog, reminders, state: () => JSON.parse(env.props.getProperty('NOTIFY_RUN')) });
}

const usersOf = (...ids) => ids.map((id) => ({ line_user_id: id, notify_enabled: true }));

test('通知：1人で例外が出ても、残りの人には届く。失敗した人は30分後にやり直す', () => {
  const env = loadNotify({
    users: usersOf(U1, U2, U3),
    reminders: [reminder('a', U1, TODAY), reminder('b', U2, TODAY), reminder('c', U3, TODAY)],
    push: (userId) => { if (userId === U2) throw new Error('boom'); return true; }
  });
  env.ctx.dailyNotify();
  assert.deepStrictEqual(env.pushes.map((p) => p.userId), [U1, U2, U3]);
  assert.deepStrictEqual(env.sentLog.map((s) => s.reminder_id).sort(), ['a', 'c']);
  const st = env.state();
  assert.strictEqual(st.done, false);
  assert.strictEqual(st.failed, 1);
  assert.strictEqual(env.triggers.list.length, 1);
  assert.strictEqual(env.triggers.list[0].handler, 'dailyNotifyResume');
  assert.strictEqual(env.triggers.list[0].afterMs, 30 * 60000);
});

test('通知：やり直しでは、失敗した人だけに送る。期限当日の通知も取りこぼさない', () => {
  let failU2 = true;
  const env = loadNotify({
    users: usersOf(U1, U2),
    reminders: [reminder('a', U1, TODAY), reminder('b', U2, TODAY)],
    push: (userId) => !(userId === U2 && failU2)
  });
  env.ctx.dailyNotify();
  assert.strictEqual(env.state().failed, 1);
  failU2 = false;
  env.ctx.dailyNotifyResume();
  assert.deepStrictEqual(env.pushes.map((p) => p.userId), [U1, U2, U2]);
  const st = env.state();
  assert.strictEqual(st.done, true);
  assert.strictEqual(st.runs, 2);
  assert.strictEqual(env.triggers.list.length, 0, 'done になったら予約を残さない');
  // 同じ日にもう一度動いても送らない
  env.ctx.dailyNotify();
  assert.strictEqual(env.pushes.length, 3);
});

test('通知：やり直しで送る U2 の Retry-Key は、1回目と同じ（LINE 側で二重送信を断れる）', () => {
  let n = 0;
  const env = loadNotify({
    users: usersOf(U2),
    reminders: [reminder('b', U2, TODAY)],
    push: () => (++n > 1)
  });
  env.ctx.dailyNotify();
  env.ctx.dailyNotifyResume();
  assert.strictEqual(env.pushes.length, 2);
  assert.strictEqual(env.pushes[0].key, env.pushes[1].key);
  assert.match(env.pushes[0].key, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test('通知：4回試しても送れなければ、それ以上やり直さず作者にメールで知らせる', () => {
  const env = loadNotify({
    props: { ADMIN_EMAIL: 'admin@example.com' },
    users: usersOf(U1),
    reminders: [reminder('a', U1, TODAY)],
    push: () => false
  });
  env.ctx.dailyNotify();
  for (let i = 0; i < 5; i++) env.ctx.dailyNotifyResume();
  assert.strictEqual(env.pushes.length, 4);
  assert.strictEqual(env.triggers.list.length, 0);
  assert.strictEqual(env.mails.length, 1);
  assert.match(env.mails[0].body, /4 回試しましたが、1 人に送れていません/);
  assert.ok(!env.mails[0].body.includes(U1), 'メールに userId を入れない');
});

test('通知：時間切れなら途中でやめて1分後に続きをする', () => {
  const env = loadNotify({
    users: usersOf(U1, U2),
    reminders: [reminder('a', U1, TODAY), reminder('b', U2, TODAY)]
  });
  // 1人目を送ったところで時間切れにする（vm の中の Date.now だけを進める）
  const VmDate = require('node:vm').runInContext('Date', env.ctx);
  const realNow = VmDate.now;
  VmDate.now = () => realNow() + (env.pushes.length >= 1 ? 10 * 60000 : 0);
  env.ctx.dailyNotify();
  assert.deepStrictEqual(env.pushes.map((p) => p.userId), [U1]);
  assert.strictEqual(env.state().done, false);
  assert.strictEqual(env.triggers.list[0].afterMs, 60000);
  VmDate.now = realNow;
  env.ctx.dailyNotifyResume();
  assert.deepStrictEqual(env.pushes.map((p) => p.userId), [U1, U2]);
  assert.strictEqual(env.state().done, true);
});

test('通知：1回目の最初にバックアップを取り、やり直しでは取り直さない', () => {
  let backups = 0;
  const env = loadNotify({
    users: usersOf(U1),
    reminders: [reminder('a', U1, TODAY)],
    push: (u, n) => n > 1,
    backupSheets: () => { backups++; return 0; }
  });
  env.ctx.dailyNotify();
  env.ctx.dailyNotifyResume();
  assert.strictEqual(backups, 1);
});

test('通知：自動削除が失敗したら作者に知らせる（1日1回まで）', () => {
  const env = loadNotify({
    props: { ADMIN_EMAIL: 'admin@example.com' },
    users: usersOf(U1),
    reminders: [reminder('a', U1, TODAY)],
    purge: () => { throw new Error('sheet error'); }
  });
  env.ctx.dailyNotify();
  env.ctx.dailyNotifyForce();
  assert.strictEqual(env.mails.length, 1);
  assert.match(env.mails[0].body, /purge/);
  assert.strictEqual(env.state().done, true, '自動削除の失敗では同じ日にやり直さない');
});

test('通知：ADMIN_EMAIL がなければ LINE で知らせる（今月150通未満のときだけ）', () => {
  const env = loadNotify({
    props: { ADMIN_USER_ID: 'Uadmin' },
    users: usersOf(U1),
    reminders: [reminder('a', U1, TODAY)],
    push: (userId) => userId === 'Uadmin'
  });
  env.ctx.dailyNotify();
  for (let i = 0; i < 3; i++) env.ctx.dailyNotifyResume();
  const toAdmin = env.pushes.filter((p) => p.userId === 'Uadmin');
  assert.strictEqual(toAdmin.length, 1);
});

test('通知：ロックが空かなければ、1分後のやり直しを予約する（その日の分を落とさない）', () => {
  const env = loadNotify({
    users: usersOf(U1),
    reminders: [reminder('a', U1, TODAY)],
    extra: { LockService: { getScriptLock: () => ({ tryLock: () => false, waitLock: () => {}, releaseLock: () => {} }) } }
  });
  env.ctx.dailyNotify();
  assert.strictEqual(env.pushes.length, 0);
  assert.strictEqual(env.triggers.list.length, 1);
  assert.strictEqual(env.triggers.list[0].afterMs, 60000);
});

test('通知：ロックが空かないときは、実行中の回の予約を消さない。やり直しは1日30回まで', () => {
  const env = loadNotify({
    props: { ADMIN_EMAIL: 'admin@example.com' },
    users: usersOf(U1),
    reminders: [reminder('a', U1, TODAY)],
    extra: { LockService: { getScriptLock: () => ({ tryLock: () => false, waitLock: () => {}, releaseLock: () => {} }) } }
  });
  env.ctx.ScriptApp.newTrigger('dailyNotifyResume').timeBased().after(10 * 60000).create();
  env.ctx.dailyNotify();
  assert.strictEqual(env.triggers.list.length, 1);
  assert.strictEqual(env.triggers.list[0].afterMs, 10 * 60000, '10分後の予約が残っている');
  for (let i = 0; i < 30; i++) env.ctx.dailyNotifyResume();
  assert.strictEqual(env.mails.length, 1);
  assert.match(env.mails[0].body, /送れていません|終わっていません/);
});

test('通知：実行中で動かなかった回は、予約が消えていれば実行中の印が切れたあとに入れ直す', () => {
  const env = loadNotify({
    props: { NOTIFY_RUN: JSON.stringify({ date: TODAY, runs: 1, done: false, running_since: Date.now() - 60000 }) },
    users: usersOf(U1),
    reminders: [reminder('a', U1, TODAY)]
  });
  env.ctx.dailyNotifyResume();
  assert.strictEqual(env.pushes.length, 0);
  assert.strictEqual(env.triggers.list.length, 1);
  assert.ok(env.triggers.list[0].afterMs >= 6 * 60000 && env.triggers.list[0].afterMs <= 7 * 60000 + 1000, String(env.triggers.list[0].afterMs));
});

test('通知：縮退になったら、その場で状態に残す（強制終了されても、やり直しは縮退のまま）', () => {
  const r = Object.assign(reminder('a', U1, TODAY), { notify_offsets: [7, 3, 0] });
  const env = loadNotify({ users: usersOf(U1), reminders: [r] });
  env.ctx.setSendCount(151);
  const realPush = env.ctx.pushText;
  env.ctx.pushText = () => { assert.strictEqual(env.state().degraded, true); throw new Error('Exceeded maximum execution time'); };
  env.ctx.runDailyNotify_ = ((orig) => (t, s, d) => { orig(t, s, d); throw new Error('killed'); })(env.ctx.runDailyNotify_);
  assert.throws(() => env.ctx.dailyNotify());
  assert.strictEqual(env.state().degraded, true);
  env.ctx.pushText = realPush;
});

test('通知：実行が強制終了されても、最初に予約した10分後のやり直しで続きをする', () => {
  const env = loadNotify({ users: usersOf(U1), reminders: [reminder('a', U1, TODAY)] });
  // 6分の上限で強制終了されたことにする（finishNotifyRun まで行かない）
  const realRun = env.ctx.runDailyNotify_;
  env.ctx.runDailyNotify_ = () => { throw new Error('Exceeded maximum execution time'); };
  assert.throws(() => env.ctx.dailyNotify());
  assert.strictEqual(env.triggers.list.length, 1, 'やり直しの予約が残っている');
  assert.strictEqual(env.triggers.list[0].afterMs, 10 * 60000);
  // 10分後：実行中の印は古くなっているので、予約したやり直しが動いて送る
  env.ctx.runDailyNotify_ = realRun;
  const st = env.state();
  st.running_since = Date.now() - 10 * 60000;
  env.props.setProperty('NOTIFY_RUN', JSON.stringify(st));
  env.ctx.dailyNotifyResume();
  assert.deepStrictEqual(env.pushes.map((p) => p.userId), [U1]);
  assert.strictEqual(env.state().done, true);
  assert.strictEqual(env.state().runs, 2);
  assert.strictEqual(env.triggers.list.length, 0);
});

test('通知：4回目の実行が強制終了されたあとも、作者に知らせる', () => {
  const env = loadNotify({
    props: { ADMIN_EMAIL: 'admin@example.com', NOTIFY_RUN: JSON.stringify({ date: TODAY, runs: 4, done: false, failed: 2, running_since: Date.now() - 10 * 60000 }) },
    users: usersOf(U1),
    reminders: [reminder('a', U1, TODAY)]
  });
  env.ctx.dailyNotifyResume();
  assert.strictEqual(env.pushes.length, 0);
  assert.strictEqual(env.mails.length, 1);
  assert.match(env.mails[0].body, /4 回試しましたが、2 人に送れていません/);
});

test('通知：dailyNotifyForce は、ほかの実行が動いている最中なら何もしない', () => {
  const env = loadNotify({
    props: { NOTIFY_RUN: JSON.stringify({ date: TODAY, runs: 1, done: false, running_since: Date.now() - 60000 }) },
    users: usersOf(U1),
    reminders: [reminder('a', U1, TODAY)]
  });
  env.ctx.dailyNotifyForce();
  assert.strictEqual(env.pushes.length, 0);
});

test('通知：やり直しの予約ができなければ、作者に知らせる', () => {
  const env = loadNotify({
    props: { ADMIN_EMAIL: 'admin@example.com' },
    users: usersOf(U1),
    reminders: [reminder('a', U1, TODAY)],
    push: () => false
  });
  env.ctx.ScriptApp.newTrigger = () => { throw new Error('too many triggers'); };
  env.ctx.dailyNotify();
  assert.ok(env.mails.some((m) => /予約できませんでした/.test(m.body)));
});

test('通知：送ったあと記録に失敗したら、やり直しで同じ Retry-Key を送り、届いた扱いで記録する', () => {
  let failLog = true;
  const env = loadNotify({ users: usersOf(U1), reminders: [reminder('a', U1, TODAY)] });
  const realAppend = env.ctx.appendSentLog;
  env.ctx.appendSentLog = (u) => { if (failLog) throw new Error('lock timeout'); return realAppend(u); };
  env.ctx.dailyNotify();
  assert.strictEqual(env.state().failed, 1);
  failLog = false;
  env.ctx.dailyNotifyResume();
  assert.strictEqual(env.pushes.length, 2);
  assert.strictEqual(env.pushes[0].key, env.pushes[1].key);
  assert.deepStrictEqual(env.reminders[0].sent_log, [0]);
  assert.strictEqual(env.state().done, true);
});

test('通知：その日に一度縮退したら、やり直しでも縮退のまま（送る内容と Retry-Key が変わらない）', () => {
  const r = Object.assign(reminder('a', U1, TODAY), { notify_offsets: [7, 3, 0] });
  const env = loadNotify({ users: usersOf(U1), reminders: [r], push: (u, n) => n > 1 });
  env.ctx.setSendCount(151);
  env.ctx.dailyNotify();
  assert.strictEqual(env.state().degraded, true);
  env.ctx.setSendCount(0);   // 月が変わったわけではないが、送信数の読み取りが少なく出ても
  env.ctx.dailyNotifyResume();
  assert.strictEqual(env.pushes[0].key, env.pushes[1].key);
});

test('お知らせ：ADMIN_EMAIL がなければ、LINE のお知らせは月5通まで', () => {
  const env = loadNotify({ props: { ADMIN_USER_ID: 'Uadmin' } });
  const days = ['01', '02', '03', '04', '05', '06', '07'];
  days.forEach((d) => env.ctx.alertAdmin_('x', '2026-12-' + d, 'テスト'));
  assert.strictEqual(env.pushes.filter((p) => p.userId === 'Uadmin').length, 5);
});

test('お知らせ：同じ種類は1日1回まで（送る前に印を付ける）', () => {
  const env = loadNotify({ props: { ADMIN_EMAIL: 'admin@example.com' } });
  env.ctx.MailApp = { sendEmail: () => { throw new Error('quota'); } };
  env.ctx.alertAdmin_('x', TODAY, 'a');
  env.ctx.MailApp = { sendEmail: (to, s, b) => env.mails.push({ b }) };
  env.ctx.alertAdmin_('x', TODAY, 'a');
  assert.strictEqual(env.mails.length, 0);
});

// ---------- line.js：409 は送信済み ----------

test('pushText: Retry-Key を付けて 409 が返ったら、届いている扱いにする', () => {
  const env = loadGas(['logic.js', 'line.js'], { props: { CHANNEL_ACCESS_TOKEN: 't' } });
  const sent = [];
  env.ctx.prop_ = (k) => env.props.getProperty(k) || '';
  env.ctx.UrlFetchApp = {
    fetch: (url, o) => { sent.push(o.headers['X-Line-Retry-Key']); return { getResponseCode: () => 409, getContentText: () => '{}' }; }
  };
  const key = '3f2b8c1e-9a4d-4e6f-8b2a-1c3d5e7f9a0b';
  assert.strictEqual(env.ctx.pushText(U1, 'hi', key), true);
  assert.strictEqual(sent[0], key);
  // キーを渡さない呼び出し（作者への警告など）は 409 を成功にしない
  assert.strictEqual(env.ctx.pushText(U1, 'hi'), false);
});

// ---------- store.js：削除の順番とバックアップ ----------

function loadStore() {
  const env = loadGas(['logic.js', 'store.js']);
  env.ctx.nowJst_ = () => '2026-12-11T09:00:00+09:00';
  return env;
}

function seedReminders(env, rows) {
  env.ctx.appendAll_('reminders', rows.map((r) => Object.assign({ notify_offsets: [0], sent_log: [], status: 'active', created_at: 'x' }, r)));
}

test('removeWhere_: 残す行を先に書くので、書き込みが失敗しても元のデータは消えない', () => {
  const env = loadStore();
  seedReminders(env, [
    { reminder_id: 'a', line_user_id: U1, contract_id: 'c1', type: 'custom', label: 'A', due_date: TODAY },
    { reminder_id: 'b', line_user_id: U2, contract_id: 'c2', type: 'custom', label: 'B', due_date: TODAY },
    { reminder_id: 'c', line_user_id: U3, contract_id: 'c3', type: 'custom', label: 'C', due_date: TODAY }
  ]);
  const sh = env.ss.getSheetByName('reminders');
  sh.failNextSetValues = true;
  assert.throws(() => env.ctx.removeWhere_('reminders', (r) => r.reminder_id === 'a'));
  assert.deepStrictEqual(plain(env.ctx.listAllReminders()).map((r) => r.reminder_id), ['a', 'b', 'c']);
  // 普通に消せば、残りが詰まって最後の行は空になる
  assert.strictEqual(env.ctx.removeWhere_('reminders', (r) => r.reminder_id === 'a'), 1);
  assert.deepStrictEqual(plain(env.ctx.listAllReminders()).map((r) => r.reminder_id), ['b', 'c']);
  assert.strictEqual(sh.getLastRow(), 3);
  // 全部消すと、ヘッダーだけが残る
  env.ctx.removeWhere_('reminders', () => true);
  assert.strictEqual(sh.getLastRow(), 1);
});

test('deleteContractData: 先に reminders を消す（途中で失敗しても通知が残らない）', () => {
  const env = loadStore();
  env.ctx.appendAll_('contracts', [{ contract_id: 'c1', line_user_id: U1, carrier: 'docomo', program_code: 'p', version: 'v', purchase_date: TODAY, created_at: 'x' }]);
  seedReminders(env, [{ reminder_id: 'a', line_user_id: U1, contract_id: 'c1', type: 'return_deadline', label: 'A', due_date: TODAY }]);
  const order = [];
  const real = env.ctx.removeWhere_;
  env.ctx.removeWhere_ = (name, fn) => { order.push(name); return real(name, fn); };
  assert.strictEqual(env.ctx.deleteContractData(U1, 'c1'), 1);
  assert.deepStrictEqual(order, ['reminders', 'contracts']);
  assert.strictEqual(env.ctx.listAllReminders().length, 0);
});

test('removeWhere_: 2行目から最後までを1回で書き直す（書き込みは1回だけ）', () => {
  const env = loadStore();
  seedReminders(env, [
    { reminder_id: 'a', line_user_id: U1, contract_id: '', type: 'custom', label: 'A', due_date: TODAY },
    { reminder_id: 'b', line_user_id: U2, contract_id: '', type: 'custom', label: 'B', due_date: TODAY }
  ]);
  const sh = env.ss.getSheetByName('reminders');
  let writes = 0;
  const realGetRange = sh.getRange;
  sh.getRange = (...a) => { const r = realGetRange(...a); const sv = r.setValues; r.setValues = (v) => { writes++; return sv(v); }; r.clearContent = () => { writes++; }; return r; };
  env.ctx.removeWhere_('reminders', (r) => r.reminder_id === 'a');
  assert.strictEqual(writes, 1);
});

test('appendAll_ と backupSheets: 1000行を超えても、行を足して書ける', () => {
  const env = loadStore();
  const rows = [];
  for (let i = 0; i < 1200; i++) rows.push({ reminder_id: 'r' + i, line_user_id: U1, contract_id: '', type: 'custom', label: 'L', due_date: TODAY });
  seedReminders(env, rows);
  assert.strictEqual(env.ctx.listAllReminders().length, 1200);
  const slot = env.ctx.backupSheets(TODAY);
  assert.strictEqual(env.ss.getSheetByName('bk' + slot + '_reminders').getLastRow(), 1201);
});

test('clearStaleBackups: 3日より古い写しと、日付のない（書きかけの）写しの中身を消す', () => {
  const env = loadStore();
  seedReminders(env, [{ reminder_id: 'a', line_user_id: U1, contract_id: '', type: 'custom', label: 'A', due_date: TODAY }]);
  const s0 = env.ctx.backupSheets('2026-12-01');
  const s1 = env.ctx.backupSheets('2026-12-02');
  const s2 = env.ctx.backupSheets('2026-12-03');
  // 12-05 時点：12-01 と 12-02 の写しは古い。12-03 は残す
  const cleared = plain(env.ctx.clearStaleBackups('2026-12-05')).sort();
  assert.deepStrictEqual(cleared, [s0, s1].sort());
  assert.strictEqual(env.ss.getSheetByName('bk' + s0 + '_reminders').getLastRow(), 0);
  assert.strictEqual(env.ss.getSheetByName('bk' + s2 + '_reminders').getLastRow(), 2);
  assert.strictEqual(env.props.getProperty('BACKUP_SLOT_' + s0), null);
  // 日付の記録がない写し（書いている途中で失敗した）も消す
  env.props.deleteProperty('BACKUP_SLOT_' + s2);
  assert.deepStrictEqual(plain(env.ctx.clearStaleBackups('2026-12-04')), [s2]);
});

test('backupSheets: 4つのシートを非表示のシートに写し、日付を記録する', () => {
  const env = loadStore();
  seedReminders(env, [{ reminder_id: 'a', line_user_id: U1, contract_id: '', type: 'custom', label: 'A', due_date: TODAY }]);
  env.ctx.upsertUser(U1);
  const slot = env.ctx.backupSheets(TODAY);
  const bk = env.ss.getSheetByName('bk' + slot + '_reminders');
  assert.ok(bk, 'バックアップのシートがある');
  assert.strictEqual(bk.isSheetHidden(), true);
  assert.strictEqual(bk.getRange(1, 1, 1, 1).getValues()[0][0], 'reminder_id');
  assert.strictEqual(bk.getRange(2, 1, 1, 1).getValues()[0][0], 'a');
  assert.ok(env.ss.getSheetByName('bk' + slot + '_users'));
  assert.ok(env.ss.getSheetByName('bk' + slot + '_contracts'));
  assert.ok(env.ss.getSheetByName('bk' + slot + '_send_log'));
  assert.strictEqual(env.props.getProperty('BACKUP_SLOT_' + slot), TODAY);
  // 元のデータが減ったあとに同じ置き場所へ取り直すと、古い行は残らない
  env.ctx.removeWhere_('reminders', () => true);
  env.ctx.backupSheets(TODAY);
  assert.strictEqual(bk.getLastRow(), 1);
});

// ---------- api.js：回数制限 ----------

const CHANNEL = '1234567890';
/** 署名のない、形だけの IDトークン（テスト用）。n を変えると別のトークンになる */
function jwt(sub, opts) {
  opts = opts || {};
  const b = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return b({ alg: 'HS256' }) + '.' + b({
    iss: opts.iss || 'https://access.line.me', aud: opts.aud || CHANNEL, sub,
    exp: opts.exp || Math.floor(Date.now() / 1000) + 3600, n: opts.n || 0
  }) + '.sig';
}

function loadApi() {
  const env = loadGas(['logic.js', 'store.js', 'api.js'], { props: { ADMIN_EMAIL: 'admin@example.com', LIFF_CHANNEL_ID: CHANNEL } });
  const { ctx } = env;
  env.verifyCalls = 0;
  ctx.todayJst_ = () => TODAY;
  ctx.nowJst_ = () => '2026-12-11T09:00:00+09:00';
  ctx.prop_ = (k) => env.props.getProperty(k) || '';
  // LINE の verify API の代わり：payload の sub をそのまま返す
  ctx.verifyIdToken = (t) => { env.verifyCalls++; return JSON.parse(Buffer.from(t.split('.')[1], 'base64url')).sub; };
  ctx.alertAdmin_ = (kind) => { env.mails.push({ kind }); return true; };
  return env;
}

test('IDトークン：手元の確認で形・宛先・発行元・期限が違うものは、LINE に確かめに行かない', () => {
  const env = loadApi();
  const bad = ['garbage', 'a.b.c', jwt(U1, { aud: '999' }), jwt(U1, { iss: 'https://evil.example' }),
    jwt(U1, { exp: Math.floor(Date.now() / 1000) - 10 }), jwt('not-a-user-id')];
  bad.forEach((t) => assert.deepStrictEqual(plain(env.ctx.handleApi({ action: 'getState', idToken: t })), { ok: false, error: 'INVALID_TOKEN' }));
  assert.strictEqual(env.verifyCalls, 0);
});

test('IDトークン：一度確かめたトークンはキャッシュし、2回目からは LINE に確かめに行かない', () => {
  const env = loadApi();
  const t = jwt(U1);
  for (let i = 0; i < 5; i++) assert.strictEqual(env.ctx.handleApi({ action: 'getState', idToken: t }).ok, true);
  assert.strictEqual(env.verifyCalls, 1);
});

test('回数制限：1人1分30回を超えたら RATE_LIMITED。ほかの人は使える', () => {
  const env = loadApi();
  const t1 = jwt(U1);
  for (let i = 0; i < 30; i++) assert.strictEqual(env.ctx.handleApi({ action: 'getState', idToken: t1 }).ok, true, 'call ' + i);
  assert.deepStrictEqual(plain(env.ctx.handleApi({ action: 'getState', idToken: t1 })), { ok: false, error: 'RATE_LIMITED' });
  assert.strictEqual(env.ctx.handleApi({ action: 'getState', idToken: jwt(U2) }).ok, true);
});

test('回数制限：キャッシュにないトークンの確認（UrlFetch）は全体で1分60回まで。確認済みの人はそのまま使える', () => {
  const env = loadApi();
  const known = jwt(U3);
  assert.strictEqual(env.ctx.handleApi({ action: 'getState', idToken: known }).ok, true);
  env.ctx.verifyIdToken = () => { env.verifyCalls++; return null; };   // 偽のトークンは LINE で断られる
  for (let i = 0; i < 59; i++) env.ctx.handleApi({ action: 'getState', idToken: jwt(U1, { n: i + 1 }) });
  assert.strictEqual(env.verifyCalls, 60);
  assert.deepStrictEqual(plain(env.ctx.handleApi({ action: 'getState', idToken: jwt(U1, { n: 999 }) })), { ok: false, error: 'RATE_LIMITED' });
  assert.strictEqual(env.verifyCalls, 60);
  assert.strictEqual(env.ctx.handleApi({ action: 'getState', idToken: known }).ok, true);
});

test('API のサーバーエラーは作者に知らせ、利用者には SERVER_ERROR を返す', () => {
  const env = loadApi();
  env.ctx.listContracts = () => { throw new Error('sheet broken'); };
  assert.deepStrictEqual(plain(env.ctx.handleApi({ action: 'getState', idToken: jwt(U1) })), { ok: false, error: 'SERVER_ERROR' });
  assert.deepStrictEqual(env.mails.map((m) => m.kind), ['api_error']);
});
