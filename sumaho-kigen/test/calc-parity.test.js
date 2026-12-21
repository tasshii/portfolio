'use strict';
// liff/calc.js（画面側の Calc）と gas/logic.js が同じ結果を返すかを、data/plans.json の全プログラムで突き合わせる。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const plain = (v) => JSON.parse(JSON.stringify(v));

const logic = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(root, 'gas', 'logic.js'), 'utf8'), logic, { filename: 'logic.js' });

function loadCalc() {
  // liff/calc.js はブラウザでは window.Calc、Node では module.exports で公開される
  const file = path.join(root, 'liff', 'calc.js');
  if (!fs.existsSync(file)) return null;
  return require(file);
}

const Calc = loadCalc();
const plans = JSON.parse(fs.readFileSync(path.join(root, 'data', 'plans.json'), 'utf8'));

// 月末・2月末（うるう年と平年）・年末・年始・月初と、各版の境界日
function datesFor(program) {
  const set = new Set([
    '2024-02-29', '2025-02-28', '2025-12-31', '2026-01-01', '2026-01-31',
    '2026-02-28', '2026-03-31', '2026-04-30', '2026-06-01', '2026-11-30', '2026-12-31'
  ]);
  program.versions.forEach((v) => {
    set.add(v.effective_from);
    set.add(logic.addDays(v.effective_from, -1));
    if (v.effective_to) {
      set.add(v.effective_to);
      set.add(logic.addDays(v.effective_to, 1));
    }
  });
  // 加入年月（YYYY-MM）で計算するプログラム（input_base: join_ym）のために、各日付の年月も加える
  [...set].forEach((d) => set.add(d.slice(0, 7)));
  return [...set].sort();
}

test('liff/calc.js から Calc を読み込める', () => {
  assert.ok(Calc, 'liff/calc.js を読み込めない');
});

test('Calc と logic.js: 全プログラム × 複数の購入日・加入年月で buildProgramReminders が一致', { skip: !Calc }, () => {
  plans.programs.forEach((p) => {
    datesFor(p).forEach((d) => {
      assert.deepStrictEqual(plain(Calc.buildProgramReminders(p, d)), plain(logic.buildProgramReminders(p, d)), p.code + ' @' + d);
      const a = Calc.findVersion(p, d);
      const b = logic.findVersion(p, d);
      assert.strictEqual(a ? a.version : null, b ? b.version : null, p.code + ' findVersion @' + d);
    });
  });
});

test('Calc と logic.js: option / discount / custom と日付ヘルパーが一致', { skip: !Calc }, () => {
  const o = { name: '動画見放題', freeUntil: '2027-01-31' };
  assert.deepStrictEqual(plain(Calc.buildOptionReminder(o)), plain(logic.buildOptionReminder(o)));
  const dsc = { name: '家族割', endYm: '2027-03' };
  assert.deepStrictEqual(plain(Calc.buildDiscountReminder(dsc)), plain(logic.buildDiscountReminder(dsc)));
  const c = { label: '体験の解約', dueDate: '2028-02-29' };
  assert.deepStrictEqual(plain(Calc.buildCustomReminder(c)), plain(logic.buildCustomReminder(c)));
  ['2024-02', '2025-02', '2100-02', '2026-12', '2026-04'].forEach((ym) => {
    assert.strictEqual(Calc.lastDayOfMonth(ym), logic.lastDayOfMonth(ym), ym);
  });
  [['2026-12-31', 1], ['2028-02-28', 1], ['2027-01-01', -1]].forEach(([d, n]) => {
    assert.strictEqual(Calc.addDays(d, n), logic.addDays(d, n));
  });
  assert.strictEqual(Calc.daysBetween('2026-12-09', '2028-03-01'), logic.daysBetween('2026-12-09', '2028-03-01'));
  ['purchase_month_as_1', 'next_month_as_1', 'first_billing_month_as_1'].forEach((a) => {
    assert.strictEqual(Calc.monthIndexToYm('2026-12', 13, a), logic.monthIndexToYm('2026-12', 13, a), a);
  });
});
