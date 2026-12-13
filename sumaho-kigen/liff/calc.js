/* 期限計算（gas/logic.js と同じ規則。デモモードとプレビュー用）
 * ブラウザ：window.Calc ／ Node：require('.../liff/calc.js')
 * 日付は文字列 YYYY-MM-DD / YYYY-MM のまま扱い、UTC で計算してタイムゾーンの影響を避ける。
 */
(function (root) {
  'use strict';

  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function toUtc(s) {
    var p = s.split('-').map(Number);
    var t = Date.UTC(p[0], p[1] - 1, p[2]);
    var d = new Date(t);
    // 2027-02-31 のような存在しない日付を弾く
    if (d.getUTCFullYear() !== p[0] || d.getUTCMonth() !== p[1] - 1 || d.getUTCDate() !== p[2]) return NaN;
    return t;
  }
  function fromUtc(t) {
    var d = new Date(t);
    return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate());
  }
  function isYmd(s) { return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(toUtc(s)); }
  function isYm(s) { return typeof s === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(s); }
  function addMonthsYm(ym, k) {
    var p = ym.split('-').map(Number);
    var idx = p[0] * 12 + (p[1] - 1) + k;
    return Math.floor(idx / 12) + '-' + pad2((idx % 12) + 1);
  }
  function lastDayOfMonth(ym) {
    var p = ym.split('-').map(Number);
    return ym + '-' + pad2(new Date(Date.UTC(p[0], p[1], 0)).getUTCDate());
  }
  function firstDayOfMonth(ym) { return ym + '-01'; }
  function addDays(s, n) { return fromUtc(toUtc(s) + n * 86400000); }
  function daysBetween(a, b) { return Math.round((toUtc(b) - toUtc(a)) / 86400000); }
  function todayTokyo() {
    // en-CA の書式は YYYY-MM-DD
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  }

  // n カ月目の年月。anchor の意味は SPEC.md「日付の扱い」。
  function monthIndexToYm(purchaseYm, n, anchor) {
    if (anchor === 'purchase_month_as_1') return addMonthsYm(purchaseYm, n - 1);
    if (anchor === 'next_month_as_1' || anchor === 'first_billing_month_as_1') return addMonthsYm(purchaseYm, n);
    throw new Error('unknown anchor: ' + anchor);
  }

  // 期限計算の基準：'join_ym'＝加入年月（YYYY-MM）、'confirmed_dates'＝契約画面で確認した日付、それ以外＝購入日（YYYY-MM-DD）
  function programInputBase(program) {
    var b = program && program.input_base;
    return b === 'join_ym' || b === 'confirmed_dates' ? b : 'purchase_date';
  }
  // 計算を行わず、確認した日付の手入力だけを案内するプログラムか
  function isManualOnly(program) {
    return !!(program && program.manual_only === true);
  }
  function isValidProgramBase(program, base) {
    return programInputBase(program) === 'join_ym' ? isYm(base) : isYmd(base);
  }

  // 日付なら effective_from ≦ 日付 ≦ effective_to（両端を含む。null は上限なし）。
  // 年月なら、その月と適用期間が1日でも重なる版。effective_from が新しい順に返す。
  function findVersionCandidates(program, base) {
    var vs = (program && program.versions) || [];
    var ym = isYm(base);
    if (!ym && !isYmd(base)) return [];
    var out = [];
    for (var i = 0; i < vs.length; i++) {
      var v = vs[i];
      if (!v || !v.effective_from) continue;
      if (ym) {
        if (base < v.effective_from.slice(0, 7)) continue;
        if (v.effective_to && base > v.effective_to.slice(0, 7)) continue;
      } else {
        if (base < v.effective_from) continue;
        if (v.effective_to && base > v.effective_to) continue;
      }
      out.push(v);
    }
    out.sort(function (a, b) { return a.effective_from < b.effective_from ? 1 : a.effective_from > b.effective_from ? -1 : 0; });
    return out;
  }
  function findVersion(program, base) {
    return findVersionCandidates(program, base)[0] || null;
  }

  // 版を決める（gas/logic.js の pickVersion と同じ）
  function pickVersion(program, base, versionCode) {
    var cands = findVersionCandidates(program, base);
    if (versionCode == null || versionCode === '') return cands[0] || null;
    for (var i = 0; i < cands.length; i++) if (cands[i].version === versionCode) return cands[i];
    return null;
  }

  // gas/logic.js の LOGIC_SHIPPING_NOTES / LOGIC_SHIPPING_ITEMS と同じ（公式が言い切っていないことは言い切らない）
  var SHIPPING_SUFFIX = {
    next_month_end: '（郵送は申込の翌月末必着）',
    next_month_end_assessed: '（申込の翌月末までに回収・査定完了が必要）',
    next_month_15: '（郵送は申込の翌月15日までに返送）',
    next_month_25: '（郵送は申込の翌月25日まで。届くまでの日数を見込んで早めに。店頭は申込の翌月末まで）'
  };
  var SHIPPING_ITEMS = {
    next_month_end: { head: '郵送返却の到着期限', tail: '' },
    next_month_end_assessed: { head: '回収・査定の完了期限', tail: '' },
    next_month_15: { head: '郵送返却の返送期限', tail: '' },
    next_month_25: { head: '郵送返却の期限', tail: '。早めに発送。店頭は申込の翌月末まで' }
  };
  function shippingItemLabel(prefix, applyYm, arrival) {
    var item = SHIPPING_ITEMS[arrival];
    if (!item) return null;
    return prefix + item.head + '（' + formatJpYm(applyYm) + 'に返却を申し込んだ場合' + item.tail + '）';
  }

  function formatJpYmd(s) {
    return Number(s.slice(0, 4)) + '年' + Number(s.slice(5, 7)) + '月' + Number(s.slice(8, 10)) + '日';
  }
  function formatJpYm(ym) {
    return Number(ym.slice(0, 4)) + '年' + Number(ym.slice(5, 7)) + '月';
  }
  function shippingArrivalDate(applyYm, arrival) {
    if (arrival === 'next_month_end' || arrival === 'next_month_end_assessed') return lastDayOfMonth(addMonthsYm(applyYm, 1));
    if (arrival === 'next_month_15') return addMonthsYm(applyYm, 1) + '-15';
    if (arrival === 'next_month_25') return addMonthsYm(applyYm, 1) + '-25';
    return null;
  }

  // gas/logic.js の buildProgramReminders と同じ規則（説明はそちらを参照）
  function buildProgramReminders(program, base, versionCode) {
    if (isManualOnly(program) || programInputBase(program) === 'confirmed_dates') return [];
    if (!isValidProgramBase(program, base)) return [];
    var v = pickVersion(program, base, versionCode);
    if (!v) return [];
    var baseYm = base.slice(0, 7);
    var arrival = v.shipping && v.shipping.arrival;
    var separate = !!(v.shipping && v.shipping.separate_item);
    var out = [];
    (v.windows || []).forEach(function (w) {
      var prefix = (program.label_name || program.name) + '：';
      if (w.kind === 'estimate_only') return; // 表示専用（estimateWindows）
      if (w.to_month != null) {
        var ym = monthIndexToYm(baseYm, w.to_month, v.anchor);
        if (w.kind === 'milestone') {
          out.push({
            type: 'return_milestone',
            label: prefix + w.to_month + 'か月目（' + formatJpYm(ym) + '）＝' + w.label,
            due_date: lastDayOfMonth(ym),
            notify_offsets: [30, 7, 0]
          });
        } else {
          out.push({
            type: 'return',
            label: prefix + w.label + (separate ? '' : (SHIPPING_SUFFIX[arrival] || '')),
            due_date: lastDayOfMonth(ym),
            notify_offsets: [30, 7, 0]
          });
        }
        var arrivalDate = separate ? shippingArrivalDate(ym, arrival) : null;
        if (arrivalDate) {
          out.push({
            type: 'return_shipping',
            label: shippingItemLabel(prefix, ym, arrival),
            due_date: arrivalDate,
            notify_offsets: [7, 0]
          });
        }
      } else if (w.from_month != null) {
        var startYm = monthIndexToYm(baseYm, w.from_month, v.anchor);
        var start = {
          type: 'return_start',
          label: w.show_month
            ? prefix + w.from_month + 'か月目（' + formatJpYm(startYm) + '）＝' + w.label
            : prefix + w.label,
          due_date: firstDayOfMonth(startYm),
          notify_offsets: [0]
        };
        if (w.start_text) start.start_text = String(w.start_text);
        out.push(start);
      }
    });
    return out;
  }

  // gas/logic.js の estimateWindows と同じ（表示専用の目安 [{label, n, ym}]）
  function estimateWindows(program, purchaseDate, versionCode) {
    if (isManualOnly(program) || !isYmd(purchaseDate)) return [];
    var v = pickVersion(program, purchaseDate, versionCode);
    if (!v) return [];
    var out = [];
    (v.windows || []).forEach(function (w) {
      if (w.kind !== 'estimate_only') return;
      var n = w.from_month != null ? w.from_month : w.to_month;
      if (n == null) return;
      out.push({ label: w.label, n: n, ym: monthIndexToYm(purchaseDate.slice(0, 7), n, v.anchor) });
    });
    return out;
  }

  function confirmedVersion(program, baseDate, versionCode) {
    var vs = (program && program.versions) || [];
    if (versionCode != null && versionCode !== '') {
      for (var i = 0; i < vs.length; i++) if (vs[i] && vs[i].version === versionCode) return vs[i];
      return null;
    }
    return findVersion(program, baseDate);
  }

  // gas/logic.js の buildConfirmedReminders と同じ規則（説明はそちらを参照）
  function buildConfirmedReminders(program, dates, versionCode) {
    if (isManualOnly(program) || programInputBase(program) !== 'confirmed_dates') return [];
    var startDate = dates && dates.startDate;
    var applyDate = dates && dates.applyDate;
    if (!isYmd(startDate)) return [];
    var hasApply = applyDate != null && applyDate !== '';
    if (hasApply && (!isYmd(applyDate) || applyDate < startDate)) return [];
    var v = confirmedVersion(program, startDate, versionCode);
    var confirmed = (v && v.confirmed) || program.confirmed;
    if (!confirmed || !confirmed.start_label) return [];
    var prefix = (program.label_name || program.name) + '：';
    var out = [{ type: 'return_start', label: prefix + confirmed.start_label, due_date: startDate, notify_offsets: [7, 0] }];
    if (hasApply) {
      var due = shippingArrivalDate(applyDate.slice(0, 7), confirmed.apply_arrival);
      if (due) {
        out.push({
          type: 'return_collection',
          label: prefix + '回収・査定完了期限（' + formatJpYmd(applyDate) + 'に申し込んだ場合）',
          due_date: due,
          notify_offsets: [7, 0]
        });
      }
    }
    return out;
  }
  // gas/logic.js の findSameConfirmedContract と同じ（同じ端末の confirmed_dates の登録を探す。購入日が両方あって違えば別の端末）
  function findSameConfirmedContract(contracts, reminders, programCode, startDate, purchaseDate) {
    var starts = {};
    (reminders || []).forEach(function (r) {
      if (r && r.type === 'return_start' && r.due_date === startDate && r.contract_id) starts[r.contract_id] = true;
    });
    var best = null;
    (contracts || []).forEach(function (c) {
      if (!c || c.program_code !== programCode || !starts[c.contract_id]) return;
      if (purchaseDate && c.purchase_date && c.purchase_date !== purchaseDate) return;
      if (!best || String(c.created_at || '') < String(best.created_at || '')) best = c;
    });
    return best;
  }

  // gas/logic.js の planApplyDate と同じ（回収・査定完了期限を add / update / none のどれにするか）
  function planApplyDate(program, startDate, applyDate, existingCollection, versionCode) {
    var built = buildConfirmedReminders(program, { startDate: startDate, applyDate: applyDate }, versionCode);
    var coll = null;
    for (var i = 0; i < built.length; i++) if (built[i].type === 'return_collection') coll = built[i];
    if (!coll) return { action: 'none', fields: null };
    var fields = { type: coll.type, label: coll.label, due_date: coll.due_date, notify_offsets: coll.notify_offsets };
    if (!existingCollection) return { action: 'add', fields: fields };
    if (existingCollection.label === fields.label && existingCollection.due_date === fields.due_date) {
      return { action: 'none', fields: fields };
    }
    fields.sent_log = [];
    fields.status = 'active';
    return { action: 'update', fields: fields };
  }

  function buildOptionReminder(o) {
    return { type: 'option_cancel', label: '「' + o.name + '」の無料期間の終了日', due_date: o.freeUntil, notify_offsets: [3, 0] };
  }
  function buildDiscountReminder(o) {
    return { type: 'discount_end', label: '「' + o.name + '」の割引の終了月', due_date: firstDayOfMonth(o.endYm), notify_offsets: [30, 0] };
  }
  function buildCustomReminder(o) {
    return { type: 'custom', label: o.label, due_date: o.dueDate, notify_offsets: [3, 0] };
  }

  var Calc = {
    isYmd: isYmd, isYm: isYm, addDays: addDays, daysBetween: daysBetween, addMonthsYm: addMonthsYm,
    lastDayOfMonth: lastDayOfMonth, firstDayOfMonth: firstDayOfMonth, todayTokyo: todayTokyo,
    monthIndexToYm: monthIndexToYm, findVersion: findVersion, findVersionCandidates: findVersionCandidates, pickVersion: pickVersion,
    programInputBase: programInputBase, isManualOnly: isManualOnly, isValidProgramBase: isValidProgramBase, formatJpYm: formatJpYm,
    formatJpYmd: formatJpYmd, estimateWindows: estimateWindows, buildConfirmedReminders: buildConfirmedReminders,
    findSameConfirmedContract: findSameConfirmedContract, planApplyDate: planApplyDate,
    shippingArrivalDate: shippingArrivalDate, shippingItemLabel: shippingItemLabel, buildProgramReminders: buildProgramReminders,
    buildOptionReminder: buildOptionReminder, buildDiscountReminder: buildDiscountReminder,
    buildCustomReminder: buildCustomReminder
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = Calc;
  else root.Calc = Calc;
})(typeof window !== 'undefined' ? window : this);
