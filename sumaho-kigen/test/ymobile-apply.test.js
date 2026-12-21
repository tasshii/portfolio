'use strict';
// ワイモバイル（input_base: confirmed_dates）で「受付開始日だけ登録 → 後から申込日を入れる」ときに、
// 受付開始日の reminder が二重にならないことのテスト。
// gas/logic.js と gas/api.js を vm で読み込み、store・LINE・plans の関数はメモリ上のスタブにする。入力はすべて架空の値。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const plans = JSON.parse(fs.readFileSync(path.join(root, 'data', 'plans.json'), 'utf8'));
const Calc = require(path.join(root, 'liff', 'calc.js'));
const plain = (v) => JSON.parse(JSON.stringify(v));

const U1 = 'U' + '1'.repeat(32);
const U2 = 'U' + '2'.repeat(32);

/** logic.js + api.js と、メモリ上の store を持つ環境を作る */
function makeEnv() {
  const db = { contracts: [], reminders: [] };
  let seq = 0;
  let clock = 0;
  const id = (p) => p + (++seq);
  const now = () => '2026-12-10T09:00:' + String(clock++).padStart(2, '0') + '+09:00';
  const strip = (o) => { const c = Object.assign({}, o); delete c.line_user_id; return plain(c); };
  const lockLog = { depth: 0, maxDepth: 0, acquired: 0, writesOutside: 0 };
  const ctx = {
    console: { log() {}, error() {} },
    // store.js の withLock_ の代わり（再入可能。書き込みがロックの中で行われたかを記録する）
    withLock_: (fn) => {
      if (lockLog.depth === 0) lockLog.acquired++;
      lockLog.depth++;
      lockLog.maxDepth = Math.max(lockLog.maxDepth, lockLog.depth);
      try { return fn(); } finally { lockLog.depth--; }
    },
    // main.js / line.js
    todayJst_: () => '2026-12-10',
    loadPlans_: () => plans,
    findProgram_: (p, code) => (p.programs || []).find((x) => x.code === code) || null,
    verifyIdToken: (t) => (t === 'tok1' ? U1 : t === 'tok2' ? U2 : null),
    getProfileStatus: () => 200,
    // store.js
    upsertUser: () => {},
    getUser: () => null,
    listContracts: (u) => db.contracts.filter((c) => c.line_user_id === u).map(strip),
    listReminders: (u) => db.reminders.filter((r) => r.line_user_id === u).map(strip),
    countReminders: (u) => db.reminders.filter((r) => r.line_user_id === u).length,
    addContractWithReminders: (u, c, rs) => {
      if (!lockLog.depth) lockLog.writesOutside++;
      const created = now();
      const row = Object.assign({ contract_id: id('C'), line_user_id: u, created_at: created }, c);
      db.contracts.push(row);
      const rows = rs.map((r) => Object.assign({ reminder_id: id('R'), line_user_id: u, contract_id: row.contract_id,
        sent_log: [], status: 'active', created_at: created }, plain(r)));
      db.reminders.push(...rows);
      return { contract: strip(row), reminders: rows.map(strip) };
    },
    addReminderRow: (u, r, contractId) => {
      if (!lockLog.depth) lockLog.writesOutside++;
      const row = Object.assign({ reminder_id: id('R'), line_user_id: u, contract_id: contractId || '',
        sent_log: [], status: 'active', created_at: now() }, plain(r));
      db.reminders.push(row);
      return strip(row);
    },
    updateReminderFields: (u, rid, fields) => {
      if (!lockLog.depth) lockLog.writesOutside++;
      const r = db.reminders.find((x) => x.line_user_id === u && x.reminder_id === rid);
      if (!r) return null;
      ['type', 'label', 'due_date', 'notify_offsets', 'sent_log', 'status'].forEach((k) => {
        if (k in fields) r[k] = plain(fields[k]);
      });
      return strip(r);
    }
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(root, 'gas', 'logic.js'), 'utf8'), ctx, { filename: 'logic.js' });
  vm.runInContext(fs.readFileSync(path.join(root, 'gas', 'api.js'), 'utf8'), ctx, { filename: 'api.js' });
  // IDトークンの手元の確認とキャッシュ（notify-hardening.test.js で確かめている）は飛ばし、上の verifyIdToken だけを使う
  ctx.verifyIdTokenCached_ = (t) => ctx.verifyIdToken(t);
  const api = (tok, body) => plain(ctx.handleApi(Object.assign({ idToken: tok }, body)));
  return { ctx, db, api, lockLog };
}

const YM = { carrier: 'ymobile', programCode: 'ymobile_shintoku_a' };
const START = '2028-01-12';
const summary = (rs) => rs.map((r) => [r.type, r.due_date]).sort();

test('受付開始日だけ登録 → setApplyDate で回収・査定完了期限が1件増え、同じ日なら何も変えない', () => {
  const { db, api } = makeEnv();
  const a = api('tok1', Object.assign({ action: 'addContract', startDate: START }, YM));
  assert.ok(a.ok, JSON.stringify(a));
  assert.strictEqual(a.data.merged, undefined);
  const cid = a.data.contract.contract_id;
  assert.deepStrictEqual(summary(a.data.reminders), [['return_start', START]]);

  const s1 = api('tok1', { action: 'setApplyDate', contractId: cid, applyDate: '2028-01-25' });
  assert.ok(s1.ok, JSON.stringify(s1));
  assert.deepStrictEqual(summary(s1.data.reminders), [['return_collection', '2028-02-29'], ['return_start', START]]);
  assert.strictEqual(s1.data.contract.contract_id, cid);

  // 送信済みの記録を付けてから、同じ申込日でもう一度
  const coll = db.reminders.find((r) => r.type === 'return_collection');
  coll.sent_log = [7];
  const s2 = api('tok1', { action: 'setApplyDate', contractId: cid, applyDate: '2028-01-25' });
  assert.ok(s2.ok);
  assert.strictEqual(db.reminders.length, 2);
  assert.deepStrictEqual(db.reminders.find((r) => r.type === 'return_collection').sent_log, [7], 'sent_log を保持');

  // 申込日を変更 → 1件のまま、期限が変わり、sent_log は空に戻る
  coll.status = 'done';
  const s3 = api('tok1', { action: 'setApplyDate', contractId: cid, applyDate: '2028-02-03' });
  assert.ok(s3.ok);
  assert.strictEqual(db.reminders.length, 2);
  const c3 = db.reminders.find((r) => r.type === 'return_collection');
  assert.strictEqual(c3.reminder_id, coll.reminder_id, '同じ行を更新');
  assert.strictEqual(c3.due_date, '2028-03-31');
  assert.match(c3.label, /2028年2月3日に申し込んだ場合/);
  assert.deepStrictEqual(c3.sent_log, []);
  assert.strictEqual(c3.status, 'active');
  assert.strictEqual(db.reminders.filter((r) => r.type === 'return_start').length, 1, '受付開始日は1件のまま');
});

test('addContract で同じ受付開始日と申込日を再入力しても、契約も reminder も増えない（merged）', () => {
  const { db, api } = makeEnv();
  const a = api('tok1', Object.assign({ action: 'addContract', startDate: START }, YM));
  const cid = a.data.contract.contract_id;

  const b = api('tok1', Object.assign({ action: 'addContract', startDate: START, applyDate: '2028-01-25' }, YM));
  assert.ok(b.ok, JSON.stringify(b));
  assert.strictEqual(b.data.merged, true);
  assert.strictEqual(b.data.contract.contract_id, cid);
  assert.deepStrictEqual(summary(b.data.reminders), [['return_collection', '2028-02-29'], ['return_start', START]]);

  const c = api('tok1', Object.assign({ action: 'addContract', startDate: START, applyDate: '2028-01-25' }, YM));
  assert.strictEqual(c.data.merged, true);
  const d = api('tok1', Object.assign({ action: 'addContract', startDate: START }, YM));
  assert.strictEqual(d.data.merged, true);
  assert.deepStrictEqual(summary(d.data.reminders), summary(b.data.reminders), '申込日なしの再登録は既存をそのまま返す');
  assert.strictEqual(db.contracts.length, 1);
  assert.strictEqual(db.reminders.length, 2);

  // 申込日を変えて再登録 → 回収期限だけ更新
  const e = api('tok1', Object.assign({ action: 'addContract', startDate: START, applyDate: '2028-02-03' }, YM));
  assert.strictEqual(e.data.merged, true);
  assert.deepStrictEqual(summary(e.data.reminders), [['return_collection', '2028-03-31'], ['return_start', START]]);
  assert.strictEqual(db.reminders.length, 2);
});

test('受付開始日が違う別の端末は別の契約。setApplyDate はそれぞれの端末にだけ効く', () => {
  const { db, api } = makeEnv();
  const a = api('tok1', Object.assign({ action: 'addContract', startDate: START, applyDate: '2028-01-25' }, YM));
  const b = api('tok1', Object.assign({ action: 'addContract', startDate: '2028-06-01' }, YM));
  assert.ok(b.ok);
  assert.strictEqual(b.data.merged, undefined);
  assert.notStrictEqual(b.data.contract.contract_id, a.data.contract.contract_id);
  assert.strictEqual(db.contracts.length, 2);
  const beforeA = plain(db.reminders.filter((r) => r.contract_id === a.data.contract.contract_id));

  const s = api('tok1', { action: 'setApplyDate', contractId: b.data.contract.contract_id, applyDate: '2028-06-10' });
  assert.deepStrictEqual(summary(s.data.reminders), [['return_collection', '2028-07-31'], ['return_start', '2028-06-01']]);
  assert.deepStrictEqual(plain(db.reminders.filter((r) => r.contract_id === a.data.contract.contract_id)), beforeA, '元の端末は変わらない');

  const s2 = api('tok1', { action: 'setApplyDate', contractId: a.data.contract.contract_id, applyDate: '2028-02-03' });
  assert.deepStrictEqual(summary(s2.data.reminders), [['return_collection', '2028-03-31'], ['return_start', START]]);
  assert.deepStrictEqual(summary(db.reminders.filter((r) => r.contract_id === b.data.contract.contract_id)),
    [['return_collection', '2028-07-31'], ['return_start', '2028-06-01']], '別の端末は変わらない');
});

test('他のユーザーの同じ受付開始日には合流しない。他人の contractId は NOT_FOUND', () => {
  const { db, api } = makeEnv();
  const a = api('tok1', Object.assign({ action: 'addContract', startDate: START }, YM));
  const b = api('tok2', Object.assign({ action: 'addContract', startDate: START, applyDate: '2028-01-25' }, YM));
  assert.ok(b.ok);
  assert.strictEqual(b.data.merged, undefined);
  assert.strictEqual(db.contracts.length, 2);
  assert.deepStrictEqual(api('tok2', { action: 'setApplyDate', contractId: a.data.contract.contract_id, applyDate: '2028-01-25' }),
    { ok: false, error: 'NOT_FOUND' });
  assert.strictEqual(db.reminders.filter((r) => r.line_user_id === U1).length, 1, 'U1 のデータは変わらない');
});

test('setApplyDate のエラー：UQ の契約、存在しない契約は NOT_FOUND。申込日が受付開始日より前・不正は BAD_REQUEST', () => {
  const { db, api } = makeEnv();
  const uq = api('tok1', { action: 'addContract', carrier: 'uq', programCode: 'uq_smatoku', purchaseDate: '2026-01-20' });
  assert.ok(uq.ok, JSON.stringify(uq));
  assert.deepStrictEqual(api('tok1', { action: 'setApplyDate', contractId: uq.data.contract.contract_id, applyDate: '2028-01-25' }),
    { ok: false, error: 'NOT_FOUND' });
  assert.deepStrictEqual(api('tok1', { action: 'setApplyDate', contractId: 'nope', applyDate: '2028-01-25' }), { ok: false, error: 'NOT_FOUND' });
  assert.deepStrictEqual(api('tok1', { action: 'setApplyDate', applyDate: '2028-01-25' }), { ok: false, error: 'BAD_REQUEST' });

  const a = api('tok1', Object.assign({ action: 'addContract', startDate: START }, YM));
  const cid = a.data.contract.contract_id;
  const n = db.reminders.length;
  assert.deepStrictEqual(api('tok1', { action: 'setApplyDate', contractId: cid, applyDate: '2028-01-11' }), { ok: false, error: 'BAD_REQUEST' });
  assert.deepStrictEqual(api('tok1', { action: 'setApplyDate', contractId: cid, applyDate: '2028-02-30' }), { ok: false, error: 'BAD_REQUEST' });
  assert.deepStrictEqual(api('tok1', { action: 'setApplyDate', contractId: cid }), { ok: false, error: 'BAD_REQUEST' });
  assert.strictEqual(db.reminders.length, n, 'エラーのときは保存しない');
  // 受付開始日と同じ日の申込は可
  assert.ok(api('tok1', { action: 'setApplyDate', contractId: cid, applyDate: START }).ok);
});

test('参考値（estimateWindows）の日付は、どの reminder にも入らない', () => {
  const { db, api, ctx } = makeEnv();
  const p = plans.programs.find((x) => x.code === 'ymobile_shintoku_a');
  const est = plain(ctx.estimateWindows(p, '2026-01-10'));
  assert.deepStrictEqual(est.map((e) => e.ym), ['2028-01']);
  api('tok1', Object.assign({ action: 'addContract', startDate: '2028-03-05', applyDate: '2028-03-20', purchaseDate: '2026-01-10' }, YM));
  assert.ok(db.reminders.length > 0);
  db.reminders.forEach((r) => {
    assert.notStrictEqual(r.due_date.slice(0, 7), est[0].ym, r.type);
    assert.ok(!r.label.includes(est[0].label), r.type);
  });
});

test('findSameConfirmedContract / planApplyDate：logic.js と calc.js が同じ結果', () => {
  const { ctx } = makeEnv();
  const p = plans.programs.find((x) => x.code === 'ymobile_shintoku_a');
  const contracts = [
    { contract_id: 'C2', program_code: 'ymobile_shintoku_a', created_at: '2026-12-10T10:00:00+09:00' },
    { contract_id: 'C1', program_code: 'ymobile_shintoku_a', created_at: '2026-12-10T09:00:00+09:00' },
    { contract_id: 'C3', program_code: 'uq_smatoku', created_at: '2026-12-01T09:00:00+09:00' },
    { contract_id: 'C4', program_code: 'ymobile_shintoku_a', created_at: '2026-12-01T09:00:00+09:00' }
  ];
  const reminders = [
    { contract_id: 'C1', type: 'return_start', due_date: START },
    { contract_id: 'C2', type: 'return_start', due_date: START },
    { contract_id: 'C3', type: 'return_start', due_date: START },
    { contract_id: 'C4', type: 'return_collection', due_date: START }
  ];
  const run = (fn, ...args) => {
    const a = plain(ctx[fn](...args));
    assert.deepStrictEqual(plain(Calc[fn](...args)), a, fn);
    return a;
  };
  assert.strictEqual(run('findSameConfirmedContract', contracts, reminders, 'ymobile_shintoku_a', START).contract_id, 'C1', '最も古いもの');
  assert.strictEqual(run('findSameConfirmedContract', contracts, reminders, 'ymobile_shintoku_a', '2028-01-13'), null);
  assert.strictEqual(run('findSameConfirmedContract', [], [], 'ymobile_shintoku_a', START), null);

  const add = run('planApplyDate', p, START, '2028-01-25', null);
  assert.strictEqual(add.action, 'add');
  assert.deepStrictEqual([add.fields.type, add.fields.due_date], ['return_collection', '2028-02-29']);
  const existing = Object.assign({ reminder_id: 'R1', sent_log: [7], status: 'active' }, add.fields);
  assert.strictEqual(run('planApplyDate', p, START, '2028-01-25', existing).action, 'none');
  // 同じ月の別の日：期限は同じでも label（申込日）が違うので update
  const upd = run('planApplyDate', p, START, '2028-01-26', existing);
  assert.strictEqual(upd.action, 'update');
  assert.deepStrictEqual([upd.fields.due_date, upd.fields.sent_log, upd.fields.status], ['2028-02-29', [], 'active']);
  assert.deepStrictEqual(run('planApplyDate', p, START, '2028-01-11', null), { action: 'none', fields: null });
  const uq = plans.programs.find((x) => x.code === 'uq_smatoku');
  assert.deepStrictEqual(run('planApplyDate', uq, START, '2028-01-25', null), { action: 'none', fields: null });
});

test('同じ受付開始日でも購入日が違う2台は別の契約。互いの回収・査定完了期限を書き換えない', () => {
  const { db, api } = makeEnv();
  const a = api('tok1', Object.assign({ action: 'addContract', startDate: START, purchaseDate: '2026-01-05', applyDate: '2028-01-20' }, YM));
  const b = api('tok1', Object.assign({ action: 'addContract', startDate: START, purchaseDate: '2026-01-06', applyDate: '2028-02-03' }, YM));
  assert.ok(a.ok && b.ok);
  assert.strictEqual(b.data.merged, undefined, '合流しない');
  assert.notStrictEqual(a.data.contract.contract_id, b.data.contract.contract_id);
  assert.strictEqual(db.contracts.length, 2);
  const collOf = (cid) => db.reminders.filter((r) => r.contract_id === cid && r.type === 'return_collection').map((r) => r.due_date);
  assert.deepStrictEqual(collOf(a.data.contract.contract_id), ['2028-02-29']);
  assert.deepStrictEqual(collOf(b.data.contract.contract_id), ['2028-03-31']);
  // それぞれの購入日で再入力すると、それぞれに合流する
  const a2 = api('tok1', Object.assign({ action: 'addContract', startDate: START, purchaseDate: '2026-01-05', applyDate: '2028-02-10' }, YM));
  assert.strictEqual(a2.data.merged, true);
  assert.strictEqual(a2.data.contract.contract_id, a.data.contract.contract_id);
  assert.deepStrictEqual(collOf(a.data.contract.contract_id), ['2028-03-31']);
  assert.deepStrictEqual(collOf(b.data.contract.contract_id), ['2028-03-31']);
  assert.strictEqual(db.reminders.length, 4);
});

test('購入日が同じ、または片方が空なら合流する', () => {
  const same = makeEnv();
  same.api('tok1', Object.assign({ action: 'addContract', startDate: START, purchaseDate: '2026-01-05' }, YM));
  const r1 = same.api('tok1', Object.assign({ action: 'addContract', startDate: START, purchaseDate: '2026-01-05', applyDate: '2028-01-20' }, YM));
  assert.strictEqual(r1.data.merged, true);
  assert.strictEqual(same.db.contracts.length, 1);

  const newEmpty = makeEnv();
  newEmpty.api('tok1', Object.assign({ action: 'addContract', startDate: START, purchaseDate: '2026-01-05' }, YM));
  assert.strictEqual(newEmpty.api('tok1', Object.assign({ action: 'addContract', startDate: START }, YM)).data.merged, true, '新しい入力が空');

  const oldEmpty = makeEnv();
  oldEmpty.api('tok1', Object.assign({ action: 'addContract', startDate: START }, YM));
  assert.strictEqual(oldEmpty.api('tok1', Object.assign({ action: 'addContract', startDate: START, purchaseDate: '2026-01-05' }, YM)).data.merged, true, '既存が空');
  assert.strictEqual(oldEmpty.db.contracts.length, 1);
});

test('findSameConfirmedContract：購入日の扱いが logic.js と calc.js で同じ', () => {
  const { ctx } = makeEnv();
  const contracts = [
    { contract_id: 'C1', program_code: 'ymobile_shintoku_a', purchase_date: '2026-01-05', created_at: '1' },
    { contract_id: 'C2', program_code: 'ymobile_shintoku_a', purchase_date: '', created_at: '2' }
  ];
  const reminders = [
    { contract_id: 'C1', type: 'return_start', due_date: START },
    { contract_id: 'C2', type: 'return_start', due_date: START }
  ];
  const run = (pd) => {
    const a = plain(ctx.findSameConfirmedContract(contracts, reminders, 'ymobile_shintoku_a', START, pd));
    assert.deepStrictEqual(plain(Calc.findSameConfirmedContract(contracts, reminders, 'ymobile_shintoku_a', START, pd)), a);
    return a && a.contract_id;
  };
  assert.strictEqual(run('2026-01-05'), 'C1');
  assert.strictEqual(run('2026-01-06'), 'C2', '購入日が違う C1 は除き、購入日が空の C2 に合流');
  assert.strictEqual(run(''), 'C1');
  assert.strictEqual(run(undefined), 'C1');
  const onlyC1 = contracts.slice(0, 1);
  assert.strictEqual(ctx.findSameConfirmedContract(onlyC1, reminders, 'ymobile_shintoku_a', START, '2026-01-06'), null);
});

test('探してから書くまでが1つのロックの中（書き込みはすべてロックの中、入れ子でも取得は1回）', () => {
  const { api, lockLog } = makeEnv();
  const a = api('tok1', Object.assign({ action: 'addContract', startDate: START }, YM));
  assert.strictEqual(lockLog.acquired, 1);
  api('tok1', Object.assign({ action: 'addContract', startDate: START, applyDate: '2028-01-20' }, YM));
  assert.strictEqual(lockLog.acquired, 2);
  api('tok1', { action: 'setApplyDate', contractId: a.data.contract.contract_id, applyDate: '2028-02-03' });
  assert.strictEqual(lockLog.acquired, 3);
  assert.strictEqual(lockLog.writesOutside, 0, 'ロックの外での書き込みはない');
  assert.strictEqual(lockLog.depth, 0);
});

test('store.js の withLock_ は再入可能：入れ子でも LockService の取得・解放は1回だけ', () => {
  const calls = [];
  const sctx = {
    LockService: { getScriptLock: () => ({ waitLock: () => calls.push('wait'), releaseLock: () => calls.push('release') }) }
  };
  vm.createContext(sctx);
  vm.runInContext(fs.readFileSync(path.join(root, 'gas', 'store.js'), 'utf8'), sctx, { filename: 'store.js' });
  const r = sctx.withLock_(() => sctx.withLock_(() => sctx.withLock_(() => 42)));
  assert.strictEqual(r, 42);
  assert.deepStrictEqual(calls, ['wait', 'release']);
  // 中で例外が出ても解放され、次の呼び出しでまた取得できる
  assert.throws(() => sctx.withLock_(() => sctx.withLock_(() => { throw new Error('x'); })));
  assert.deepStrictEqual(calls, ['wait', 'release', 'wait', 'release']);
  sctx.withLock_(() => 1);
  assert.deepStrictEqual(calls.length, 6);
});
