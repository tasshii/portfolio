/**
 * logic.js — 期限計算などの純粋関数。
 * Apps Script のサービス（SpreadsheetApp, UrlFetchApp など）は使わない。
 * Node のテスト（vm）からも読み込めるよう、すべてグローバル関数として定義する。
 * 日付は文字列 YYYY-MM-DD、年月は YYYY-MM。内部計算は UTC で行い、実行環境のタイムゾーンに依存しない。
 */

var LOGIC_WEEKDAYS_JA = ['日', '月', '火', '水', '木', '金', '土'];

// ---------- 日付ヘルパー ----------

function pad2(n) {
  return (n < 10 ? '0' : '') + n;
}

/** YYYY-MM-DD として正しい実在の日付か */
function isValidDateStr(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  var y = Number(s.slice(0, 4));
  var m = Number(s.slice(5, 7));
  var d = Number(s.slice(8, 10));
  if (m < 1 || m > 12 || d < 1) return false;
  return d <= daysInMonth(y, m);
}

/** YYYY-MM として正しいか */
function isValidYm(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}$/.test(s)) return false;
  var m = Number(s.slice(5, 7));
  return m >= 1 && m <= 12;
}

function isLeapYear(y) {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

function daysInMonth(y, m) {
  return [31, isLeapYear(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
}

/** 'YYYY-MM-DD' → UTC のエポック日数 */
function dateToDayNumber_(s) {
  return Math.floor(Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10))) / 86400000);
}

function dayNumberToDate_(n) {
  var d = new Date(n * 86400000);
  return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate());
}

/** b − a の日数（a, b は YYYY-MM-DD）。b が後なら正 */
function daysBetween(a, b) {
  return dateToDayNumber_(b) - dateToDayNumber_(a);
}

/** 日付に n 日足す（負も可） */
function addDays(dateStr, n) {
  return dayNumberToDate_(dateToDayNumber_(dateStr) + n);
}

/** 年月に k カ月足す（負も可） */
function addMonthsYm(ym, k) {
  var total = Number(ym.slice(0, 4)) * 12 + (Number(ym.slice(5, 7)) - 1) + k;
  var y = Math.floor(total / 12);
  var m = total - y * 12 + 1;
  return y + '-' + pad2(m);
}

/** その月の末日（YYYY-MM-DD） */
function lastDayOfMonth(ym) {
  var y = Number(ym.slice(0, 4));
  var m = Number(ym.slice(5, 7));
  return ym + '-' + pad2(daysInMonth(y, m));
}

/** その月の1日（YYYY-MM-DD） */
function firstDayOfMonth(ym) {
  return ym + '-01';
}

/** 'YYYY-MM-DD' → '2027/1/8(金)' */
function formatJpDate(dateStr) {
  var w = LOGIC_WEEKDAYS_JA[new Date(dateToDayNumber_(dateStr) * 86400000).getUTCDay()];
  return Number(dateStr.slice(0, 4)) + '/' + Number(dateStr.slice(5, 7)) + '/' + Number(dateStr.slice(8, 10)) + '(' + w + ')';
}

// ---------- プログラム（plans.json） ----------

/**
 * n カ月目の年月を返す。
 * purchase_month_as_1: 購入月 = 1カ月目
 * next_month_as_1 / first_billing_month_as_1: 購入翌月 = 1カ月目（MVP では同じ扱い）
 */
function monthIndexToYm(purchaseYm, n, anchor) {
  var offset;
  if (anchor === 'purchase_month_as_1') {
    offset = n - 1;
  } else if (anchor === 'next_month_as_1' || anchor === 'first_billing_month_as_1') {
    offset = n;
  } else {
    throw new Error('unknown anchor: ' + anchor);
  }
  return addMonthsYm(purchaseYm, offset);
}

/**
 * 加入日に当てはまる version を返す（effective_from ≦ 加入日 ≦ effective_to。to が null なら上限なし）。
 * 複数当てはまる場合は effective_from が最も新しいもの。なければ null。
 */
function findVersion(program, purchaseDate) {
  if (!program || !Array.isArray(program.versions) || !isValidDateStr(purchaseDate)) return null;
  var best = null;
  for (var i = 0; i < program.versions.length; i++) {
    var v = program.versions[i];
    if (!v || !v.effective_from) continue;
    if (purchaseDate < v.effective_from) continue;
    if (v.effective_to && purchaseDate > v.effective_to) continue;
    if (!best || v.effective_from > best.effective_from) best = v;
  }
  return best;
}

var LOGIC_SHIPPING_NOTES = {
  next_month_end: '（郵送は申込の翌月末必着）',
  next_month_15: '（郵送は申込の翌月15日必着）'
};

/**
 * 端末プログラムの reminder（id なし）を作る。版が見つからなければ空配列。
 * to_month があるウィンドウは type: return（from_month もあれば to_month を優先）。
 * from_month だけのウィンドウは type: return_start。
 * label は「{program.name}：{window.label}」。return のときだけ郵送の必着条件を末尾に付ける。
 */
function buildProgramReminders(program, purchaseDate) {
  var version = findVersion(program, purchaseDate);
  if (!version) return [];
  var purchaseYm = purchaseDate.slice(0, 7);
  var arrival = version.shipping && version.shipping.arrival;
  var out = [];
  var windows = version.windows || [];
  for (var i = 0; i < windows.length; i++) {
    var w = windows[i];
    var base = program.name + '：' + w.label;
    if (w.to_month != null) {
      out.push({
        type: 'return',
        label: base + (LOGIC_SHIPPING_NOTES[arrival] || ''),
        due_date: lastDayOfMonth(monthIndexToYm(purchaseYm, w.to_month, version.anchor)),
        notify_offsets: [30, 7, 0]
      });
    } else if (w.from_month != null) {
      out.push({
        type: 'return_start',
        label: base,
        due_date: firstDayOfMonth(monthIndexToYm(purchaseYm, w.from_month, version.anchor)),
        notify_offsets: [0]
      });
    }
  }
  return out;
}

function buildOptionReminder(p) {
  return { type: 'option_cancel', label: '「' + p.name + '」の無料期間の終了日', due_date: p.freeUntil, notify_offsets: [3, 0] };
}

function buildDiscountReminder(p) {
  return { type: 'discount_end', label: '「' + p.name + '」の割引の終了月', due_date: firstDayOfMonth(p.endYm), notify_offsets: [30, 0] };
}

function buildCustomReminder(p) {
  return { type: 'custom', label: p.label, due_date: p.dueDate, notify_offsets: [3, 0] };
}

// ---------- 通知 ----------

function toArray_(v) {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string' && v) {
    try {
      var parsed = JSON.parse(v);
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      return [];
    }
  }
  return [];
}

/**
 * 今日通知すべきものを [{reminder, offset, daysLeft, markOffsets}] で返す（期限の近い順）。
 * - offset: 今回送る分の offset。daysLeft: 期限までの残り日数（今日 → due_date）。
 * - markOffsets: 送信に成功したら sent_log に記録する offset（追いつきで飛ばした分を含む）。
 * notify_offsets / sent_log は配列でも JSON 文字列でもよい。
 * 送り漏れの追いつき：まだ送っていない offset のうち、その日を過ぎているもの（offset ≧ 残り日数）があれば、
 * 一番小さい offset の分を1回だけ送り、それより大きい未送信の offset も送信済みとして記録する。
 * due_date を過ぎた reminder は対象にしない。
 * degraded のときは各 reminder の最小の offset だけを対象にする。
 */
function selectDueToday(reminders, todayStr, degraded) {
  var out = [];
  (reminders || []).forEach(function (r) {
    if (!r || r.status !== 'active' || !isValidDateStr(r.due_date)) return;
    var offsets = toArray_(r.notify_offsets).map(Number).filter(function (o) { return isFinite(o) && o >= 0; });
    if (!offsets.length) return;
    if (degraded) offsets = [Math.min.apply(null, offsets)];
    var daysLeft = daysBetween(todayStr, r.due_date);
    if (daysLeft < 0) return;
    var sent = toArray_(r.sent_log).map(Number);
    var pending = offsets.filter(function (o) { return o >= daysLeft && sent.indexOf(o) === -1; });
    if (!pending.length) return;
    pending.sort(function (a, b) { return a - b; });
    out.push({ reminder: r, offset: pending[0], daysLeft: daysLeft, markOffsets: pending });
  });
  out.sort(function (a, b) { return a.daysLeft - b.daysLeft; });
  return out;
}

/**
 * 自動削除の対象（userId の配列）。last_active_at（なければ created_at）が days 日以上前で、
 * かつ期限が今日以降の active な reminder を持たないユーザー。
 */
function selectPurgeTargets(users, reminders, todayStr, days) {
  var hasUpcoming = {};
  (reminders || []).forEach(function (r) {
    if (r && r.status === 'active' && isValidDateStr(r.due_date) && r.due_date >= todayStr) hasUpcoming[r.line_user_id] = true;
  });
  return (users || []).filter(function (u) {
    var d = String(u.last_active_at || u.created_at || '').slice(0, 10);
    return isValidDateStr(d) && daysBetween(d, todayStr) >= days && !hasUpcoming[u.line_user_id];
  }).map(function (u) { return u.line_user_id; });
}

function offsetText_(offset) {
  return offset === 0 ? '今日が期限です' : 'あと' + offset + '日';
}

/** 通知文（1通分の文字列） */
function formatDigest(items, todayStr) {
  var lines = ['【期限のお知らせ】' + formatJpDate(todayStr), ''];
  (items || []).forEach(function (it) {
    var r = it.reminder;
    var left = it.daysLeft != null ? it.daysLeft : it.offset;
    var when = r.type === 'return_start' && left === 0
      ? '今日からお得に返却できます'
      : offsetText_(left);
    lines.push('■' + r.label);
    lines.push('　' + formatJpDate(r.due_date) + '　' + when);
  });
  lines.push('');
  lines.push('一覧は『一覧』と送信してください。');
  lines.push('※情報は変わることがあります。必ず公式サイトで確認してください。');
  return lines.join('\n');
}

/** 『一覧』への返信文。期限が今日以降の active なものを近い順に並べる */
function formatList(reminders, todayStr) {
  var list = (reminders || []).filter(function (r) {
    return r && r.status === 'active' && isValidDateStr(r.due_date) && r.due_date >= todayStr;
  }).sort(function (a, b) {
    return a.due_date < b.due_date ? -1 : a.due_date > b.due_date ? 1 : 0;
  });
  if (!list.length) return '登録されている期限はありません。';
  var lines = ['【登録中の期限】'];
  list.forEach(function (r) {
    lines.push('・' + formatJpDate(r.due_date) + '　' + r.label + '（' + offsetText_(daysBetween(todayStr, r.due_date)) + '）');
  });
  lines.push('');
  lines.push('※情報は変わることがあります。必ず公式サイトで確認してください。');
  return lines.join('\n');
}

/**
 * LINE のテキストメッセージ用に分割する（1吹き出し maxLen 字以内、最大 maxParts 個）。
 * 改行の位置で切れるところは改行で切る。超えた分は切り捨てて末尾に「…」を付ける。
 */
function splitForLine(text, maxLen, maxParts) {
  maxLen = maxLen || 5000;
  maxParts = maxParts || 5;
  var parts = [];
  var rest = String(text);
  while (rest.length > 0 && parts.length < maxParts) {
    if (rest.length <= maxLen) {
      parts.push(rest);
      rest = '';
      break;
    }
    var cut = rest.lastIndexOf('\n', maxLen);
    if (cut <= 0) cut = maxLen;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n/, '');
  }
  if (rest.length > 0) {
    var last = parts[parts.length - 1];
    parts[parts.length - 1] = (last.length >= maxLen ? last.slice(0, maxLen - 1) : last) + '…';
  }
  return parts;
}

/** plans.json の中から、checked_at が days 日以上前の版を列挙する */
function findStaleVersions(plans, todayStr, days) {
  var out = [];
  ((plans && plans.programs) || []).forEach(function (p) {
    (p.versions || []).forEach(function (v) {
      if (!isValidDateStr(v.checked_at) || daysBetween(v.checked_at, todayStr) >= days) {
        out.push({ code: p.code, name: p.name, version: v.version, checked_at: v.checked_at || null });
      }
    });
  });
  return out;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    pad2: pad2, isValidDateStr: isValidDateStr, isValidYm: isValidYm, isLeapYear: isLeapYear,
    daysInMonth: daysInMonth, daysBetween: daysBetween, addDays: addDays, addMonthsYm: addMonthsYm,
    lastDayOfMonth: lastDayOfMonth, firstDayOfMonth: firstDayOfMonth, formatJpDate: formatJpDate,
    monthIndexToYm: monthIndexToYm, findVersion: findVersion, buildProgramReminders: buildProgramReminders,
    buildOptionReminder: buildOptionReminder, buildDiscountReminder: buildDiscountReminder,
    buildCustomReminder: buildCustomReminder, selectDueToday: selectDueToday, formatDigest: formatDigest,
    formatList: formatList, selectPurgeTargets: selectPurgeTargets, splitForLine: splitForLine, findStaleVersions: findStaleVersions
  };
}
