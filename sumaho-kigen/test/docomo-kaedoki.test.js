'use strict';
// ドコモ通常版「いつでもカエドキプログラム」の返却目安が1か月早く出ていた問題の回帰テスト（2026-12-10 公開前レビュー）。
// - 基準は購入日ではなく、契約画面で確認した加入年月。加入翌月を1か月目とする。
// - 23か月目は残価の扱いが変わる目安で、返却手続きの最終期限ではない。
// - 郵送の到着期限は申込月の翌月末で、別の項目にする。
// - 加入年月がない（購入日だけ）の場合は推定で計算しない。
// 入力はすべて架空の値。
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
const kaedoki = plans.programs.find((p) => p.code === 'docomo_kaedoki');
const plain = (v) => JSON.parse(JSON.stringify(v));

function build(base) {
  const a = plain(logic.buildProgramReminders(kaedoki, base));
  const b = plain(Calc.buildProgramReminders(kaedoki, base));
  assert.deepStrictEqual(b, a, '画面側（calc.js）と裏側（logic.js）の結果が一致すること @' + base);
  return a;
}
const byType = (rs, type) => rs.filter((r) => r.type === type);

test('ドコモ通常版は加入年月を基準にする（input_base: join_ym）', () => {
  assert.strictEqual(logic.programInputBase(kaedoki), 'join_ym');
  assert.strictEqual(kaedoki.versions.length, 2, '通常版の2世代');
  kaedoki.versions.forEach((v) => {
    assert.strictEqual(v.anchor, 'next_month_as_1', v.version + '：加入翌月を1か月目');
    assert.strictEqual(v.shipping.separate_item, true, v.version + '：郵送の到着期限は別項目');
  });
});

test('例1：2025年1月加入 → 23か月目は2026年12月（修正前は11月）', () => {
  const rs = build('2025-01');
  const m = byType(rs, 'return_milestone');
  assert.strictEqual(m.length, 1);
  assert.strictEqual(m[0].due_date, '2026-12-31');
  assert.notStrictEqual(m[0].due_date.slice(0, 7), '2026-11', '修正前の値ではないこと');
  assert.ok(m[0].label.includes('23か月目（2026年12月）'), m[0].label);
  assert.ok(m[0].label.includes('残価の扱いが変わる目安'), m[0].label);
  assert.ok(m[0].label.includes('返却手続きの最終期限ではありません'), m[0].label);
  assert.ok(!m[0].label.includes('翌月末必着'), '目安の項目に郵送の条件を混ぜない');
  assert.strictEqual(byType(rs, 'return').length, 0, '「返却の期限」として扱わない');
  assert.strictEqual(logic.findVersion(kaedoki, '2025-01').version, '2022-07', '旧世代が選ばれる');
});

test('例2：2026年12月に申し込んだ場合の郵送到着期限は2027年1月31日（別項目）', () => {
  assert.strictEqual(logic.shippingArrivalDate('2026-12', 'next_month_end'), '2027-01-31');
  assert.strictEqual(Calc.shippingArrivalDate('2026-12', 'next_month_end'), '2027-01-31');
  const s = byType(build('2025-01'), 'return_shipping');
  assert.strictEqual(s.length, 1);
  assert.strictEqual(s[0].due_date, '2027-01-31');
  assert.ok(s[0].label.includes('郵送返却の到着期限'), s[0].label);
  assert.ok(s[0].label.includes('2026年12月に返却を申し込んだ場合'), s[0].label);
});

test('新世代（2026-03版）も同じ数え方：2026年4月加入 → 23か月目は2028年3月、到着期限は2028年4月30日', () => {
  const rs = build('2026-04');
  assert.strictEqual(logic.findVersion(kaedoki, '2026-04').version, '2026-03');
  assert.strictEqual(byType(rs, 'return_milestone')[0].due_date, '2028-03-31');
  assert.strictEqual(byType(rs, 'return_shipping')[0].due_date, '2028-04-30');
});

test('2026年3月加入は2世代とも候補になるが、23か月目と到着期限は同じ', () => {
  const cands = logic.findVersionCandidates(kaedoki, '2026-03').map((v) => v.version);
  assert.deepStrictEqual(plain(cands), ['2026-03', '2022-07']);
  const rs = build('2026-03');
  assert.strictEqual(byType(rs, 'return_milestone')[0].due_date, '2028-02-29');
  assert.strictEqual(byType(rs, 'return_shipping')[0].due_date, '2028-03-31');
});

test('2026年3月加入：選んだ版で計算する（推定で新しい版に決めない）', () => {
  assert.strictEqual(logic.pickVersion(kaedoki, '2026-03', '2022-07').version, '2022-07');
  assert.strictEqual(logic.pickVersion(kaedoki, '2026-03', '2026-03').version, '2026-03');
  assert.strictEqual(logic.pickVersion(kaedoki, '2026-03', '2099-01'), null, '候補にない版は選べない');
  assert.strictEqual(logic.pickVersion(kaedoki, '2025-01', '2026-03'), null, 'その月に当てはまらない版は選べない');
  const a = plain(logic.buildProgramReminders(kaedoki, '2026-03', '2022-07'));
  const b = plain(Calc.buildProgramReminders(kaedoki, '2026-03', '2022-07'));
  assert.deepStrictEqual(b, a);
  assert.strictEqual(byType(a, 'return_milestone')[0].due_date, '2028-02-29');
  assert.deepStrictEqual(plain(logic.buildProgramReminders(kaedoki, '2026-03', '2099-01')), []);
});

test('加入年月が確認できない（購入日しかない・形式違い・空）なら推定で計算しない', () => {
  ['2025-01-15', '', '2025-1', '2025-13', null, undefined].forEach((b) => {
    assert.deepStrictEqual(build(b), [], '入力: ' + b);
  });
});

test('通知文：23か月目の当日は「期限」と書かず、月の最終日と伝える', () => {
  const m = byType(build('2025-01'), 'return_milestone')[0];
  const r = Object.assign({ status: 'active', sent_log: [] }, m);
  const due = logic.selectDueToday([r], '2026-12-31', false);
  assert.strictEqual(due.length, 1);
  const text = logic.formatDigest(due, '2026-12-31');
  assert.ok(text.includes('今日がこの月の最終日です'), text);
  assert.ok(!text.includes('今日が期限です'), text);
  const before = logic.formatDigest(logic.selectDueToday([r], '2026-12-01', false), '2026-12-01');
  assert.ok(before.includes('この月の終わりまであと30日'), before);
});

test('郵送の到着期限は7日前と当日に通知する', () => {
  const s = byType(build('2025-01'), 'return_shipping')[0];
  const r = Object.assign({ status: 'active', sent_log: [] }, s);
  assert.strictEqual(logic.selectDueToday([r], '2027-01-24', false)[0].offset, 7);
  assert.strictEqual(logic.selectDueToday([r], '2027-01-31', false)[0].offset, 0);
  assert.strictEqual(logic.selectDueToday([r], '2027-01-20', false).length, 0);
});

// 2026-12-13：au・ソフトバンク・楽天の条件を公式ページで直したので、比べる値を直したあとの値に入れ替えた
// （ソフトバンクは購入月＝1か月目で1か月早くなり、楽天は47か月目の項目が増え、au の郵送の書き方が変わった）。
// 同日の公開前レビューで、au 無印の25カ月目を「回収の期限」の文に、ソフトバンク（旧）の開始に start_text を足した。
// どの値が変わったかは test/official-2026-12-13.test.js で個別に確かめる。
// 2026-12-25：もう一度公式で確認し、au 無印の25カ月目を目安（return_milestone）に、ソフトバンクの13か月目の label に
// 1年くりあげオプションを足した。日付はどれも変わっていない（test/official-2026-12-25.test.js）。比べる値は 12-25 版にした。
test('他社・他プログラムの計算結果は、公式確認（2026-12-25）後の値と同じ', () => {
  const before = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'other-carriers-official-2026-12-25.json'), 'utf8'));
  const keys = Object.keys(before);
  assert.ok(keys.length > 0);
  keys.forEach((k) => {
    const [code, date] = k.split('|');
    const p = plans.programs.find((x) => x.code === code);
    assert.ok(p, code);
    assert.deepStrictEqual(plain(logic.buildProgramReminders(p, date)), before[k], k);
  });
});
