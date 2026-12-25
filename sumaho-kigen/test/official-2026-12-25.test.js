'use strict';
// 2026-12-25 に各社の公式ページ・提供条件書・約款でもう一度確認して plans.json を直した点の回帰テスト。入力はすべて架空の値。
// - 期限・開始の日付は、12-13 版とどれも同じ（fixtures の 12-13 版と 12-25 版を比べる）
// - au 無印：25カ月目より後の返却でも残りが不要（公式ページ・約款第2条）→ 期限ではなく目安。郵送は翌月25日まで
// - au・UQ：郵送は翌月末までに検品まで終わらないと特典が無効（au の郵送返却ページ）→ user_note で案内
// - UQ 通常版：提供開始は2024年6月3日。UQ＋：購入月が1カ月目、郵送は翌月25日まで（FAQ 2026年12月18日更新）
// - ソフトバンク（旧）：第25条の特例で2021年9月24日からの加入も対象。1年くりあげオプションで13か月目から使える場合がある
// - ソフトバンク（＋）：特典Aの早期利用料（最大88,000円）を user_note で案内。source_url を商品ページに直した
// - 楽天：提供開始は2021年6月29日。ワイモバイル：最新の提供条件書（2026年10月21日更新）で受付中を確認
// - verified: true にしたのは、期限の計算に使う点がすべて公式で確かめられた版だけ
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
const ver = (code) => prog(code).versions[0];
function build(p, base) {
  const a = plain(logic.buildProgramReminders(p, base));
  assert.deepStrictEqual(plain(Calc.buildProgramReminders(p, base)), a, '画面側と裏側の結果が一致すること @' + base);
  return a;
}
const fixture = (d) => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'other-carriers-official-' + d + '.json'), 'utf8'));

test('12-13 版と比べて、期限・開始の日付はどれも変わっていない', () => {
  const a = fixture('2026-12-13');
  const b = fixture('2026-12-25');
  assert.deepStrictEqual(Object.keys(b), Object.keys(a));
  Object.keys(a).forEach((k) => {
    assert.deepStrictEqual(b[k].map((r) => r.due_date), a[k].map((r) => r.due_date), k);
    assert.deepStrictEqual(b[k].map((r) => r.notify_offsets), a[k].map((r) => r.notify_offsets), k);
  });
});

test('au 無印：25カ月目は目安（return_milestone）。「回収の期限」と書かない', () => {
  const rs = build(prog('au_smatoku'), '2025-01-15');
  assert.deepStrictEqual(rs.map((r) => [r.type, r.due_date]), [['return_start', '2026-01-01'], ['return_milestone', '2027-01-31']]);
  assert.ok(rs[1].label.includes('25カ月目より後に返却しても、残りの支払いは不要'), rs[1].label);
  assert.ok(!rs[1].label.includes('回収の期限'), rs[1].label);
  assert.strictEqual(ver('au_smatoku').shipping.arrival, 'next_month_25');
});

test('au・UQ：郵送は翌月末までの検品が必要なことを、4つとも user_note で案内する', () => {
  ['au_smatoku', 'au_smatoku_plus', 'uq_smatoku', 'uq_smatoku_plus'].forEach((code) => {
    const v = ver(code);
    assert.match(v.user_note, /翌月末までに.*検品/, code);
    // 分け直しを避けたい人向けに、25カ月目の前半までの申込を勧める（目安の通知は月末なので、そこでは間に合わない）
    assert.match(v.user_note, /25カ月目の前半までに申し込んでください/, code);
    // UQ では検品の決まりは au のページの案内として書き、言い切らない
    if (code.startsWith('uq_')) assert.match(v.user_note, /au のページ/, code);
    assert.strictEqual(v.source_url_shipping, 'https://www.au.com/mobile/upgrade-program-ex/yusou/', code);
  });
  // UQ＋は「公式ページに書かれていません」と言わない（2026-12-18 の FAQ に書かれた）
  assert.ok(!ver('uq_smatoku_plus').user_note.includes('書かれていません'));
});

test('UQ：通常版の受付は2024年6月3日から。その前の購入日には版がない', () => {
  const p = prog('uq_smatoku');
  assert.strictEqual(ver('uq_smatoku').effective_from, '2024-06-03');
  assert.strictEqual(ver('uq_smatoku').effective_period_unverified, undefined);
  assert.strictEqual(logic.findVersion(p, '2024-06-02'), null);
  assert.strictEqual(logic.findVersion(p, '2024-06-03').version, 'current');
});

test('ソフトバンク（旧）：2021年9月24日からの加入も計算する。13か月目の label に1年くりあげオプション', () => {
  const p = prog('softbank_shintoku');
  assert.deepStrictEqual(build(p, '2021-09-23'), []);
  const rs = build(p, '2021-09-24');
  assert.deepStrictEqual(rs.map((r) => [r.type, r.due_date]), [['return_start', '2022-09-01'], ['return_start', '2023-09-01']]);
  assert.ok(rs[0].label.includes('1年くりあげオプション'), rs[0].label);
  assert.ok(!rs[1].label.includes('1年くりあげ'), '25か月目の窓には付けない');
});

test('ソフトバンク（＋）：特典Aの早期利用料を案内し、source_url は商品ページ。13か月目に1年くりあげ', () => {
  const v = ver('softbank_shintoku_plus');
  assert.match(v.user_note, /早期利用料（最大88,000円）/);
  assert.strictEqual(v.fee_max_yen, 22000);
  assert.match(v.fee_note, /早期利用料（最大88,000円）/, '利用料の行だけを見ても少なく読めないように');
  const app = fs.readFileSync(path.join(root, 'liff', 'app.js'), 'utf8');
  assert.ok(app.includes("(v.fee_note ? '（' + v.fee_note + '）' : '')"), '画面の利用料の行に fee_note を添える');
  assert.strictEqual(v.source_url, 'https://www.softbank.jp/mobile/products/new-tokusuru-support-plus/');
  assert.ok(v.windows[0].label.includes('1年くりあげオプション'));
});

test('楽天：提供開始は2021年6月29日。ワイモバイル：期間は確認済み、条件書の URL は www 付き', () => {
  const r = ver('rakuten_kaikae');
  assert.strictEqual(r.effective_from, '2021-06-29');
  assert.strictEqual(r.effective_period_unverified, undefined);
  assert.strictEqual(logic.findVersion(prog('rakuten_kaikae'), '2021-06-28'), null);
  const y = ver('ymobile_shintoku_a');
  assert.strictEqual(y.effective_period_unverified, undefined);
  assert.strictEqual(y.source_url_terms, 'https://www.ymobile.jp/corporate/open/agreement/pdf/tokusuru_support.pdf');
});

test('verified: true は、期限の計算に使う点をすべて公式で確かめた版だけ', () => {
  const verified = [];
  plans.programs.forEach((p) => p.versions.forEach((v) => { if (v.verified) verified.push(p.code + '/' + v.version); }));
  assert.deepStrictEqual(verified.sort(), [
    'docomo_kaedoki/2026-03', 'softbank_shintoku/legacy', 'softbank_shintoku_plus/2025-08', 'ymobile_shintoku_a/current'
  ]);
  // まだ【未確認】が残る版は false のまま
  plans.programs.forEach((p) => p.versions.forEach((v) => {
    if (v.verified) assert.ok(!/【未確認】/.test(v.notes || ''), p.code + '/' + v.version + ' に未確認が残っている');
    else assert.ok(/【未確認】/.test(v.notes || ''), p.code + '/' + v.version + ' は未確認の理由を notes に書く');
  }));
});
