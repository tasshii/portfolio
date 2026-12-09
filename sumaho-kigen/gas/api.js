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
    var purchaseDate = requireDate_(body.purchaseDate);
    if (purchaseDate > todayJst_()) throw apiError_('BAD_REQUEST');
    var program = findProgram_(loadPlans_(), body.programCode);
    if (!program || program.carrier !== body.carrier) throw apiError_('NO_PROGRAM');
    var version = findVersion(program, purchaseDate);
    if (!version) throw apiError_('NO_VERSION');
    var reminders = buildProgramReminders(program, purchaseDate);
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
