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
 * プログラムが期限計算の基準として何を受け取るか。
 * 'join_ym'：加入年月（YYYY-MM。My docomo などの契約画面で確認した値）。
 * 'confirmed_dates'：契約画面で確認した日付（受付開始日・申込日）。buildConfirmedReminders で計算する。
 * 'purchase_date'（既定）：購入日＝加入日（YYYY-MM-DD）。
 */
function programInputBase(program) {
  var b = program && program.input_base;
  return b === 'join_ym' || b === 'confirmed_dates' ? b : 'purchase_date';
}

/** 計算を行わず、確認した日付の手入力（custom）だけを案内するプログラムか */
function isManualOnly(program) {
  return !!(program && program.manual_only === true);
}

/** 基準値がそのプログラムの入力形式に合っているか */
function isValidProgramBase(program, base) {
  return programInputBase(program) === 'join_ym' ? isValidYm(base) : isValidDateStr(base);
}

/**
 * 基準値に当てはまる version の候補（effective_from が新しい順）。
 * 日付（YYYY-MM-DD）なら effective_from ≦ 日付 ≦ effective_to。
 * 年月（YYYY-MM）なら、その月と適用期間が1日でも重なる版（月の途中で切り替わる場合は複数になる）。
 */
function findVersionCandidates(program, base) {
  if (!program || !Array.isArray(program.versions)) return [];
  var isYm = isValidYm(base);
  if (!isYm && !isValidDateStr(base)) return [];
  var out = [];
  for (var i = 0; i < program.versions.length; i++) {
    var v = program.versions[i];
    if (!v || !v.effective_from) continue;
    if (isYm) {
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

/**
 * 基準値（加入日 YYYY-MM-DD、または加入年月 YYYY-MM）に当てはまる version を返す。
 * 複数当てはまる場合は effective_from が最も新しいもの。なければ null。
 */
function findVersion(program, base) {
  return findVersionCandidates(program, base)[0] || null;
}

/**
 * 版を決める。versionCode があれば、基準値の候補の中からその版を選ぶ（候補にない版なら null）。
 * なければ effective_from が最も新しい候補（findVersion と同じ）。
 * 年月で計算する月に版の切り替えがあるとき（候補が2つ以上）、画面で選んでもらった版を渡すために使う。
 */
function pickVersion(program, base, versionCode) {
  var cands = findVersionCandidates(program, base);
  if (versionCode == null || versionCode === '') return cands[0] || null;
  for (var i = 0; i < cands.length; i++) if (cands[i].version === versionCode) return cands[i];
  return null;
}

// 郵送の期限の書き方（label の末尾に付ける文）。公式の書き方に合わせ、公式が言い切っていないことは言い切らない。
// - next_month_end：申込の翌月末までに到着（必着）
// - next_month_end_assessed：申込の翌月末までに回収と査定が完了（届くだけでは足りない。日付は next_month_end と同じ）
// - next_month_15：申込の翌月15日までに返送（公式は「ご返送ください」とだけ書き、必着かどうかは書いていない）
// - next_month_25：申込の翌月25日まで（発送か到着かは公式に書いていない。早めに送るよう案内する）。店頭に持ち込む場合は申込の翌月末まで
var LOGIC_SHIPPING_NOTES = {
  next_month_end: '（郵送は申込の翌月末必着）',
  next_month_end_assessed: '（申込の翌月末までに回収・査定完了が必要）',
  next_month_15: '（郵送は申込の翌月15日までに返送）',
  next_month_25: '（郵送は申込の翌月25日まで。届くまでの日数を見込んで早めに。店頭は申込の翌月末まで）'
};

// separate_item のときの別項目（type: return_shipping）の名前。{ym} は申込月（YYYY年M月）
var LOGIC_SHIPPING_ITEMS = {
  next_month_end: { head: '郵送返却の到着期限', tail: '' },
  next_month_end_assessed: { head: '回収・査定の完了期限', tail: '' },
  next_month_15: { head: '郵送返却の返送期限', tail: '' },
  next_month_25: { head: '郵送返却の期限', tail: '。早めに発送。店頭は申込の翌月末まで' }
};

/** return_shipping の label（prefix は「{program}：」）。arrival が不明なら null */
function shippingItemLabel(prefix, applyYm, arrival) {
  var item = LOGIC_SHIPPING_ITEMS[arrival];
  if (!item) return null;
  return prefix + item.head + '（' + formatJpYm(applyYm) + 'に返却を申し込んだ場合' + item.tail + '）';
}

/** 'YYYY-MM-DD' → '2028年1月15日' */
function formatJpYmd(dateStr) {
  return Number(dateStr.slice(0, 4)) + '年' + Number(dateStr.slice(5, 7)) + '月' + Number(dateStr.slice(8, 10)) + '日';
}

/** 'YYYY-MM' → '2026年12月' */
function formatJpYm(ym) {
  return Number(ym.slice(0, 4)) + '年' + Number(ym.slice(5, 7)) + '月';
}

/**
 * 申込月に返却を申し込んだときの郵送の期限（YYYY-MM-DD）。arrival が不明なら null。
 * next_month_end → 翌月末（到着）、next_month_end_assessed → 翌月末（回収・査定の完了）、next_month_15 → 翌月15日（返送）、
 * next_month_25 → 翌月25日（発送か到着かは公式に書いていない。早めに送るよう案内する）。
 */
function shippingArrivalDate(applyYm, arrival) {
  if (arrival === 'next_month_end' || arrival === 'next_month_end_assessed') return lastDayOfMonth(addMonthsYm(applyYm, 1));
  if (arrival === 'next_month_15') return addMonthsYm(applyYm, 1) + '-15';
  if (arrival === 'next_month_25') return addMonthsYm(applyYm, 1) + '-25';
  return null;
}

/**
 * 端末プログラムの reminder（id なし）を作る。版が見つからない・基準値の形式が違うときは空配列。
 * base は programInputBase(program) に従う（加入年月 YYYY-MM か、購入日 YYYY-MM-DD）。
 * - to_month があり kind が 'milestone' のウィンドウ：type: return_milestone。
 *   その月の末日を due_date にし、label に「{n}か月目（YYYY年M月）」を入れる。返却手続きの最終期限とは書かない。
 * - それ以外で to_month があるウィンドウ：type: return（from_month もあれば to_month を優先）。
 * - from_month だけのウィンドウ：type: return_start。show_month があれば label を「{n}か月目（YYYY年M月）＝{window.label}」にする。
 *   window.start_text があれば reminder の start_text に入れる（開始の当日の通知文。formatDigest）。
 * - kind が 'estimate_only' のウィンドウはスキップする（表示専用。estimateWindows で扱う）。
 * - manual_only のプログラムと input_base: confirmed_dates のプログラムは空配列（後者は buildConfirmedReminders）。
 * - version.shipping.separate_item が true なら、郵送の条件を label の末尾に付けず、
 *   「その月に申し込んだ場合の郵送の期限」を type: return_shipping の別項目にする
 *   （名前は arrival で変わる：到着期限／回収・査定の完了期限／返送期限／郵送返却の期限。shippingItemLabel）。
 *   false なら従来どおり、return のときだけ label の末尾に郵送の条件（LOGIC_SHIPPING_NOTES）を付ける。
 */
function buildProgramReminders(program, base, versionCode) {
  // 計算しないプログラム（manual_only）と、確認した日付から作るプログラム（confirmed_dates）は対象外
  if (isManualOnly(program) || programInputBase(program) === 'confirmed_dates') return [];
  if (!isValidProgramBase(program, base)) return [];
  var version = pickVersion(program, base, versionCode);
  if (!version) return [];
  var baseYm = base.slice(0, 7);
  var arrival = version.shipping && version.shipping.arrival;
  var separateShipping = !!(version.shipping && version.shipping.separate_item);
  var out = [];
  var windows = version.windows || [];
  for (var i = 0; i < windows.length; i++) {
    var w = windows[i];
    var prefix = (program.label_name || program.name) + '：';
    if (w.kind === 'estimate_only') continue; // 表示専用の目安（estimateWindows）。保存も通知もしない
    if (w.to_month != null) {
      var ym = monthIndexToYm(baseYm, w.to_month, version.anchor);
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
          label: prefix + w.label + (separateShipping ? '' : (LOGIC_SHIPPING_NOTES[arrival] || '')),
          due_date: lastDayOfMonth(ym),
          notify_offsets: [30, 7, 0]
        });
      }
      var arrivalDate = separateShipping ? shippingArrivalDate(ym, arrival) : null;
      if (arrivalDate) {
        out.push({
          type: 'return_shipping',
          label: shippingItemLabel(prefix, ym, arrival),
          due_date: arrivalDate,
          notify_offsets: [7, 0]
        });
      }
    } else if (w.from_month != null) {
      var startYm = monthIndexToYm(baseYm, w.from_month, version.anchor);
      var start = {
        type: 'return_start',
        label: w.show_month
          ? prefix + w.from_month + 'か月目（' + formatJpYm(startYm) + '）＝' + w.label
          : prefix + w.label,
        due_date: firstDayOfMonth(startYm),
        notify_offsets: [0]
      };
      // 開始の当日の知らせの文を窓ごとに変えたいとき（例：タイプによって使える月が違う）。なければ formatDigest の共通の文
      if (w.start_text) start.start_text = String(w.start_text);
      out.push(start);
    }
  }
  return out;
}

/**
 * kind: "estimate_only" のウィンドウの目安を [{label, n, ym}] で返す（表示専用。保存・通知はしない）。
 * purchaseDate は購入日（YYYY-MM-DD）。n は from_month（なければ to_month）。
 */
function estimateWindows(program, purchaseDate, versionCode) {
  if (isManualOnly(program) || !isValidDateStr(purchaseDate)) return [];
  var version = pickVersion(program, purchaseDate, versionCode);
  if (!version) return [];
  var out = [];
  (version.windows || []).forEach(function (w) {
    if (w.kind !== 'estimate_only') return;
    var n = w.from_month != null ? w.from_month : w.to_month;
    if (n == null) return;
    out.push({ label: w.label, n: n, ym: monthIndexToYm(purchaseDate.slice(0, 7), n, version.anchor) });
  });
  return out;
}

/** confirmed_dates のプログラムで使う版。versionCode があればその版、なければ基準日に当てはまる版 */
function confirmedVersion_(program, baseDate, versionCode) {
  var vs = (program && program.versions) || [];
  if (versionCode != null && versionCode !== '') {
    for (var i = 0; i < vs.length; i++) if (vs[i] && vs[i].version === versionCode) return vs[i];
    return null;
  }
  return findVersion(program, baseDate);
}

/**
 * 契約画面で確認した日付から reminder を作る（input_base: confirmed_dates のプログラムだけ）。
 * - startDate（必須）：特典の受付開始日 → type: return_start
 * - applyDate（任意）：返却を申し込む日 → type: return_collection（申込月の翌月末＝confirmed.apply_arrival）
 * startDate が不正、applyDate が不正または startDate より前、対象外のプログラムなら空配列。
 */
function buildConfirmedReminders(program, dates, versionCode) {
  if (isManualOnly(program) || programInputBase(program) !== 'confirmed_dates') return [];
  var startDate = dates && dates.startDate;
  var applyDate = dates && dates.applyDate;
  if (!isValidDateStr(startDate)) return [];
  var hasApply = applyDate != null && applyDate !== '';
  if (hasApply && (!isValidDateStr(applyDate) || applyDate < startDate)) return [];
  var version = confirmedVersion_(program, startDate, versionCode);
  var confirmed = (version && version.confirmed) || program.confirmed;
  if (!confirmed || !confirmed.start_label) return [];
  var prefix = (program.label_name || program.name) + '：';
  var out = [{
    type: 'return_start',
    label: prefix + confirmed.start_label,
    due_date: startDate,
    notify_offsets: [7, 0]
  }];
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

/**
 * 同じ端末の confirmed_dates の登録を探す（同じユーザーの contracts / reminders を渡す）。
 * 「同じ端末」＝同じ program_code で、その contract の return_start の due_date が同じ受付開始日。
 * ただし purchaseDate と既存の contract.purchase_date がどちらも空でなく、違う場合は別の端末として扱う
 * （どちらかが空なら合流する）。複数あれば created_at が最も古いもの。なければ null。
 */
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

/**
 * 申込日を入れたときの回収・査定完了期限の扱いを決める（buildConfirmedReminders と同じ規則で中身を作る）。
 * 返り値 {action, fields}：
 * - existingCollection がなければ 'add'（fields は新しい reminder の内容）
 * - label と due_date が同じなら 'none'（sent_log を消さない）
 * - 違えば 'update'（fields に sent_log: [] と status: 'active' を含める）
 * 回収・査定完了期限を作れない（日付が不正・対象外のプログラムなど）ときは {action: 'none', fields: null}。
 */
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
    var when;
    // 開始の当日：窓に start_text があればそれ（全員に当てはまるとは限らない開始）、なければ共通の文
    if (r.type === 'return_start' && left === 0) when = r.start_text || '今日からお得に返却できます';
    else if (r.type === 'return_milestone') when = left === 0 ? '今日がこの月の最終日です' : 'この月の終わりまであと' + left + '日';
    else when = offsetText_(left);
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
    var left = daysBetween(todayStr, r.due_date);
    // 開始の日は期限ではないので「あとN日」と書かない。目安の月も期限とは書かない
    var t = r.type === 'return_start' ? (left === 0 ? '今日から' : left + '日後から')
      : r.type === 'return_milestone' ? '目安'
      : offsetText_(left);
    lines.push('・' + formatJpDate(r.due_date) + '　' + r.label + '（' + t + '）');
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

// ---------- 毎日の通知の実行管理 ----------

var NOTIFY_MAX_RUNS_PER_DAY = 4;          // 最初の1回＋やり直し3回まで
var NOTIFY_RUN_LEASE_MS = 7 * 60 * 1000;  // 実行中の印の有効時間（GAS の実行は最長6分）

/**
 * 今日の通知を動かすかどうかを決める。state は Script Properties に保存している JSON（なければ null）。
 * 返り値 {run, reason, state}。run が true のときの state は、実行中の印を付けた新しい状態。
 * - 日付が変わっていれば、今日の1回目として動かす
 * - 今日の分が終わっていれば動かさない（done）
 * - 別の実行が動いている最中なら動かさない（running）
 * - 今日の実行回数が上限に達していれば動かさない（max_runs）
 */
function planNotifyRun(state, todayStr, nowMs, maxRuns) {
  var max = maxRuns || NOTIFY_MAX_RUNS_PER_DAY;
  if (!state || state.date !== todayStr) {
    return { run: true, reason: 'first', state: { date: todayStr, runs: 1, done: false, side_done: false, backup_done: false, running_since: nowMs } };
  }
  if (state.done) return { run: false, reason: 'done', state: state };
  if (state.running_since && nowMs - state.running_since < NOTIFY_RUN_LEASE_MS) return { run: false, reason: 'running', state: state };
  if ((state.runs || 0) >= max) return { run: false, reason: 'max_runs', state: state };
  var next = JSON.parse(JSON.stringify(state));
  next.runs = (state.runs || 0) + 1;
  next.running_since = nowMs;
  return { run: true, reason: 'resume', state: next };
}

/**
 * 1回の実行が終わったあとの状態と、やり直しの要否を決める。
 * result: {failed: 送れなかった人数, timedOut: 時間切れで途中でやめたか, sideDone: 月初の確認・自動削除が済んだか}
 * 返り値 {state, resumeAfterMs}。resumeAfterMs が null ならやり直さない。
 * 時間切れは1分後、送信の失敗は30分後にやり直す（同じ日のうちに。期限当日の通知を取りこぼさないため）。
 */
function finishNotifyRun(state, result, maxRuns) {
  var max = maxRuns || NOTIFY_MAX_RUNS_PER_DAY;
  var next = JSON.parse(JSON.stringify(state));
  next.running_since = 0;
  next.failed = result.failed || 0;
  if (result.sideDone) next.side_done = true;
  next.done = !result.timedOut && !next.failed && !!next.side_done;
  var resumeAfterMs = null;
  if (!next.done && (next.runs || 0) < max) resumeAfterMs = result.timedOut ? 60 * 1000 : 30 * 60 * 1000;
  return { state: next, resumeAfterMs: resumeAfterMs };
}

/**
 * LINE の X-Line-Retry-Key 用の UUID を、SHA-256 などのバイト列（-128〜127 の数の配列でもよい）から作る。
 * 同じ人・同じ日・同じ内容なら同じキーになるので、やり直しで同じ通知が二重に届かない
 * （LINE は同じキーの2回目を 409 で断る）。
 */
function retryKeyFromBytes(bytes) {
  var hex = (bytes || []).slice(0, 16).map(function (b) {
    var v = (Number(b) + 256) % 256;
    return (v < 16 ? '0' : '') + v.toString(16);
  }).join('');
  while (hex.length < 32) hex += '0';
  // UUID v4 の形にする（version と variant のビットを合わせる）
  var variant = ((parseInt(hex.charAt(16), 16) & 0x3) | 0x8).toString(16);
  return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-4' + hex.slice(13, 16) + '-' + variant + hex.slice(17, 20) + '-' + hex.slice(20, 32);
}

/** 通知の重複防止キーの元になる文字列（人・日付・送る reminder と offset） */
function notifyIdentity(userId, todayStr, items) {
  var parts = (items || []).map(function (it) {
    return it.reminder.reminder_id + ':' + (it.markOffsets || [it.offset]).slice().sort(function (a, b) { return a - b; }).join(',');
  }).sort();
  return userId + '|' + todayStr + '|' + parts.join(';');
}

/**
 * IDトークンの payload を手元で確かめる（署名は見ないので、本物かどうかは LINE の verify API で確かめる）。
 * 宛先（aud）が LIFF のチャネル、発行元（iss）が LINE、期限（exp）が切れていない、sub が LINE の userId の形。
 */
function precheckIdToken(payload, clientId, nowMs) {
  if (!payload || typeof payload !== 'object') return false;
  if (String(payload.aud) !== String(clientId)) return false;
  if (payload.iss !== 'https://access.line.me') return false;
  var exp = Number(payload.exp);
  if (!isFinite(exp) || exp * 1000 <= nowMs) return false;
  return typeof payload.sub === 'string' && /^U[0-9a-f]{32}$/.test(payload.sub);
}

/** バックアップの置き場所（0〜2）。日ごとに順番に上書きするので、直近3日分が残る */
var BACKUP_SLOTS = 3;
function backupSlot(todayStr) {
  return dateToDayNumber_(todayStr) % BACKUP_SLOTS;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    pad2: pad2, isValidDateStr: isValidDateStr, isValidYm: isValidYm, isLeapYear: isLeapYear,
    daysInMonth: daysInMonth, daysBetween: daysBetween, addDays: addDays, addMonthsYm: addMonthsYm,
    lastDayOfMonth: lastDayOfMonth, firstDayOfMonth: firstDayOfMonth, formatJpDate: formatJpDate,
    monthIndexToYm: monthIndexToYm, findVersion: findVersion, findVersionCandidates: findVersionCandidates, pickVersion: pickVersion,
    programInputBase: programInputBase, isManualOnly: isManualOnly, isValidProgramBase: isValidProgramBase, formatJpYm: formatJpYm,
    formatJpYmd: formatJpYmd, estimateWindows: estimateWindows, buildConfirmedReminders: buildConfirmedReminders,
    findSameConfirmedContract: findSameConfirmedContract, planApplyDate: planApplyDate,
    shippingArrivalDate: shippingArrivalDate, shippingItemLabel: shippingItemLabel, buildProgramReminders: buildProgramReminders,
    buildOptionReminder: buildOptionReminder, buildDiscountReminder: buildDiscountReminder,
    buildCustomReminder: buildCustomReminder, selectDueToday: selectDueToday, formatDigest: formatDigest,
    formatList: formatList, selectPurgeTargets: selectPurgeTargets, splitForLine: splitForLine, findStaleVersions: findStaleVersions,
    planNotifyRun: planNotifyRun, finishNotifyRun: finishNotifyRun, retryKeyFromBytes: retryKeyFromBytes,
    notifyIdentity: notifyIdentity, backupSlot: backupSlot, precheckIdToken: precheckIdToken
  };
}
