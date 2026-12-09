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

  // effective_from ≦ 加入日 ≦ effective_to（両端を含む。null は上限なし）。
  // 複数当てはまるときは effective_from が最も新しい版。
  function findVersion(program, purchaseDate) {
    var vs = (program && program.versions) || [];
    var best = null;
    for (var i = 0; i < vs.length; i++) {
      var v = vs[i];
      if (!v || !v.effective_from) continue;
      if (purchaseDate < v.effective_from) continue;
      if (v.effective_to && purchaseDate > v.effective_to) continue;
      if (!best || v.effective_from > best.effective_from) best = v;
    }
    return best;
  }

  var SHIPPING_SUFFIX = {
    next_month_end: '（郵送は申込の翌月末必着）',
    next_month_15: '（郵送は申込の翌月15日必着）'
  };

  // to_month があれば to_month を優先（return）。from_month だけなら return_start。
  function buildProgramReminders(program, purchaseDate) {
    var v = findVersion(program, purchaseDate);
    if (!v) return [];
    var ym = purchaseDate.slice(0, 7);
    var arrival = v.shipping && v.shipping.arrival;
    var out = [];
    (v.windows || []).forEach(function (w) {
      if (w.to_month != null) {
        out.push({
          type: 'return',
          label: program.name + '：' + w.label + (SHIPPING_SUFFIX[arrival] || ''),
          due_date: lastDayOfMonth(monthIndexToYm(ym, w.to_month, v.anchor)),
          notify_offsets: [30, 7, 0]
        });
      } else if (w.from_month != null) {
        out.push({
          type: 'return_start',
          label: program.name + '：' + w.label,
          due_date: firstDayOfMonth(monthIndexToYm(ym, w.from_month, v.anchor)),
          notify_offsets: [0]
        });
      }
    });
    return out;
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
    monthIndexToYm: monthIndexToYm, findVersion: findVersion, buildProgramReminders: buildProgramReminders,
    buildOptionReminder: buildOptionReminder, buildDiscountReminder: buildDiscountReminder,
    buildCustomReminder: buildCustomReminder
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = Calc;
  else root.Calc = Calc;
})(typeof window !== 'undefined' ? window : this);
