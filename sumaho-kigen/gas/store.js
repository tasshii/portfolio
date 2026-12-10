/**
 * store.js — スプレッドシートの読み書き。
 * 1行目はヘッダー。値はすべて文字列（書式「書式なしテキスト」）で保存する。
 * 書き込みは LockService.getScriptLock() で排他する。
 */

var STORE_SHEETS = {
  users: ['line_user_id', 'created_at', 'notify_enabled', 'last_active_at'],
  contracts: ['contract_id', 'line_user_id', 'carrier', 'program_code', 'version', 'purchase_date', 'created_at'],
  reminders: ['reminder_id', 'line_user_id', 'contract_id', 'type', 'label', 'due_date', 'notify_offsets', 'sent_log', 'status', 'created_at'],
  send_log: ['month', 'count']
};
var STORE_JSON_COLS = { notify_offsets: true, sent_log: true };
var STORE_TIMESTAMP_COLS = { created_at: true, last_active_at: true };
var storeLockDepth_ = 0;

// ---------- 低レベル ----------

/**
 * スクリプトロックの中で fn を実行する。再入可能：入れ子で呼ばれても、外側でだけ取得・解放する。
 * （api.js の「探してから書く」処理を1つのロックにまとめ、中で store の関数を呼んでもデッドロックしない）
 */
function withLock_(fn) {
  if (storeLockDepth_ > 0) return fn();
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  storeLockDepth_++;
  try {
    return fn();
  } finally {
    storeLockDepth_--;
    lock.releaseLock();
  }
}

/** シートを取得する。なければヘッダー付きで作る */
function ensureSheet_(name) {
  var cols = STORE_SHEETS[name];
  if (!cols) throw new Error('unknown sheet: ' + name);
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  var header = sh.getRange(1, 1, 1, cols.length).getValues()[0];
  var ok = cols.every(function (c, i) { return header[i] === c; });
  if (!ok) {
    sh.getRange(1, 1, 1, cols.length).setValues([cols]);
    sh.setFrozenRows(1);
  }
  // 日付が Date に自動変換されないよう、全列を書式なしテキストにする
  sh.getRange(1, 1, sh.getMaxRows(), cols.length).setNumberFormat('@');
  return sh;
}

var storeSheetCache_ = {};
function sheet_(name) {
  if (!storeSheetCache_[name]) {
    var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
    storeSheetCache_[name] = sh || ensureSheet_(name);
  }
  return storeSheetCache_[name];
}

function cellToValue_(col, v) {
  if (v instanceof Date) {
    if (col === 'month') return Utilities.formatDate(v, 'Asia/Tokyo', 'yyyy-MM');
    if (STORE_TIMESTAMP_COLS[col]) return Utilities.formatDate(v, 'Asia/Tokyo', "yyyy-MM-dd'T'HH:mm:ssXXX");
    return Utilities.formatDate(v, 'Asia/Tokyo', 'yyyy-MM-dd');
  }
  if (STORE_JSON_COLS[col]) {
    if (Array.isArray(v)) return v;
    try {
      var a = JSON.parse(String(v || '[]'));
      return Array.isArray(a) ? a : [];
    } catch (e) {
      return [];
    }
  }
  if (col === 'notify_enabled') return v === true || String(v).toLowerCase() === 'true';
  if (col === 'count') return Number(v) || 0;
  return v === null || v === undefined ? '' : String(v);
}

function valueToCell_(col, v) {
  if (STORE_JSON_COLS[col]) return JSON.stringify(v || []);
  if (v === true || v === false) return String(v);
  if (v === null || v === undefined) return '';
  return String(v);
}

function readAll_(name) {
  var cols = STORE_SHEETS[name];
  var sh = sheet_(name);
  var last = sh.getLastRow();
  if (last < 2) return [];
  var values = sh.getRange(2, 1, last - 1, cols.length).getValues();
  var out = [];
  for (var i = 0; i < values.length; i++) {
    if (values[i][0] === '' || values[i][0] === null) continue;
    var obj = { _row: i + 2 };
    for (var j = 0; j < cols.length; j++) obj[cols[j]] = cellToValue_(cols[j], values[i][j]);
    out.push(obj);
  }
  return out;
}

function toRow_(name, obj) {
  return STORE_SHEETS[name].map(function (c) { return valueToCell_(c, obj[c]); });
}

function appendAll_(name, objs) {
  if (!objs.length) return;
  var sh = sheet_(name);
  var cols = STORE_SHEETS[name];
  var start = sh.getLastRow() + 1;
  var range = sh.getRange(start, 1, objs.length, cols.length);
  range.setNumberFormat('@');
  range.setValues(objs.map(function (o) { return toRow_(name, o); }));
}

function updateRow_(name, obj) {
  var cols = STORE_SHEETS[name];
  sheet_(name).getRange(obj._row, 1, 1, cols.length).setValues([toRow_(name, obj)]);
}

/** shouldRemove が true を返した行を消す（残りを詰めて書き直す）。消した件数を返す */
function removeWhere_(name, shouldRemove) {
  var rows = readAll_(name);
  var keep = rows.filter(function (r) { return !shouldRemove(r); });
  var removed = rows.length - keep.length;
  if (!removed) return 0;
  var sh = sheet_(name);
  var cols = STORE_SHEETS[name];
  var last = sh.getLastRow();
  if (last > 1) sh.getRange(2, 1, last - 1, cols.length).clearContent();
  if (keep.length) {
    var range = sh.getRange(2, 1, keep.length, cols.length);
    range.setNumberFormat('@');
    range.setValues(keep.map(function (o) { return toRow_(name, o); }));
  }
  return removed;
}

function strip_(obj) {
  var o = {};
  Object.keys(obj).forEach(function (k) {
    if (k !== '_row' && k !== 'line_user_id') o[k] = obj[k];
  });
  return o;
}

// ---------- users ----------

function getUser(userId) {
  var rows = readAll_('users');
  for (var i = 0; i < rows.length; i++) if (rows[i].line_user_id === userId) return rows[i];
  return null;
}

function listUsers() {
  return readAll_('users');
}

/** users に upsert し、last_active_at を更新する */
function upsertUser(userId) {
  return withLock_(function () {
    var now = nowJst_();
    var u = getUser(userId);
    if (u) {
      u.last_active_at = now;
      updateRow_('users', u);
      return u;
    }
    u = { line_user_id: userId, created_at: now, notify_enabled: true, last_active_at: now };
    appendAll_('users', [u]);
    return u;
  });
}

/** 既存ユーザーの last_active_at だけを更新する（いなければ何もしない） */
function touchUser(userId) {
  return withLock_(function () {
    var u = getUser(userId);
    if (!u) return false;
    u.last_active_at = nowJst_();
    updateRow_('users', u);
    return true;
  });
}

function setNotifyEnabled(userId, enabled) {
  return withLock_(function () {
    var u = getUser(userId);
    if (!u) return false;
    u.notify_enabled = !!enabled;
    updateRow_('users', u);
    return true;
  });
}

// ---------- contracts / reminders ----------

function listContracts(userId) {
  return readAll_('contracts').filter(function (r) { return r.line_user_id === userId; }).map(strip_);
}

function listReminders(userId) {
  return readAll_('reminders').filter(function (r) { return r.line_user_id === userId; }).map(strip_);
}

/** 全ユーザーの reminders（通知用）。line_user_id を含む */
function listAllReminders() {
  return readAll_('reminders');
}

function countReminders(userId) {
  return readAll_('reminders').filter(function (r) { return r.line_user_id === userId; }).length;
}

function newReminderRow_(userId, contractId, r, now) {
  return {
    reminder_id: Utilities.getUuid(),
    line_user_id: userId,
    contract_id: contractId || '',
    type: r.type,
    label: r.label,
    due_date: r.due_date,
    notify_offsets: r.notify_offsets,
    sent_log: [],
    status: 'active',
    created_at: now
  };
}

/** 契約と、それに紐づく reminders を保存する */
function addContractWithReminders(userId, contract, reminders) {
  return withLock_(function () {
    var now = nowJst_();
    var c = {
      contract_id: Utilities.getUuid(),
      line_user_id: userId,
      carrier: contract.carrier,
      program_code: contract.program_code,
      version: contract.version,
      purchase_date: contract.purchase_date,
      created_at: now
    };
    var rows = reminders.map(function (r) { return newReminderRow_(userId, c.contract_id, r, now); });
    appendAll_('contracts', [c]);
    appendAll_('reminders', rows);
    return { contract: strip_(c), reminders: rows.map(strip_) };
  });
}

/** reminder を1件追加する。contractId（任意）を渡すと、その契約に紐づける */
function addReminderRow(userId, reminder, contractId) {
  return withLock_(function () {
    var row = newReminderRow_(userId, contractId || '', reminder, nowJst_());
    appendAll_('reminders', [row]);
    return strip_(row);
  });
}

var STORE_REMINDER_UPDATABLE = { type: true, label: true, due_date: true, notify_offsets: true, sent_log: true, status: true };

/**
 * reminder の一部の列を更新する。line_user_id と reminder_id が一致する行だけが対象。
 * 更新した reminder（line_user_id なし）を返す。見つからなければ null。
 */
function updateReminderFields(userId, reminderId, fields) {
  return withLock_(function () {
    var rows = readAll_('reminders');
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      if (r.line_user_id !== userId || r.reminder_id !== reminderId) continue;
      Object.keys(fields || {}).forEach(function (k) {
        if (STORE_REMINDER_UPDATABLE[k]) r[k] = fields[k];
      });
      updateRow_('reminders', r);
      return strip_(r);
    }
    return null;
  });
}

function deleteContractData(userId, contractId) {
  return withLock_(function () {
    var n = removeWhere_('contracts', function (r) { return r.line_user_id === userId && r.contract_id === contractId; });
    removeWhere_('reminders', function (r) { return r.line_user_id === userId && r.contract_id === contractId; });
    return n;
  });
}

function deleteReminderData(userId, reminderId) {
  return withLock_(function () {
    return removeWhere_('reminders', function (r) { return r.line_user_id === userId && r.reminder_id === reminderId; });
  });
}

/** users を含め、そのユーザーのデータをすべて削除する */
function deleteUserData(userId) {
  return withLock_(function () {
    removeWhere_('reminders', function (r) { return r.line_user_id === userId; });
    removeWhere_('contracts', function (r) { return r.line_user_id === userId; });
    removeWhere_('users', function (r) { return r.line_user_id === userId; });
  });
}

/** 指定の reminders の sent_log に offset を追記する。updates: [{reminder_id, offset}] */
function appendSentLog(updates) {
  if (!updates.length) return;
  withLock_(function () {
    var map = {};
    updates.forEach(function (u) { (map[u.reminder_id] = map[u.reminder_id] || []).push(u.offset); });
    readAll_('reminders').forEach(function (r) {
      var add = map[r.reminder_id];
      if (!add) return;
      add.forEach(function (o) { if (r.sent_log.indexOf(o) === -1) r.sent_log.push(o); });
      updateRow_('reminders', r);
    });
  });
}

/**
 * 1年使われていないユーザーを削除する（対象の決め方は logic.js の selectPurgeTargets）。
 * 削除した userId の配列を返す
 */
function purgeInactiveUsers(todayStr, days) {
  return withLock_(function () {
    var targets = selectPurgeTargets(listUsers(), listAllReminders(), todayStr, days);
    if (!targets.length) return [];
    var set = {};
    targets.forEach(function (id) { set[id] = true; });
    removeWhere_('reminders', function (r) { return set[r.line_user_id]; });
    removeWhere_('contracts', function (r) { return set[r.line_user_id]; });
    removeWhere_('users', function (r) { return set[r.line_user_id]; });
    return targets;
  });
}

// ---------- send_log ----------

function getSendCount(month) {
  var rows = readAll_('send_log');
  for (var i = 0; i < rows.length; i++) if (rows[i].month === month) return rows[i].count;
  return 0;
}

function addSendCount(month, n) {
  return withLock_(function () {
    var rows = readAll_('send_log');
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].month === month) {
        rows[i].count += n;
        updateRow_('send_log', rows[i]);
        return rows[i].count;
      }
    }
    appendAll_('send_log', [{ month: month, count: n }]);
    return n;
  });
}
