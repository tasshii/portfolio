'use strict';
// data/plans.json（実データ）の全プログラムで、gas/logic.js の計算がエラーなく動くことを確かめる。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ctx = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'gas', 'logic.js'), 'utf8'), ctx, { filename: 'logic.js' });
const plans = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'plans.json'), 'utf8'));

const ANCHORS = ['purchase_month_as_1', 'next_month_as_1', 'first_billing_month_as_1'];
const ARRIVALS = ['next_month_end', 'next_month_15', 'unknown'];

test('plans.json: 必要な項目がそろっている', () => {
  assert.ok(Array.isArray(plans.programs) && plans.programs.length > 0);
  const codes = new Set();
  plans.programs.forEach((p) => {
    assert.ok(p.code && !codes.has(p.code), 'code が重複: ' + p.code);
    codes.add(p.code);
    assert.ok(p.name && p.carrier, p.code);
    assert.ok(Array.isArray(p.versions) && p.versions.length > 0, p.code);
    p.versions.forEach((v) => {
      const where = p.code + '/' + v.version;
      assert.ok(ctx.isValidDateStr(v.effective_from), where + ' effective_from');
      assert.ok(v.effective_to === null || ctx.isValidDateStr(v.effective_to), where + ' effective_to');
      assert.ok(ANCHORS.includes(v.anchor), where + ' anchor');
      assert.ok(Array.isArray(v.windows) && v.windows.length > 0, where + ' windows');
      v.windows.forEach((w) => assert.ok(w.label && (w.to_month != null || w.from_month != null), where + ' window'));
      assert.ok(v.shipping && ARRIVALS.includes(v.shipping.arrival), where + ' shipping.arrival');
    });
  });
});

test('plans.json: 全プログラム・全版で buildProgramReminders が動く', () => {
  plans.programs.forEach((p) => {
    p.versions.forEach((v) => {
      const dates = [v.effective_from];
      if (v.effective_to) dates.push(v.effective_to);
      dates.forEach((d) => {
        const where = p.code + '/' + v.version + ' @' + d;
        assert.strictEqual(ctx.findVersion(p, d).version, v.version, where + ' findVersion');
        const rs = JSON.parse(JSON.stringify(ctx.buildProgramReminders(p, d)));
        assert.strictEqual(rs.length, v.windows.length, where);
        rs.forEach((r) => {
          assert.ok(['return', 'return_start'].includes(r.type), where);
          assert.ok(ctx.isValidDateStr(r.due_date) && r.due_date > d, where + ' due_date');
          assert.ok(r.label.startsWith(p.name + '：'), where + ' label');
          assert.ok(r.notify_offsets.length > 0, where);
        });
      });
    });
  });
});
