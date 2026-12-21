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
const ARRIVALS = ['next_month_end', 'next_month_end_assessed', 'next_month_15', 'next_month_25', 'unknown'];

const INPUT_BASES = [undefined, 'purchase_date', 'join_ym', 'confirmed_dates'];
const WINDOW_KINDS = [undefined, 'milestone', 'estimate_only'];

test('plans.json: carriers がそろい、各プログラムの carrier / carrier_name と食い違わない', () => {
  assert.ok(Array.isArray(plans.carriers) && plans.carriers.length > 0);
  const names = {};
  plans.carriers.forEach((c) => {
    assert.ok(c.code && c.name && !names[c.code], 'carriers: ' + c.code);
    names[c.code] = c.name;
  });
  assert.deepStrictEqual(plans.carriers.map((c) => c.code), ['docomo', 'au', 'softbank', 'rakuten', 'uq', 'ymobile']);
  plans.programs.forEach((p) => {
    assert.ok(names[p.carrier], p.code + ' の carrier が carriers にない');
    assert.strictEqual(p.carrier_name, names[p.carrier], p.code + ' carrier_name');
  });
});

test('plans.json: 必要な項目がそろっている', () => {
  assert.ok(Array.isArray(plans.programs) && plans.programs.length > 0);
  const codes = new Set();
  plans.programs.forEach((p) => {
    assert.ok(p.code && !codes.has(p.code), 'code が重複: ' + p.code);
    codes.add(p.code);
    assert.ok(p.name && p.carrier, p.code);
    assert.ok(INPUT_BASES.includes(p.input_base), p.code + ' input_base');
    assert.ok(Array.isArray(p.versions), p.code);
    if (p.manual_only) {
      // 計算しないプログラム：版を持たず、手入力の案内文がある
      assert.strictEqual(p.manual_only, true, p.code);
      assert.strictEqual(p.versions.length, 0, p.code + ' manual_only は versions が空');
      assert.ok(typeof p.manual_note === 'string' && p.manual_note, p.code + ' manual_note');
      return;
    }
    assert.ok(p.versions.length > 0, p.code);
    if (p.input_base === 'join_ym' || p.input_base === 'confirmed_dates') {
      assert.ok(typeof p.input_note === 'string' && p.input_note, p.code + ' input_note');
    }
    p.versions.forEach((v) => {
      const where = p.code + '/' + v.version;
      assert.ok(v.version, where);
      assert.ok(ctx.isValidDateStr(v.effective_from), where + ' effective_from');
      assert.ok(v.effective_to === null || ctx.isValidDateStr(v.effective_to), where + ' effective_to');
      assert.ok(v.effective_period_unverified === undefined || v.effective_period_unverified === true, where + ' effective_period_unverified');
      assert.ok(ANCHORS.includes(v.anchor), where + ' anchor');
      assert.ok(Array.isArray(v.windows) && v.windows.length > 0, where + ' windows');
      v.windows.forEach((w) => {
        assert.ok(w.label && (w.to_month != null || w.from_month != null), where + ' window');
        assert.ok(WINDOW_KINDS.includes(w.kind), where + ' window.kind');
        assert.ok(w.show_month === undefined || typeof w.show_month === 'boolean', where + ' window.show_month');
        // start_text（開始の当日の通知文）は、開始だけの窓（from_month のみ）に、短い文字列で付ける
        if (w.start_text !== undefined) {
          assert.ok(typeof w.start_text === 'string' && w.start_text.length > 0 && w.start_text.length <= 60, where + ' window.start_text');
          assert.ok(w.from_month != null && w.to_month == null, where + ' start_text は開始の窓だけ');
          assert.ok(!/https?:/.test(w.start_text), where + ' start_text に URL を入れない');
        }
      });
      assert.ok(v.shipping && ARRIVALS.includes(v.shipping.arrival), where + ' shipping.arrival');
      assert.strictEqual(typeof v.verified, 'boolean', where + ' verified');
      if (p.input_base === 'confirmed_dates') {
        assert.ok(v.confirmed && v.confirmed.start_label, where + ' confirmed.start_label');
        assert.ok(ARRIVALS.includes(v.confirmed.apply_arrival), where + ' confirmed.apply_arrival');
      }
    });
  });
});

test('plans.json: 全プログラム・全版で buildProgramReminders が動く', () => {
  plans.programs.forEach((p) => {
    const joinYm = ctx.programInputBase(p) === 'join_ym';
    // 計算しないプログラム・確認した日付から作るプログラムは別のテストで確かめる
    if (p.manual_only || ctx.programInputBase(p) === 'confirmed_dates') {
      assert.deepStrictEqual(JSON.parse(JSON.stringify(ctx.buildProgramReminders(p, '2026-01-10'))), [], p.code);
      return;
    }
    p.versions.forEach((v) => {
      // 加入年月で計算するプログラムは YYYY-MM、それ以外は YYYY-MM-DD を基準にする
      const bases = joinYm ? [v.effective_from.slice(0, 7)] : [v.effective_from];
      if (v.effective_to) bases.push(joinYm ? v.effective_to.slice(0, 7) : v.effective_to);
      const separate = !!(v.shipping && v.shipping.separate_item) && v.shipping.arrival !== 'unknown';
      const saved = v.windows.filter((w) => w.kind !== 'estimate_only');
      const expected = saved.length + (separate ? saved.filter((w) => w.to_month != null).length : 0);
      bases.forEach((d) => {
        const where = p.code + '/' + v.version + ' @' + d;
        // 年月の場合は、月の途中で版が切り替わると複数の版が候補になる
        assert.ok(ctx.findVersionCandidates(p, d).some((c) => c.version === v.version), where + ' findVersionCandidates');
        if (!joinYm) assert.strictEqual(ctx.findVersion(p, d).version, v.version, where + ' findVersion');
        const rs = JSON.parse(JSON.stringify(ctx.buildProgramReminders(p, d)));
        assert.strictEqual(rs.length, expected, where);
        rs.forEach((r) => {
          assert.ok(['return', 'return_start', 'return_milestone', 'return_shipping'].includes(r.type), where);
          assert.ok(ctx.isValidDateStr(r.due_date) && r.due_date.slice(0, 7) > d.slice(0, 7), where + ' due_date');
          assert.ok(r.label.startsWith((p.label_name || p.name) + '：'), where + ' label');
          assert.ok(r.notify_offsets.length > 0, where);
        });
      });
      // 基準の形式が違うときは推定で計算しない
      const wrong = joinYm ? v.effective_from : v.effective_from.slice(0, 7);
      assert.deepStrictEqual(JSON.parse(JSON.stringify(ctx.buildProgramReminders(p, wrong))), [], p.code + ' 形式違い');
    });
  });
});
