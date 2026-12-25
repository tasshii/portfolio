'use strict';
// UQ mobile（スマホトクするプログラム／＋ for UQ mobile／かえトク（旧））と、
// ワイモバイル（新トクするサポート（A））の計算のテスト。入力はすべて架空の値。
// 2026-12-13 に公式ページで条件を確認して直した（まだ確認できていない点は plans.json の notes 参照）。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const logic = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(root, 'gas', 'logic.js'), 'utf8'), logic, { filename: 'logic.js' });
const Calc = require(path.join(root, 'liff', 'calc.js'));
const plans = JSON.parse(fs.readFileSync(path.join(root, 'data', 'plans.json'), 'utf8'));
const plain = (v) => JSON.parse(JSON.stringify(v));
const prog = (code) => {
  const p = plans.programs.find((x) => x.code === code);
  assert.ok(p, code + ' が plans.json にない');
  return p;
};

// logic.js と calc.js の両方で実行し、一致を確かめてから結果を返す
function both(fn, ...args) {
  const a = plain(logic[fn](...args));
  const b = plain(Calc[fn](...args));
  assert.deepStrictEqual(b, a, fn + ' が calc.js と logic.js で一致すること ' + JSON.stringify(args.slice(1)));
  return a;
}

// 2026-12-13：公式ページで確認した値に合わせて直した（以前は依頼者の指示による仮の条件）。
// - 通常版は2026年12月9日で受付終了、＋は2026年12月10日に受付開始。そのため購入日の例は版ごとに分ける。
// - 25か月目の label は「最終回分が不要になる回収の期限」（以前は「最終期限ではありません」）。kind は milestone のまま。
// - 郵送の期限：通常版は公式FAQで「申込の翌月25日までに郵送・店頭は翌月末」（next_month_25。発送か到着かは公式に書いていないので言い切らない）。
//   ＋は公式ページに具体的な期限がないので unknown のまま。
const UQ_CASES = {
  uq_smatoku: {
    // [購入日, 13か月目の1日, 25か月目の末日]
    main: ['2026-01-20', '2027-01-01', '2028-01-31', '2027年1月', '2028年1月'],
    edges: [['2026-01-31', '2027-01-01', '2028-01-31'], ['2025-12-31', '2026-12-01', '2027-12-31'],
      ['2026-02-28', '2027-02-01', '2028-02-29'], ['2026-12-09', '2027-12-01', '2028-12-31']],
    arrival: 'next_month_25', fee: 0, unverifiedPeriod: undefined, effectiveFrom: '2024-06-03', effectiveTo: '2026-12-09'
  },
  uq_smatoku_plus: {
    main: ['2026-12-20', '2027-12-01', '2028-12-31', '2027年12月', '2028年12月'],
    edges: [['2026-12-10', '2027-12-01', '2028-12-31'], ['2026-12-31', '2027-12-01', '2028-12-31'],
      ['2027-01-31', '2028-01-01', '2029-01-31'], ['2030-02-28', '2031-02-01', '2032-02-29']],
    arrival: 'next_month_25', fee: 22000, unverifiedPeriod: undefined, effectiveFrom: '2026-12-10', effectiveTo: null
  }
};
const UQ = Object.keys(UQ_CASES);

// ---------- UQ mobile ----------

UQ.forEach((code) => {
  const c = UQ_CASES[code];
  const [buy, startDue, msDue, startYm, msYm] = c.main;

  test(code + '：' + buy + '購入 → 13か月目は' + startYm + '、25か月目は' + msYm + '（目安）', () => {
    const p = prog(code);
    assert.strictEqual(logic.programInputBase(p), 'purchase_date');
    const rs = both('buildProgramReminders', p, buy);
    assert.strictEqual(rs.length, 2, '郵送の別項目は作らない（separate_item なし）');

    const start = rs[0];
    assert.strictEqual(start.type, 'return_start');
    assert.strictEqual(start.due_date, startDue);
    assert.strictEqual(start.label, (p.label_name || p.name) + '：13か月目（' + startYm + '）＝プログラムを利用できるようになる月');

    const ms = rs[1];
    assert.strictEqual(ms.type, 'return_milestone');
    assert.strictEqual(ms.due_date, msDue);
    assert.ok(ms.label.includes('25か月目（' + msYm + '）'), ms.label);
    // 2026-12-25：25カ月目より後の返却でも残りが不要と公式で確認したので、「回収の期限」から目安の書き方に直した
    assert.ok(ms.label.includes('分け直される前の目安'), ms.label);
    assert.ok(!ms.label.includes('回収の期限'), ms.label);

    assert.ok(!rs.some((r) => r.type === 'return_shipping' || r.type === 'return'), '郵送・最終期限の項目はない');
  });

  test(code + '：月末・年末の購入でも暦月で数える（受付期間の外は計算しない）', () => {
    const p = prog(code);
    c.edges.forEach(([d, s13, e25]) => {
      assert.deepStrictEqual(both('buildProgramReminders', p, d).map((r) => r.due_date), [s13, e25], d);
    });
    // 年月だけ・不正な日付は計算しない
    assert.deepStrictEqual(both('buildProgramReminders', p, buy.slice(0, 7)), []);
    assert.deepStrictEqual(both('buildProgramReminders', p, '2026-02-30'), []);
    // 受付期間の外：通常版は2026-12-10以降、＋は2026-12-09以前に当てはまる版がない
    const outside = code === 'uq_smatoku' ? '2026-12-10' : '2026-12-09';
    assert.deepStrictEqual(both('buildProgramReminders', p, outside), [], outside);
  });

  test(code + '：データの前提（公式で確認した値。verified は false のまま）', () => {
    const p = prog(code);
    assert.strictEqual(p.carrier, 'uq');
    assert.strictEqual(p.carrier_name, 'UQ mobile');
    assert.strictEqual(p.versions.length, 1);
    const v = p.versions[0];
    assert.strictEqual(v.effective_period_unverified, c.unverifiedPeriod);
    assert.strictEqual(v.effective_from, c.effectiveFrom);
    assert.strictEqual(v.effective_to, c.effectiveTo);
    assert.strictEqual(v.shipping.arrival, c.arrival);
    assert.strictEqual(v.fee_max_yen, c.fee);
    assert.strictEqual(v.checked_at, '2026-12-25');
    assert.strictEqual(v.verified, false, 'まだ公式で確かめられていない項目がある');
    assert.ok(v.user_note && !/https?:/.test(v.user_note), '利用者向けの注意に URL を書かない');
  });
});

test('UQ 通常版と＋版：受付期間がつながっていて、どの購入日でも版は1つだけ', () => {
  const a = prog('uq_smatoku');
  const b = prog('uq_smatoku_plus');
  assert.strictEqual(logic.findVersion(a, '2026-12-09').version, 'current');
  assert.strictEqual(logic.findVersion(a, '2026-12-10'), null);
  assert.strictEqual(logic.findVersion(b, '2026-12-09'), null);
  assert.strictEqual(logic.findVersion(b, '2026-12-10').version, 'current');
});

test('UQ：通常版と＋版は別プログラム', () => {
  assert.notStrictEqual(prog('uq_smatoku').name, prog('uq_smatoku_plus').name);
  assert.strictEqual(prog('uq_smatoku_plus').name, 'スマホトクするプログラム＋ for UQ mobile');
});

test('UQ かえトクプログラム（旧）：計算しない（manual_only）', () => {
  const p = prog('uq_kaetoku');
  assert.strictEqual(logic.isManualOnly(p), true);
  assert.strictEqual(Calc.isManualOnly(p), true);
  assert.strictEqual(logic.isManualOnly(prog('uq_smatoku')), false);
  assert.ok(p.manual_note);
  assert.deepStrictEqual(p.versions, []);
  assert.deepStrictEqual(both('buildProgramReminders', p, '2026-01-20'), []);
  assert.deepStrictEqual(both('estimateWindows', p, '2026-01-20'), []);
  assert.deepStrictEqual(both('buildConfirmedReminders', p, { startDate: '2028-01-01' }), []);
});

// ---------- ワイモバイル ----------

const YM = 'ymobile_shintoku_a';

test('ワイモバイル：確認した日付が基準。buildProgramReminders は空配列', () => {
  const p = prog(YM);
  assert.strictEqual(logic.programInputBase(p), 'confirmed_dates');
  assert.strictEqual(Calc.programInputBase(p), 'confirmed_dates');
  assert.deepStrictEqual(both('buildProgramReminders', p, '2026-01-10'), []);
  assert.match(p.versions[0].notes, /通知・カレンダーには使わない/);
  assert.strictEqual(p.versions[0].verified, true, '2026-12-25 に最新の提供条件書で確認');
});

test('ワイモバイル：estimateWindows は表示専用の目安（2026-01-10購入 → 2028-01）', () => {
  const p = prog(YM);
  const es = both('estimateWindows', p, '2026-01-10');
  assert.strictEqual(es.length, 1);
  assert.strictEqual(es[0].n, 25);
  assert.strictEqual(es[0].ym, '2028-01');
  assert.strictEqual(es[0].label, p.versions[0].windows[0].label);
  assert.deepStrictEqual(both('estimateWindows', p, '2026-12-31').map((e) => e.ym), ['2028-12']);
  assert.deepStrictEqual(both('estimateWindows', p, '2026-01'), []);
  assert.deepStrictEqual(both('estimateWindows', p, 'x'), []);
  // estimate_only のウィンドウがないプログラムでは空
  assert.deepStrictEqual(both('estimateWindows', prog('uq_smatoku'), '2026-01-10'), []);
});

test('ワイモバイル：受付開始日だけ → 受付開始の1件', () => {
  const p = prog(YM);
  const rs = both('buildConfirmedReminders', p, { startDate: '2028-01-12' });
  assert.deepStrictEqual(rs, [{
    type: 'return_start',
    label: p.name + '：特典の受付開始日（My Y!mobileで確認した日）',
    due_date: '2028-01-12',
    notify_offsets: [7, 0]
  }]);
  // applyDate が空文字・null でも同じ
  assert.deepStrictEqual(both('buildConfirmedReminders', p, { startDate: '2028-01-12', applyDate: '' }), rs);
  assert.deepStrictEqual(both('buildConfirmedReminders', p, { startDate: '2028-01-12', applyDate: null }), rs);
});

test('ワイモバイル：申込日 2028-01-15 → 回収・査定完了期限は 2028-02-29（うるう年）', () => {
  const p = prog(YM);
  const rs = both('buildConfirmedReminders', p, { startDate: '2028-01-12', applyDate: '2028-01-15' });
  assert.strictEqual(rs.length, 2);
  const [start, coll] = rs;
  assert.strictEqual(start.type, 'return_start');
  assert.strictEqual(start.due_date, '2028-01-12');
  assert.deepStrictEqual(coll, {
    type: 'return_collection',
    label: p.name + '：回収・査定完了期限（2028年1月15日に申し込んだ場合）',
    due_date: '2028-02-29',
    notify_offsets: [7, 0]
  });
  // 受付開始日と同じ日の申込は可。平年・年またぎ
  assert.strictEqual(both('buildConfirmedReminders', p, { startDate: '2027-01-15', applyDate: '2027-01-15' })[1].due_date, '2027-02-28');
  assert.strictEqual(both('buildConfirmedReminders', p, { startDate: '2028-12-01', applyDate: '2028-12-20' })[1].due_date, '2029-01-31');
});

test('ワイモバイル：受付開始と回収期限の type・label を混同しない', () => {
  const p = prog(YM);
  const rs = both('buildConfirmedReminders', p, { startDate: '2028-01-12', applyDate: '2028-01-15' });
  const start = rs.find((r) => r.type === 'return_start');
  const coll = rs.find((r) => r.type === 'return_collection');
  assert.ok(start && coll);
  assert.match(start.label, /受付開始日/);
  assert.ok(!/回収|査定/.test(start.label));
  assert.match(coll.label, /回収・査定完了期限/);
  assert.ok(!/受付開始/.test(coll.label));
  assert.notStrictEqual(start.due_date, coll.due_date);
});

test('ワイモバイル：不正な入力は空配列', () => {
  const p = prog(YM);
  assert.deepStrictEqual(both('buildConfirmedReminders', p, { startDate: '2028-01-12', applyDate: '2028-01-11' }), [], '申込日が受付開始日より前');
  assert.deepStrictEqual(both('buildConfirmedReminders', p, { startDate: '2028-01-12', applyDate: '2028-02-30' }), [], '申込日が不正');
  assert.deepStrictEqual(both('buildConfirmedReminders', p, { startDate: '2028-01-12', applyDate: '2028-01' }), [], '申込日が年月');
  assert.deepStrictEqual(both('buildConfirmedReminders', p, { startDate: '2027-02-29' }), [], '受付開始日が不正');
  assert.deepStrictEqual(both('buildConfirmedReminders', p, {}), [], '受付開始日なし');
  assert.deepStrictEqual(both('buildConfirmedReminders', p, null), []);
  assert.deepStrictEqual(both('buildConfirmedReminders', p, { startDate: '2028-01-12' }, 'no-such-version'), [], '存在しない版');
  assert.strictEqual(both('buildConfirmedReminders', p, { startDate: '2028-01-12' }, 'current').length, 1, '版を指定');
  // confirmed_dates 以外のプログラムでは作らない
  assert.deepStrictEqual(both('buildConfirmedReminders', prog('uq_smatoku'), { startDate: '2028-01-12' }), []);
  assert.deepStrictEqual(both('buildConfirmedReminders', prog('docomo_kaedoki'), { startDate: '2028-01-12' }), []);
});

test('通知文：回収・査定完了期限は通常の期限と同じ表示', () => {
  const p = prog(YM);
  const coll = plain(logic.buildConfirmedReminders(p, { startDate: '2028-01-12', applyDate: '2028-01-15' }))[1];
  const r = Object.assign({ reminder_id: 'x', status: 'active', sent_log: [] }, coll);
  const items = logic.selectDueToday([r], '2028-02-29', false);
  assert.strictEqual(items.length, 1);
  const s = logic.formatDigest(items, '2028-02-29');
  assert.match(s, /回収・査定完了期限/);
  assert.match(s, /今日が期限です/);
  assert.strictEqual(logic.selectDueToday([r], '2028-02-22', false)[0].offset, 7);
});

test('calc.js と logic.js：plans.json の全プログラムで新しい関数も一致', () => {
  const dates = ['2024-02-29', '2025-12-31', '2026-01-10', '2026-01-31', '2026-02-28', '2026-12-31', '2026-01'];
  plans.programs.forEach((p) => {
    dates.forEach((d) => {
      both('buildProgramReminders', p, d);
      both('estimateWindows', p, d);
      both('buildConfirmedReminders', p, { startDate: d, applyDate: d.length === 10 ? logic.addDays(d, 3) : undefined });
      assert.strictEqual(Calc.isManualOnly(p), logic.isManualOnly(p), p.code);
      assert.strictEqual(Calc.programInputBase(p), logic.programInputBase(p), p.code);
    });
  });
  assert.strictEqual(Calc.formatJpYmd('2028-01-05'), logic.formatJpYmd('2028-01-05'));
});

test('UQ 通常版の label は au のプログラムと区別できる（通知・一覧・.ics 用）', () => {
  const ctx = require('node:vm').createContext({});
  require('node:vm').runInContext(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'gas', 'logic.js'), 'utf8'), ctx);
  const plans = JSON.parse(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'data', 'plans.json'), 'utf8'));
  const uq = plans.programs.find((x) => x.code === 'uq_smatoku');
  const au = plans.programs.find((x) => x.code === 'au_smatoku');
  assert.strictEqual(uq.name, au.name, '公式名は同じ');
  const uqLabels = JSON.parse(JSON.stringify(ctx.buildProgramReminders(uq, '2026-01-15'))).map((r) => r.label);
  uqLabels.forEach((l) => assert.ok(l.startsWith('UQ mobile・スマホトクするプログラム：'), l));
  const auLabels = JSON.parse(JSON.stringify(ctx.buildProgramReminders(au, '2026-01-15'))).map((r) => r.label);
  auLabels.forEach((l) => assert.ok(!uqLabels.includes(l), l));
});
