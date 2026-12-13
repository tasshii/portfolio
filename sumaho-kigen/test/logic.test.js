'use strict';
// gas/logic.js を vm で読み込んでテストする（外部パッケージなし）。
// 実行: node --test sumaho-kigen/test/

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = fs.readFileSync(path.join(__dirname, '..', 'gas', 'logic.js'), 'utf8');
const ctx = vm.createContext({});
vm.runInContext(src, ctx, { filename: 'logic.js' });

// vm の中で作られた配列・オブジェクトは別 realm なので、比較前に普通の値に直す
const plain = (v) => JSON.parse(JSON.stringify(v));
const L = new Proxy({}, { get: (_, k) => (...args) => plain(ctx[k](...args)) });

// ---- テスト用のプログラム定義（data/plans.json には依存しない） ----
const KAEDOKI = {
  code: 'test_kaedoki', carrier: 'docomo', carrier_name: 'ドコモ', name: 'テスト返却プログラム',
  versions: [
    {
      version: '2025-01', effective_from: '2025-01-01', effective_to: '2026-03-04',
      anchor: 'purchase_month_as_1',
      windows: [{ label: 'お得に返却できる期限', from_month: null, to_month: 23 }],
      shipping: { arrival: 'next_month_end' }, fee_max_yen: 0,
      checked_at: '2026-12-01', verified: true
    },
    {
      version: '2026-03', effective_from: '2026-03-05', effective_to: null,
      anchor: 'purchase_month_as_1',
      windows: [{ label: 'お得に返却できる期限', from_month: null, to_month: 22 }],
      shipping: { arrival: 'next_month_end' }, fee_max_yen: 22000,
      checked_at: '2026-12-01', verified: false
    }
  ]
};
const FROM13 = {
  code: 'test_from13', carrier: 'au', carrier_name: 'au', name: 'テスト13カ月プログラム',
  versions: [
    {
      version: '2026-02', effective_from: '2026-02-26', effective_to: null,
      anchor: 'next_month_as_1',
      windows: [{ label: '返却できる時期', from_month: 13, to_month: null }],
      shipping: { arrival: 'unknown' }, checked_at: '2026-06-01', verified: false
    }
  ]
};
const MULTI = {
  code: 'test_multi', carrier: 'softbank', carrier_name: 'ソフトバンク', name: 'テスト複数窓',
  versions: [
    {
      version: '2025-10', effective_from: '2025-10-16', effective_to: null,
      anchor: 'first_billing_month_as_1',
      windows: [
        { label: '13カ月目', from_month: 13, to_month: null },
        { label: '25カ月目', from_month: 25, to_month: null },
        { label: '期限', from_month: null, to_month: 24 }
      ],
      checked_at: '2026-12-01', verified: true
    }
  ]
};

// ---------- ヘルパー ----------

test('lastDayOfMonth: 月末・うるう年', () => {
  assert.strictEqual(ctx.lastDayOfMonth('2026-01'), '2026-01-31');
  assert.strictEqual(ctx.lastDayOfMonth('2026-04'), '2026-04-30');
  assert.strictEqual(ctx.lastDayOfMonth('2026-02'), '2026-02-28');
  assert.strictEqual(ctx.lastDayOfMonth('2028-02'), '2028-02-29');
  assert.strictEqual(ctx.lastDayOfMonth('2100-02'), '2100-02-28'); // 100で割れる年はうるう年でない
  assert.strictEqual(ctx.lastDayOfMonth('2000-02'), '2000-02-29'); // 400で割れる年はうるう年
  assert.strictEqual(ctx.lastDayOfMonth('2026-12'), '2026-12-31');
});

test('daysBetween / addDays: 年またぎ・うるう日', () => {
  assert.strictEqual(ctx.daysBetween('2026-12-31', '2027-01-01'), 1);
  assert.strictEqual(ctx.daysBetween('2027-01-01', '2026-12-31'), -1);
  assert.strictEqual(ctx.daysBetween('2028-02-28', '2028-03-01'), 2);
  assert.strictEqual(ctx.daysBetween('2027-02-28', '2027-03-01'), 1);
  assert.strictEqual(ctx.daysBetween('2026-01-01', '2027-01-01'), 365);
  assert.strictEqual(ctx.daysBetween('2028-01-01', '2029-01-01'), 366);
  assert.strictEqual(ctx.addDays('2026-12-25', 7), '2027-01-01');
  assert.strictEqual(ctx.addDays('2028-03-01', -1), '2028-02-29');
  assert.strictEqual(ctx.addDays('2026-03-10', 0), '2026-03-10');
});

test('addMonthsYm: 年またぎ（正負）', () => {
  assert.strictEqual(ctx.addMonthsYm('2026-12', 1), '2027-01');
  assert.strictEqual(ctx.addMonthsYm('2026-01', -1), '2025-12');
  assert.strictEqual(ctx.addMonthsYm('2026-11', 25), '2028-12');
  assert.strictEqual(ctx.addMonthsYm('2026-03', 0), '2026-03');
});

test('isValidDateStr / isValidYm', () => {
  assert.strictEqual(ctx.isValidDateStr('2028-02-29'), true);
  assert.strictEqual(ctx.isValidDateStr('2027-02-29'), false);
  assert.strictEqual(ctx.isValidDateStr('2026-13-01'), false);
  assert.strictEqual(ctx.isValidDateStr('2026-4-01'), false);
  assert.strictEqual(ctx.isValidDateStr(null), false);
  assert.strictEqual(ctx.isValidYm('2026-12'), true);
  assert.strictEqual(ctx.isValidYm('2026-00'), false);
});

test('formatJpDate: 曜日', () => {
  assert.strictEqual(ctx.formatJpDate('2026-12-09'), '2026/12/9(水)');
  assert.strictEqual(ctx.formatJpDate('2028-02-29'), '2028/2/29(火)');
});

// ---------- monthIndexToYm ----------

test('monthIndexToYm: purchase_month_as_1（購入月が1カ月目）', () => {
  assert.strictEqual(ctx.monthIndexToYm('2026-03', 1, 'purchase_month_as_1'), '2026-03');
  assert.strictEqual(ctx.monthIndexToYm('2026-03', 23, 'purchase_month_as_1'), '2028-01');
  assert.strictEqual(ctx.monthIndexToYm('2026-12', 2, 'purchase_month_as_1'), '2027-01');
});

test('monthIndexToYm: next_month_as_1（翌月が1カ月目）・first_billing は同じ扱い', () => {
  assert.strictEqual(ctx.monthIndexToYm('2026-03', 1, 'next_month_as_1'), '2026-04');
  assert.strictEqual(ctx.monthIndexToYm('2026-12', 1, 'next_month_as_1'), '2027-01');
  assert.strictEqual(ctx.monthIndexToYm('2026-12', 13, 'next_month_as_1'), '2028-01');
  assert.strictEqual(ctx.monthIndexToYm('2026-12', 13, 'first_billing_month_as_1'), '2028-01');
});

test('monthIndexToYm: 未知の anchor は例外', () => {
  assert.throws(() => ctx.monthIndexToYm('2026-03', 1, 'bogus'));
});

// ---------- findVersion ----------

test('findVersion: 境界日（effective_to と effective_from は両端を含む）', () => {
  assert.strictEqual(ctx.findVersion(KAEDOKI, '2026-03-04').version, '2025-01');
  assert.strictEqual(ctx.findVersion(KAEDOKI, '2026-03-05').version, '2026-03');
  assert.strictEqual(ctx.findVersion(KAEDOKI, '2025-01-01').version, '2025-01');
  assert.strictEqual(ctx.findVersion(KAEDOKI, '2030-01-01').version, '2026-03'); // effective_to: null は上限なし
});

test('findVersion: 当てはまらなければ null', () => {
  assert.strictEqual(ctx.findVersion(KAEDOKI, '2024-12-31'), null);
  assert.strictEqual(ctx.findVersion(FROM13, '2026-02-25'), null);
  assert.strictEqual(ctx.findVersion(KAEDOKI, 'not-a-date'), null);
  assert.strictEqual(ctx.findVersion(null, '2026-03-05'), null);
});

test('findVersion: 範囲が重なるときは effective_from が新しい方', () => {
  const p = {
    name: 'x', versions: [
      { version: 'old', effective_from: '2025-01-01', effective_to: null },
      { version: 'new', effective_from: '2026-01-01', effective_to: null }
    ]
  };
  assert.strictEqual(ctx.findVersion(p, '2026-06-01').version, 'new');
  assert.strictEqual(ctx.findVersion(p, '2025-06-01').version, 'old');
});

// ---------- buildProgramReminders ----------

test('buildProgramReminders: to_month（purchase_month_as_1）→ その月の末日、版で月数が変わる', () => {
  // 旧版: 2026-03-04 購入、23カ月目 = 2028-01
  assert.deepStrictEqual(L.buildProgramReminders(KAEDOKI, '2026-03-04'), [{
    type: 'return', label: 'テスト返却プログラム：お得に返却できる期限（郵送は申込の翌月末必着）', due_date: '2028-01-31', notify_offsets: [30, 7, 0]
  }]);
  // 新版: 2026-03-05 購入、22カ月目 = 2027-12
  assert.deepStrictEqual(L.buildProgramReminders(KAEDOKI, '2026-03-05')[0].due_date, '2027-12-31');
});

test('buildProgramReminders: 期限がうるう年の2月末', () => {
  // 2026-05 購入、22カ月目 = 2028-02 → 2028-02-29
  assert.strictEqual(L.buildProgramReminders(KAEDOKI, '2026-05-31')[0].due_date, '2028-02-29');
  // 2025-04 購入（旧版）、23カ月目 = 2027-02 → 2027-02-28
  assert.strictEqual(L.buildProgramReminders(KAEDOKI, '2025-04-30')[0].due_date, '2027-02-28');
});

test('buildProgramReminders: from_month（next_month_as_1）→ その月の1日、年またぎ', () => {
  assert.deepStrictEqual(L.buildProgramReminders(FROM13, '2026-12-31'), [{
    type: 'return_start', label: 'テスト13カ月プログラム：返却できる時期',
    due_date: '2028-01-01', notify_offsets: [0]
  }]);
});

test('buildProgramReminders: 複数ウィンドウ（first_billing_month_as_1）', () => {
  const r = L.buildProgramReminders(MULTI, '2026-11-15');
  assert.deepStrictEqual(r.map((x) => [x.type, x.due_date]), [
    ['return_start', '2027-12-01'],
    ['return_start', '2028-12-01'],
    ['return', '2028-11-30']
  ]);
});

test('buildProgramReminders: 版がなければ空配列', () => {
  assert.deepStrictEqual(L.buildProgramReminders(KAEDOKI, '2020-01-01'), []);
});

test('buildProgramReminders: 郵送の条件は return のときだけ、arrival で文言が変わる（必着・回収査定・返送・翌月25日）', () => {
  const mk = (arrival, windows) => ({
    code: 'x', carrier: 'c', name: 'P',
    versions: [{ version: 'v', effective_from: '2020-01-01', effective_to: null, anchor: 'purchase_month_as_1',
      windows, shipping: { arrival } }]
  });
  const both = [{ label: '開始', from_month: 13, to_month: null }, { label: '期限', from_month: null, to_month: 23 }];
  assert.deepStrictEqual(L.buildProgramReminders(mk('next_month_15', both), '2026-01-10').map((r) => r.label),
    ['P：開始', 'P：期限（郵送は申込の翌月15日までに返送）']);
  // 翌月15日は「返送」の期限で、必着とは言い切らない（楽天の公式は「ご返送ください」とだけ書いている）
  assert.ok(!L.buildProgramReminders(mk('next_month_15', both), '2026-01-10')[1].label.includes('必着'));
  assert.deepStrictEqual(L.buildProgramReminders(mk('next_month_25', both), '2026-01-10').map((r) => r.label),
    ['P：開始', 'P：期限（郵送は申込の翌月25日まで。届くまでの日数を見込んで早めに。店頭は申込の翌月末まで）']);
  // 翌月25日は、発送の期限とも到着の期限とも言い切らない（公式に書いていない）
  const l25 = L.buildProgramReminders(mk('next_month_25', both), '2026-01-10')[1].label;
  assert.ok(!/必着|到着|発送。|までに発送/.test(l25), l25);
  // 回収・査定の完了が条件（ソフトバンク）：届くだけでは足りないので「必着」と書かない
  const lA = L.buildProgramReminders(mk('next_month_end_assessed', both), '2026-01-10')[1].label;
  assert.strictEqual(lA, 'P：期限（申込の翌月末までに回収・査定完了が必要）');
  assert.ok(!lA.includes('必着'), lA);
  assert.deepStrictEqual(L.buildProgramReminders(mk('next_month_end', both), '2026-01-10').map((r) => r.label),
    ['P：開始', 'P：期限（郵送は申込の翌月末必着）']);
  assert.deepStrictEqual(L.buildProgramReminders(mk('unknown', both), '2026-01-10').map((r) => r.label),
    ['P：開始', 'P：期限']);
  const noShipping = mk('x', both);
  delete noShipping.versions[0].shipping;
  assert.strictEqual(L.buildProgramReminders(noShipping, '2026-01-10')[1].label, 'P：期限');
});

test('buildProgramReminders: from_month と to_month の両方があれば to_month を優先して return', () => {
  const p = { code: 'x', carrier: 'c', name: 'P', versions: [{ version: 'v', effective_from: '2020-01-01', effective_to: null,
    anchor: 'next_month_as_1', windows: [{ label: '窓', from_month: 13, to_month: 24 }], shipping: { arrival: 'unknown' } }] };
  assert.deepStrictEqual(L.buildProgramReminders(p, '2026-12-31'), [{
    type: 'return', label: 'P：窓', due_date: '2028-12-31', notify_offsets: [30, 7, 0]
  }]);
});

// ---------- そのほかの reminder ----------

test('buildOptionReminder / buildDiscountReminder / buildCustomReminder', () => {
  assert.deepStrictEqual(L.buildOptionReminder({ name: '動画見放題', freeUntil: '2026-12-31' }), {
    type: 'option_cancel', label: '「動画見放題」の無料期間の終了日', due_date: '2026-12-31', notify_offsets: [3, 0]
  });
  assert.deepStrictEqual(L.buildDiscountReminder({ name: '家族割', endYm: '2027-03' }), {
    type: 'discount_end', label: '「家族割」の割引の終了月', due_date: '2027-03-01', notify_offsets: [30, 0]
  });
  assert.deepStrictEqual(L.buildCustomReminder({ label: '体験の解約', dueDate: '2027-01-15' }), {
    type: 'custom', label: '体験の解約', due_date: '2027-01-15', notify_offsets: [3, 0]
  });
});

// ---------- selectDueToday ----------

const rem = (id, due, offsets, extra) => Object.assign(
  { reminder_id: id, type: 'return', label: 'L' + id, due_date: due, notify_offsets: offsets, sent_log: [], status: 'active' },
  extra || {}
);

test('selectDueToday: offset に一致する日だけ選ぶ', () => {
  const list = [rem('a', '2027-01-08', [30, 7, 0])];
  assert.deepStrictEqual(L.selectDueToday(list, '2026-12-09', false).map((x) => x.offset), [30]);
  assert.deepStrictEqual(L.selectDueToday(list, '2027-01-01', false).map((x) => x.offset), [7]);
  assert.deepStrictEqual(L.selectDueToday(list, '2027-01-08', false).map((x) => x.offset), [0]);
  assert.deepStrictEqual(L.selectDueToday(list, '2026-12-08', false), []); // まだ30日前になっていない
  assert.deepStrictEqual(L.selectDueToday([rem('a', '2027-01-08', [30, 7, 0], { sent_log: [30] })], '2026-12-10', false), []);
  assert.deepStrictEqual(L.selectDueToday(list, '2027-01-09', false), []); // 期限を過ぎたら出さない
  const it = L.selectDueToday(list, '2027-01-01', false)[0];
  assert.deepStrictEqual([it.offset, it.daysLeft, it.markOffsets], [7, 7, [7, 30]]);
});

test('selectDueToday: 送り漏れの追いつき（一番小さい offset を1回だけ、大きい分も記録）', () => {
  // 30日前を送り漏れ、今日は残り20日 → 30 の分を送る
  let r = L.selectDueToday([rem('a', '2027-01-08', [30, 7, 0])], '2026-12-19', false);
  assert.deepStrictEqual(r.map((x) => [x.offset, x.daysLeft, x.markOffsets]), [[30, 20, [30]]]);
  // 30日前も7日前も送り漏れ、今日は残り5日 → 7 の分を1回だけ、30 も送信済みにする
  r = L.selectDueToday([rem('a', '2027-01-08', [30, 7, 0])], '2027-01-03', false);
  assert.deepStrictEqual(r.map((x) => [x.offset, x.daysLeft, x.markOffsets]), [[7, 5, [7, 30]]]);
  // 30 は送信済み、7 を送り漏れ → 7 だけ
  r = L.selectDueToday([rem('a', '2027-01-08', [30, 7, 0], { sent_log: [30] })], '2027-01-03', false);
  assert.deepStrictEqual(r.map((x) => [x.offset, x.markOffsets]), [[7, [7]]]);
  // 30 と 7 は送信済みで、0 の日の前 → 何も送らない
  assert.deepStrictEqual(L.selectDueToday([rem('a', '2027-01-08', [30, 7, 0], { sent_log: [30, 7] })], '2027-01-03', false), []);
  // 期限当日に、まとめて全部送り漏れ → 0 の分を送り、全部を記録
  r = L.selectDueToday([rem('a', '2027-01-08', [30, 7, 0])], '2027-01-08', false);
  assert.deepStrictEqual(r.map((x) => [x.offset, x.markOffsets]), [[0, [0, 7, 30]]]);
  // due_date を過ぎたものは追いつきの対象にしない
  assert.deepStrictEqual(L.selectDueToday([rem('a', '2027-01-08', [30, 7, 0])], '2027-01-10', false), []);
  // 追いつきで送った通知文は、実際の残り日数を出す
  const s = ctx.formatDigest(ctx.selectDueToday([rem('a', '2027-01-08', [30, 7, 0])], '2027-01-03', false), '2027-01-03');
  assert.match(s, /あと5日/);
});

test('selectDueToday: degraded でも追いつきは最小の offset だけ', () => {
  assert.deepStrictEqual(L.selectDueToday([rem('a', '2027-01-08', [30, 7, 0])], '2027-01-03', true), []);
  const r = L.selectDueToday([rem('c', '2026-12-16', [30, 7])], '2026-12-12', true);
  assert.deepStrictEqual(r.map((x) => [x.offset, x.daysLeft, x.markOffsets]), [[7, 4, [7]]]);
});

test('selectPurgeTargets: 1年使われていなくても、期限が今日以降の active な reminder があれば残す', () => {
  const users = [
    { line_user_id: 'U1', created_at: '2025-01-10T09:00:00+09:00', last_active_at: '2025-01-10T09:00:00+09:00' }, // 期限待ち
    { line_user_id: 'U2', created_at: '2025-01-10T09:00:00+09:00', last_active_at: '2025-01-10T09:00:00+09:00' }, // 期限切れのみ
    { line_user_id: 'U3', created_at: '2025-01-10T09:00:00+09:00', last_active_at: '2025-06-01T09:00:00+09:00' }, // 最近使った
    { line_user_id: 'U4', created_at: '2025-01-11T09:00:00+09:00', last_active_at: '' },                         // ちょうど365日
    { line_user_id: 'U5', created_at: '2025-01-10T09:00:00+09:00', last_active_at: '2025-01-10T09:00:00+09:00' }  // 期限は今日以降だが done
  ];
  const reminders = [
    { line_user_id: 'U1', due_date: '2026-11-30', status: 'active' },
    { line_user_id: 'U2', due_date: '2026-01-10', status: 'active' },
    { line_user_id: 'U5', due_date: '2026-03-01', status: 'done' }
  ];
  assert.deepStrictEqual(L.selectPurgeTargets(users, reminders, '2026-01-11', 365), ['U2', 'U4', 'U5']);
  // 期限当日はまだ残す
  assert.deepStrictEqual(L.selectPurgeTargets(users.slice(1, 2), reminders, '2026-01-10', 365), []);
  assert.deepStrictEqual(L.selectPurgeTargets([], [], '2026-01-11', 365), []);
});

test('selectDueToday: 年またぎ・うるう年の offset 計算', () => {
  assert.strictEqual(L.selectDueToday([rem('a', '2027-01-03', [3, 0])], '2026-12-31', false).length, 1);
  assert.strictEqual(L.selectDueToday([rem('b', '2028-03-01', [7])], '2028-02-23', false).length, 1);
  assert.strictEqual(L.selectDueToday([rem('b', '2028-03-01', [7])], '2028-02-22', false).length, 0);
});

test('selectDueToday: sent_log 済みの offset は除く（配列でも JSON 文字列でも）', () => {
  assert.deepStrictEqual(L.selectDueToday([rem('a', '2027-01-08', [30, 7, 0], { sent_log: [30] })], '2026-12-09', false), []);
  assert.deepStrictEqual(L.selectDueToday([rem('a', '2027-01-08', '[30,7,0]', { sent_log: '[30]' })], '2026-12-09', false), []);
  assert.strictEqual(L.selectDueToday([rem('a', '2027-01-08', '[30,7,0]', { sent_log: '[30]' })], '2027-01-01', false)[0].offset, 7);
});

test('selectDueToday: status が active 以外は除く', () => {
  assert.deepStrictEqual(L.selectDueToday([rem('a', '2026-12-09', [0], { status: 'done' })], '2026-12-09', false), []);
  assert.deepStrictEqual(L.selectDueToday([rem('a', '2026-12-09', [0], { status: '' })], '2026-12-09', false), []);
});

test('selectDueToday: degraded のときは最小の offset だけ', () => {
  const list = [rem('a', '2027-01-08', [30, 7, 0]), rem('b', '2026-12-12', [3, 0])];
  assert.deepStrictEqual(L.selectDueToday(list, '2026-12-09', true), []);      // 30日前・3日前は送らない
  assert.deepStrictEqual(L.selectDueToday(list, '2026-12-09', false).map((x) => x.reminder.reminder_id), ['b', 'a']);
  const onDay = L.selectDueToday(list, '2027-01-08', true);
  assert.deepStrictEqual(onDay.map((x) => [x.reminder.reminder_id, x.offset]), [['a', 0]]);
  // 最小の offset が 0 でなくても、その offset が対象になる
  assert.strictEqual(L.selectDueToday([rem('c', '2026-12-16', [30, 7])], '2026-12-09', true)[0].offset, 7);
});

test('selectDueToday: 複数を期限の近い順に返す。不正なデータは無視', () => {
  const list = [
    rem('far', '2027-01-08', [30]),
    rem('today', '2026-12-09', [0]),
    rem('bad', 'xxxx', [0]),
    rem('none', '2026-12-09', [])
  ];
  assert.deepStrictEqual(L.selectDueToday(list, '2026-12-09', false).map((x) => x.reminder.reminder_id), ['today', 'far']);
  assert.deepStrictEqual(L.selectDueToday(null, '2026-12-09', false), []);
});

// ---------- formatDigest / formatList / splitForLine ----------

test('formatDigest: 1通にまとめ、最後に案内と免責を添える', () => {
  const items = [
    { reminder: rem('a', '2026-12-09', [0], { label: 'テスト返却プログラムの期限' }), offset: 0 },
    { reminder: rem('b', '2027-01-08', [30], { label: '「動画見放題」の無料期間の終了日', type: 'option_cancel' }), offset: 30 }
  ];
  const s = ctx.formatDigest(items, '2026-12-09');
  assert.strictEqual(typeof s, 'string');
  assert.match(s, /2026\/12\/9\(水\)/);
  assert.match(s, /テスト返却プログラムの期限/);
  assert.match(s, /今日が期限です/);
  assert.match(s, /■「動画見放題」の無料期間の終了日/);
  assert.match(s, /あと30日/);
  assert.ok(s.indexOf('テスト返却') < s.indexOf('動画見放題'));
  const lines = s.trim().split('\n');
  assert.match(lines[lines.length - 2], /一覧.*『一覧』と送信/);
  assert.match(lines[lines.length - 1], /公式.*確認/);
});

test('formatDigest: return_start の当日は「今日から」', () => {
  const s = ctx.formatDigest([{ reminder: rem('a', '2027-12-01', [0], { type: 'return_start', label: 'X：返却できる時期' }), offset: 0 }], '2027-12-01');
  assert.match(s, /今日からお得に返却できます/);
});

test('formatDigest: return_start に start_text があれば、全員向けの「今日からお得に返却できます」ではなくその文', () => {
  const st = '今日から使える場合があります（タイプによって13か月目または25か月目から）';
  const s = ctx.formatDigest([{ reminder: rem('a', '2027-12-01', [0], { type: 'return_start', label: 'X：13か月目（2027年12月）＝使える月（バリューの場合）', start_text: st }), offset: 0 }], '2027-12-01');
  assert.ok(!s.includes('今日からお得に返却できます'), s);
  assert.ok(s.includes(st), s);
  // 保存した行で start_text が空（''）なら共通の文に戻る
  const s2 = ctx.formatDigest([{ reminder: rem('a', '2027-12-01', [0], { type: 'return_start', label: 'X：返却できる時期', start_text: '' }), offset: 0 }], '2027-12-01');
  assert.match(s2, /今日からお得に返却できます/);
});

test('buildProgramReminders: 窓の start_text は return_start にだけ写る（logic・calc 同じ）', () => {
  const p = { code: 'x', carrier: 'c', name: 'P', versions: [{ version: 'v', effective_from: '2020-01-01', effective_to: null,
    anchor: 'purchase_month_as_1', windows: [{ label: '開始', from_month: 13, to_month: null, start_text: 'S' }, { label: '開始2', from_month: 25, to_month: null }],
    shipping: { arrival: 'unknown' } }] };
  const rs = L.buildProgramReminders(p, '2026-01-10');
  assert.strictEqual(rs[0].start_text, 'S');
  assert.ok(!('start_text' in rs[1]), 'start_text のない窓には項目を足さない');
});

test('formatList: 今日以降の active を近い順。なければその旨', () => {
  const s = ctx.formatList([
    rem('b', '2027-02-01', [0], { label: 'B' }),
    rem('a', '2026-12-20', [0], { label: 'A' }),
    rem('old', '2026-12-01', [0], { label: 'OLD' }),
    rem('x', '2026-12-30', [0], { label: 'X', status: 'done' })
  ], '2026-12-09');
  assert.ok(s.indexOf('A') < s.indexOf('B'));
  assert.ok(!s.includes('OLD'));
  assert.ok(!s.includes('X（'));
  assert.match(s, /あと11日/);
  assert.strictEqual(ctx.formatList([], '2026-12-09'), '登録されている期限はありません。');
});

test('formatList: 開始の日は「あとN日」と書かず「N日後から」「今日から」。目安は「目安」', () => {
  const s = ctx.formatList([
    rem('s', '2026-12-20', [0], { type: 'return_start', label: 'S開始' }),
    rem('t', '2026-12-09', [0], { type: 'return_start', label: 'T開始' }),
    rem('m', '2027-01-31', [30, 7, 0], { type: 'return_milestone', label: 'M目安' }),
    rem('r', '2027-01-08', [30, 7, 0], { type: 'return', label: 'R期限' })
  ], '2026-12-09');
  assert.ok(s.includes('S開始（11日後から）'), s);
  assert.ok(s.includes('T開始（今日から）'), s);
  assert.ok(s.includes('M目安（目安）'), s);
  assert.ok(s.includes('R期限（あと30日）'), s);
  assert.ok(!/開始（あと|開始（今日が期限/.test(s), s);
});

test('splitForLine: 5000字・5吹き出しの上限', () => {
  assert.deepStrictEqual(L.splitForLine('abc', 5000, 5), ['abc']);
  const long = Array.from({ length: 2000 }, (_, i) => 'line' + i).join('\n'); // 約1.7万字
  const parts = L.splitForLine(long, 5000, 5);
  assert.ok(parts.length <= 5);
  parts.forEach((p) => assert.ok(p.length <= 5000));
  assert.strictEqual(parts.join('\n'), long);
  const huge = 'x'.repeat(30000);
  const hp = L.splitForLine(huge, 5000, 5);
  assert.strictEqual(hp.length, 5);
  hp.forEach((p) => assert.ok(p.length <= 5000));
  assert.ok(hp[4].endsWith('…'));
});

test('findStaleVersions: checked_at が90日以上前の版', () => {
  const stale = L.findStaleVersions({ programs: [KAEDOKI, FROM13] }, '2026-12-01', 90);
  assert.deepStrictEqual(stale.map((s) => s.code + '/' + s.version), ['test_from13/2026-02']);
  // ちょうど90日は対象
  assert.strictEqual(L.findStaleVersions({ programs: [FROM13] }, '2026-08-30', 90).length, 1);
  assert.strictEqual(L.findStaleVersions({ programs: [FROM13] }, '2026-08-29', 90).length, 0);
});

test('logic.js は module.exports でも読める', () => {
  const m = require('../gas/logic.js');
  assert.strictEqual(typeof m.selectDueToday, 'function');
  assert.strictEqual(m.lastDayOfMonth('2028-02'), '2028-02-29');
});
