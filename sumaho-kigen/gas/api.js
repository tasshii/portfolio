/**
 * api.js — LIFF 向け API。
 * 返り値は {ok: true, data} または {ok: false, error}。userId は必ず IDトークンの検証結果（sub）を使う。
 */

var API_MAX_REMINDERS_PER_USER = 100;
var API_MAX_LABEL_LENGTH = 100;

function apiError_(code) {
  var e = new Error(code);
  e.apiCode = code;
  return e;
}

function handleApi(body) {
  try {
    if (!body || typeof body !== 'object' || typeof body.action !== 'string') throw apiError_('BAD_REQUEST');
    if (!Object.prototype.hasOwnProperty.call(API_HANDLERS, body.action)) throw apiError_('UNKNOWN_ACTION');
    var handler = API_HANDLERS[body.action];
    var userId = verifyIdToken(body.idToken);
    if (!userId) throw apiError_('INVALID_TOKEN');
    upsertUser(userId);
    return { ok: true, data: handler(userId, body) };
  } catch (err) {
    if (err && err.apiCode) return { ok: false, error: err.apiCode };
    console.error('api error: action=' + (body && body.action) + ' ' + (err && err.stack ? err.stack : err));
    return { ok: false, error: 'SERVER_ERROR' };
  }
}

function cleanText_(v) {
  if (typeof v !== 'string') throw apiError_('BAD_REQUEST');
  var s = v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (!s || s.length > API_MAX_LABEL_LENGTH) throw apiError_('BAD_REQUEST');
  return s;
}

function requireDate_(v) {
  if (!isValidDateStr(v)) throw apiError_('BAD_REQUEST');
  return v;
}

/**
 * 友だち（ブロックしていない）であることを確かめる。404 なら NOT_FRIEND。
 * 「データがある人は必ず友だち」を保つため、保存する action（addContract / addReminder）の前に呼ぶ。
 */
function requireFriend_(userId) {
  var status = getProfileStatus(userId);
  if (status === 404) throw apiError_('NOT_FRIEND');
  if (status !== 200) throw new Error('profile check failed: HTTP ' + status);
}

function sortByDue_(list) {
  return list.sort(function (a, b) { return a.due_date < b.due_date ? -1 : a.due_date > b.due_date ? 1 : 0; });
}

function isBlank_(v) {
  return v === undefined || v === null || v === '';
}

/**
 * input_base: confirmed_dates のプログラム（例：ワイモバイル 新トクするサポート（A））の登録。
 * startDate（契約画面で確認した特典の受付開始日）は必須、applyDate（返却の申込日）と purchaseDate は任意。
 * 版は pickVersion(program, purchaseDate || startDate, body.version) で決める。
 */
function addConfirmedContract_(userId, program, body) {
  if (isBlank_(body.startDate)) throw apiError_('NEED_CONFIRMED_DATE');
  var startDate = requireDate_(body.startDate);
  var applyDate = '';
  if (!isBlank_(body.applyDate)) {
    applyDate = requireDate_(body.applyDate);
    if (applyDate < startDate) throw apiError_('BAD_REQUEST');
  }
  var purchaseDate = '';
  if (!isBlank_(body.purchaseDate)) {
    purchaseDate = requireDate_(body.purchaseDate);
    if (purchaseDate > todayJst_()) throw apiError_('BAD_REQUEST');
  }
  if (purchaseDate && startDate < purchaseDate) throw apiError_('BAD_REQUEST');
  var versionCode = typeof body.version === 'string' && body.version ? body.version : null;
  var versionBase = purchaseDate || startDate;
  if (!versionCode && findVersionCandidates(program, versionBase).length > 1) throw apiError_('NEED_VERSION');
  var version = pickVersion(program, versionBase, versionCode);
  if (!version) throw apiError_(versionCode ? 'NEED_VERSION' : 'NO_VERSION');
  var reminders = buildConfirmedReminders(program, { startDate: startDate, applyDate: applyDate }, version.version);
  if (!reminders.length) throw apiError_('BAD_REQUEST');
  // UrlFetch（友だち確認）はロックの外で先に済ませる
  requireFriend_(userId);
  // 「同じ端末を探す」から「書き込む」までを1つのロックの中で行う（二重送信で2件できないように）
  return withLock_(function () {
    // 同じ端末（同じプログラム・同じ受付開始日。購入日が両方あって違えば別の端末）の登録があれば、新しい契約は作らない。
    // 申込日があれば setApplyDate と同じ処理をし、なければ既存の登録をそのまま返す。
    var same = findSameConfirmedContract(listContracts(userId), listReminders(userId), program.code, startDate, purchaseDate);
    if (same) {
      var merged = applyDate
        ? applyDateToContractLocked_(userId, same.contract_id, applyDate)
        : { contract: same, reminders: contractReminders_(userId, same.contract_id) };
      merged.merged = true;
      return merged;
    }
    if (countReminders(userId) + reminders.length > API_MAX_REMINDERS_PER_USER) throw apiError_('LIMIT_EXCEEDED');
    return addContractWithReminders(userId, {
      carrier: program.carrier,
      program_code: program.code,
      version: version.version,
      purchase_date: purchaseDate
    }, reminders);
  });
}

/** その契約に紐づく、本人の reminders（期限の近い順） */
function contractReminders_(userId, contractId) {
  return sortByDue_(listReminders(userId).filter(function (r) { return r.contract_id === contractId; }));
}

/**
 * confirmed_dates の契約に申込日を入れる（回収・査定完了期限を追加・更新する）。
 * 本人の契約でない・confirmed_dates のプログラムでない・受付開始日の reminder がない → NOT_FOUND。
 * 申込日が不正・受付開始日より前 → BAD_REQUEST。返り値は {contract, reminders}。
 * 呼び出し側で requireFriend_ を済ませ、withLock_ の中で呼ぶこと（読んでから書くまでを排他するため）。
 */
function applyDateToContractLocked_(userId, contractId, applyDate) {
  var contract = null;
  listContracts(userId).forEach(function (c) { if (c.contract_id === contractId) contract = c; });
  if (!contract) throw apiError_('NOT_FOUND');
  var program = findProgram_(loadPlans_(), contract.program_code);
  if (!program || isManualOnly(program) || programInputBase(program) !== 'confirmed_dates') throw apiError_('NOT_FOUND');
  var mine = contractReminders_(userId, contractId);
  var start = null;
  var existing = null;
  mine.forEach(function (r) {
    if (r.type === 'return_start' && !start) start = r;
    if (r.type === 'return_collection' && !existing) existing = r;
  });
  if (!start) throw apiError_('NOT_FOUND');
  if (!isValidDateStr(applyDate) || applyDate < start.due_date) throw apiError_('BAD_REQUEST');
  var versionCode = (program.versions || []).some(function (v) { return v.version === contract.version; }) ? contract.version : null;
  var plan = planApplyDate(program, start.due_date, applyDate, existing, versionCode);
  if (plan.action === 'add') {
    if (countReminders(userId) + 1 > API_MAX_REMINDERS_PER_USER) throw apiError_('LIMIT_EXCEEDED');
    addReminderRow(userId, plan.fields, contractId);
  } else if (plan.action === 'update') {
    updateReminderFields(userId, existing.reminder_id, plan.fields);
  }
  return { contract: contract, reminders: contractReminders_(userId, contractId) };
}

var API_HANDLERS = {
  getState: function (userId) {
    var u = getUser(userId);
    return {
      notifyEnabled: u ? u.notify_enabled : true,
      contracts: listContracts(userId),
      reminders: sortByDue_(listReminders(userId))
    };
  },

  addContract: function (userId, body) {
    if (typeof body.carrier !== 'string' || typeof body.programCode !== 'string') throw apiError_('BAD_REQUEST');
    var program = findProgram_(loadPlans_(), body.programCode);
    if (!program || program.carrier !== body.carrier) throw apiError_('NO_PROGRAM');
    // 計算しないプログラム（例：UQ かえトク（旧））は、確認した日付の自由入力（addReminder custom）で登録してもらう
    if (isManualOnly(program)) throw apiError_('MANUAL_ONLY');
    if (programInputBase(program) === 'confirmed_dates') return addConfirmedContract_(userId, program, body);
    // 期限計算の基準：加入年月（input_base: join_ym。契約画面で確認した YYYY-MM）か、購入日（YYYY-MM-DD）。
    // 加入年月が必要なプログラムに購入日を送っても推定では計算しない（NEED_JOIN_YM）。
    var purchaseDate;
    if (programInputBase(program) === 'join_ym') {
      if (!isValidYm(body.joinYm)) throw apiError_('NEED_JOIN_YM');
      purchaseDate = body.joinYm;
      if (purchaseDate > todayJst_().slice(0, 7)) throw apiError_('BAD_REQUEST');
    } else {
      purchaseDate = requireDate_(body.purchaseDate);
      if (purchaseDate > todayJst_()) throw apiError_('BAD_REQUEST');
    }
    // その月・その日に当てはまる版が2つ以上ある（月の途中で条件が切り替わる）ときは、推定で選ばず、
    // 画面で選んでもらった版（body.version）を必須にする。
    var candidates = findVersionCandidates(program, purchaseDate);
    if (!candidates.length) throw apiError_('NO_VERSION');
    var versionCode = null;
    if (candidates.length > 1) {
      if (typeof body.version !== 'string' || !body.version) throw apiError_('NEED_VERSION');
      versionCode = body.version;
    }
    var version = pickVersion(program, purchaseDate, versionCode);
    if (!version) throw apiError_('NEED_VERSION');
    var reminders = buildProgramReminders(program, purchaseDate, versionCode);
    requireFriend_(userId);
    if (countReminders(userId) + reminders.length > API_MAX_REMINDERS_PER_USER) throw apiError_('LIMIT_EXCEEDED');
    return addContractWithReminders(userId, {
      carrier: program.carrier,
      program_code: program.code,
      version: version.version,
      purchase_date: purchaseDate
    }, reminders);
  },

  addReminder: function (userId, body) {
    var r;
    if (body.kind === 'option') {
      r = buildOptionReminder({ name: cleanText_(body.name), freeUntil: requireDate_(body.freeUntil) });
    } else if (body.kind === 'discount') {
      if (!isValidYm(body.endYm)) throw apiError_('BAD_REQUEST');
      r = buildDiscountReminder({ name: cleanText_(body.name), endYm: body.endYm });
    } else if (body.kind === 'custom') {
      r = buildCustomReminder({ label: cleanText_(body.label), dueDate: requireDate_(body.dueDate) });
    } else {
      throw apiError_('BAD_REQUEST');
    }
    requireFriend_(userId);
    if (countReminders(userId) + 1 > API_MAX_REMINDERS_PER_USER) throw apiError_('LIMIT_EXCEEDED');
    return { reminder: addReminderRow(userId, r) };
  },

  setApplyDate: function (userId, body) {
    if (typeof body.contractId !== 'string' || !body.contractId) throw apiError_('BAD_REQUEST');
    // UrlFetch（友だち確認）はロックの外で先に済ませ、探してから書くまでを1つのロックの中で行う
    requireFriend_(userId);
    return withLock_(function () {
      return applyDateToContractLocked_(userId, body.contractId, body.applyDate);
    });
  },

  deleteContract: function (userId, body) {
    if (typeof body.contractId !== 'string' || !body.contractId) throw apiError_('BAD_REQUEST');
    deleteContractData(userId, body.contractId);
    return {};
  },

  deleteReminder: function (userId, body) {
    if (typeof body.reminderId !== 'string' || !body.reminderId) throw apiError_('BAD_REQUEST');
    deleteReminderData(userId, body.reminderId);
    return {};
  },

  setNotify: function (userId, body) {
    if (typeof body.enabled !== 'boolean') throw apiError_('BAD_REQUEST');
    setNotifyEnabled(userId, body.enabled);
    return {};
  },

  deleteAll: function (userId) {
    deleteUserData(userId);
    return {};
  }
};
