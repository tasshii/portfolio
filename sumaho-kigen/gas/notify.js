/**
 * notify.js — 毎日の通知（時間主導トリガー、毎日9時 JST）。
 *
 * 1日の流れ（状態は Script Properties の NOTIFY_RUN に JSON で保存する。判断は logic.js の planNotifyRun / finishNotifyRun）
 * 1. その日の1回目：スプレッドシートのバックアップを取る（store.js の backupSheets）
 * 2. 期限の近い人に通知を送る。1人で失敗しても、次の人へ進む
 * 3. 送り終えたら、月初の plans.json の確認と、1年使われていない人の自動削除をする
 * 4. 送れなかった人がいる・時間切れで途中でやめた → 同じ日のうちに dailyNotifyResume で続きをする（1日最大4回）
 *    実行が6分の上限で強制終了されたときに備えて、毎回の最初に「10分後のやり直し」を予約しておく
 * 送信済みの記録（sent_log）があるので、やり直しても同じ通知を二重には送らない。
 * 送信には人・日付・内容から作った X-Line-Retry-Key を付けるので、記録の前に止まった分も LINE 側で二重送信を断る。
 * 縮退モード（degraded）はその日の状態に残し、やり直しでも同じ判断を使う（送る内容が変わってキーが変わらないように）。
 *
 * 手動で今日の分をやり直すときは dailyNotifyForce() を使う。
 */

var NOTIFY_DEGRADE_AT = 150;   // これを超えたら縮退（各 reminder の最小 offset だけ）
var NOTIFY_WARN_AT = 180;      // これを超えたら作者に警告（月1回）
var NOTIFY_HARD_LIMIT = 200;   // 無料プランの上限。これ以上は送らない
var NOTIFY_STALE_DAYS = 90;
var NOTIFY_INACTIVE_DAYS = 365;
var NOTIFY_TIME_BUDGET_MS = 4.5 * 60 * 1000;   // GAS の6分制限の手前で区切る
var NOTIFY_WATCHDOG_MS = 10 * 60 * 1000;       // 強制終了に備えたやり直しの予約
var NOTIFY_RESUME_HANDLER = 'dailyNotifyResume';
var NOTIFY_BUSY_RETRIES_PER_DAY = 30;           // ロックが空かないときの1分後のやり直しは1日30回まで
var ALERT_LINE_PER_MONTH = 5;                  // ADMIN_EMAIL がないとき、LINE で送るお知らせは月5通まで

function dailyNotify() {
  startNotifyRun_(false);
}

/** やり直し用（notify.js が自分で予約する一回限りのトリガーから呼ばれる） */
function dailyNotifyResume() {
  startNotifyRun_(false);
}

/** 手動での再実行用。今日の分が終わっていても動かす（sent_log と Retry-Key があるので同じ通知は二重に送らない） */
function dailyNotifyForce() {
  startNotifyRun_(true);
}

function readNotifyState_() {
  var raw = PropertiesService.getScriptProperties().getProperty('NOTIFY_RUN');
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch (e) {
    return null;
  }
}

function writeNotifyState_(state) {
  PropertiesService.getScriptProperties().setProperty('NOTIFY_RUN', JSON.stringify(state));
}

function startNotifyRun_(force) {
  var startMs = Date.now();
  var today = todayJst_();
  var plan;
  // 同時に起動された場合に備え、状態の確認と記録だけを排他する
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    // アプリの操作などでロックが空かなかった。今日の分を落とさないよう、1分後にもう一度動かす
    // （すでに予約があれば、それ（実行中の回の強制終了に備えた予約など）を消さずに残す）
    console.error((force ? 'dailyNotifyForce' : 'dailyNotify') + ' skipped: lock busy' + (force ? ' (force was not run; run it again later)' : ''));
    var props = PropertiesService.getScriptProperties();
    var busyKey = 'NOTIFY_BUSY_' + today;
    var busy = Number(props.getProperty(busyKey) || 0) + 1;
    props.setProperty(busyKey, String(busy));
    if (busy > NOTIFY_BUSY_RETRIES_PER_DAY) {
      alertIncomplete_(today, readNotifyState_(), null);
      return;
    }
    if (!hasResumeTrigger_() && !scheduleResume_(60 * 1000)) alertScheduleFailed_(today);
    return;
  }
  try {
    var state = readNotifyState_();
    if (force && state && state.date === today) {
      if (state.running_since && startMs - state.running_since < NOTIFY_RUN_LEASE_MS) {
        console.log('dailyNotifyForce skipped: another run is in progress');
        return;
      }
      state.done = false;
      state.running_since = 0;
      state.runs = 0;
    }
    plan = planNotifyRun(state, today, startMs);
    if (!plan.run) {
      console.log('dailyNotify skipped: ' + plan.reason);
      if (plan.reason !== 'running') clearResumeTriggers_();
      // 実行中の回が強制終了されても続きが動くよう、予約が消えていたら実行中の印が切れたあとに入れ直す
      if (plan.reason === 'running' && !hasResumeTrigger_()) {
        var wait = Math.max(60 * 1000, plan.state.running_since + NOTIFY_RUN_LEASE_MS - startMs + 60 * 1000);
        if (!scheduleResume_(wait)) alertScheduleFailed_(today);
      }
      if (plan.reason === 'max_runs') alertIncomplete_(today, plan.state, null);
      return;
    }
    writeNotifyState_(plan.state);
  } finally {
    lock.releaseLock();
  }

  // 強制終了されても続きが動くように、先に予約しておく（終わったら予約を入れ直す）
  if (!scheduleResume_(NOTIFY_WATCHDOG_MS)) alertScheduleFailed_(today);
  var state2 = plan.state;
  var result = runDailyNotify_(today, state2, startMs + NOTIFY_TIME_BUDGET_MS);
  var fin = finishNotifyRun(state2, result);
  writeNotifyState_(fin.state);
  clearResumeTriggers_();
  if (fin.resumeAfterMs != null) {
    if (!scheduleResume_(fin.resumeAfterMs)) alertScheduleFailed_(today);
  } else if (!fin.state.done) {
    alertIncomplete_(today, fin.state, result.failed);
  }
}

/** その日の実行回数を使い切っても、送れていない人がいる（または途中で止まった） */
function alertIncomplete_(today, state, failed) {
  var n = failed != null ? failed : (state && state.failed) || 0;
  alertAdmin_('notify_incomplete', today,
    '【通知のエラー】' + today + ' の通知を ' + ((state && state.runs) || 0) + ' 回試しましたが、' +
    (n ? n + ' 人に送れていません。' : '最後まで終わっていません。') +
    'GAS の「実行数」でエラーを確認し、直したら dailyNotifyForce を実行してください。');
}

function alertScheduleFailed_(today) {
  alertAdmin_('resume_schedule', today,
    '【通知のエラー】' + today + ' の通知のやり直しを予約できませんでした。' +
    'GAS の「トリガー」と「実行数」を確認し、必要なら dailyNotifyForce を実行してください。');
}

/** state を更新しながら1回分の処理をする。返り値 {failed, timedOut, sideDone} */
function runDailyNotify_(today, state, deadlineMs) {
  var month = today.slice(0, 7);
  var errors = [];

  if (!state.backup_done) {
    try {
      backupSheets(today);
      state.backup_done = true;
      writeNotifyState_(state);
    } catch (err) {
      errors.push('backup');
      console.error('dailyNotify backup error: ' + (err && err.stack ? err.stack : err));
    }
    try {
      // バックアップが失敗していても、3日より古い写しは消す（削除されたデータを長く残さないため）
      clearStaleBackups(today);
    } catch (err) {
      errors.push('backup_cleanup');
      console.error('dailyNotify backup cleanup error: ' + (err && err.stack ? err.stack : err));
    }
  }

  var send;
  try {
    send = sendDueNotifications_(today, month, deadlineMs, state);
  } catch (err) {
    // 一覧の読み込みなど、全員に関わる失敗。やり直しの対象にする
    send = { failed: 1, timedOut: false };
    errors.push('send');
    console.error('dailyNotify send error: ' + (err && err.stack ? err.stack : err));
  }

  var sideDone = !!state.side_done;
  var timedOut = send.timedOut;
  if (!sideDone && !timedOut && Date.now() >= deadlineMs) timedOut = true;   // 送り終えたが、月初の確認・自動削除の時間がない
  if (!sideDone && !timedOut) {
    if (today.slice(8, 10) === '01') {
      try {
        checkStalePlans_(today, month);
      } catch (err) {
        errors.push('stale');
        console.error('dailyNotify stale check error: ' + (err && err.stack ? err.stack : err));
      }
    }
    try {
      var removed = purgeInactiveUsers(today, NOTIFY_INACTIVE_DAYS);
      if (removed.length) console.log('purged inactive users: ' + removed.length);
    } catch (err) {
      errors.push('purge');
      console.error('dailyNotify purge error: ' + (err && err.stack ? err.stack : err));
    }
    // 月初の確認と自動削除は、失敗しても同じ日にはやり直さない（翌日また動く。失敗は作者に知らせる）
    sideDone = true;
  }

  if (errors.length) {
    alertAdmin_('notify_error', today,
      '【通知のエラー】' + today + ' の毎日の処理でエラーがありました（' + errors.join('、') + '）。' +
      'GAS の「実行数」で内容を確認してください。送信の失敗は同じ日のうちに自動でやり直します。');
  }
  return { failed: send.failed, timedOut: timedOut, sideDone: sideDone };
}

/** 今月の送信数。LINE の実数（quota/consumption）と send_log の大きい方。取得に失敗したら send_log */
function effectiveSendCount_(month) {
  var logged = getSendCount(month);
  var actual = getQuotaConsumption();
  return actual == null ? logged : Math.max(logged, actual);
}

/** 人・日付・内容から、LINE の X-Line-Retry-Key を作る */
function notifyRetryKey_(userId, today, items) {
  var digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, notifyIdentity(userId, today, items), Utilities.Charset.UTF_8);
  return retryKeyFromBytes(digest);
}

/**
 * 期限の近い人に送る。返り値 {failed: 送れなかった（または送ったことを記録できなかった）人数, timedOut: 時間切れで途中でやめたか}。
 * 1人の失敗（例外を含む）は、その人を数えて次の人へ進む。
 * state.degraded：その日に一度縮退したら、やり直しでも縮退のまま送る（内容と Retry-Key を変えないため）。
 */
function sendDueNotifications_(today, month, deadlineMs, state) {
  state = state || {};
  var count = effectiveSendCount_(month);
  count = maybeWarnAdmin_(month, count);
  var degraded = !!state.degraded || count > NOTIFY_DEGRADE_AT;
  if (degraded && !state.degraded) {
    state.degraded = true;
    writeNotifyState_(state);   // 強制終了されても、やり直しで縮退のまま送れるようにすぐ残す
  }
  var failed = 0;

  var byUser = {};
  listAllReminders().forEach(function (r) {
    (byUser[r.line_user_id] = byUser[r.line_user_id] || []).push(r);
  });

  var users = listUsers();
  for (var i = 0; i < users.length; i++) {
    var u = users[i];
    if (!u.notify_enabled || !byUser[u.line_user_id]) continue;
    var items = selectDueToday(byUser[u.line_user_id], today, degraded);
    if (!items.length) continue;
    if (Date.now() >= deadlineMs) return { failed: failed, timedOut: true };
    if (count >= NOTIFY_HARD_LIMIT) {
      console.error('monthly limit reached, skipped: user=' + u.line_user_id);
      continue;
    }
    try {
      if (!pushText(u.line_user_id, formatDigest(items, today), notifyRetryKey_(u.line_user_id, today, items))) {
        failed++;
        continue;
      }
      var updates = [];
      items.forEach(function (it) {
        it.markOffsets.forEach(function (o) { updates.push({ reminder_id: it.reminder.reminder_id, offset: o }); });
      });
      // 記録できなければ、やり直しで同じキーを送り直して（LINE が 409 を返す）記録する
      appendSentLog(updates);
    } catch (err) {
      failed++;
      console.error('notify user error: user=' + u.line_user_id + ' ' + (err && err.stack ? err.stack : err));
      continue;
    }
    // ここから下は届いたあとの記録。失敗しても送り直しはしない
    try {
      touchUser(u.line_user_id);
    } catch (err) {
      console.error('notify touch error: ' + err);
    }
    try {
      count = Math.max(addSendCount(month, 1), count + 1);
    } catch (err) {
      count++;
      console.error('notify count error: ' + err);
    }
    if (count > NOTIFY_DEGRADE_AT && !degraded) {
      degraded = true;
      state.degraded = true;
      writeNotifyState_(state);
    }
    count = maybeWarnAdmin_(month, count);
  }
  return { failed: failed, timedOut: false };
}

/** dailyNotifyResume の予約があるか */
function hasResumeTrigger_() {
  try {
    return ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === NOTIFY_RESUME_HANDLER; });
  } catch (err) {
    console.error('read triggers error: ' + err);
    return false;
  }
}

/** handler が dailyNotifyResume のトリガーをすべて消す */
function clearResumeTriggers_() {
  try {
    ScriptApp.getProjectTriggers().forEach(function (t) {
      if (t.getHandlerFunction() === NOTIFY_RESUME_HANDLER) ScriptApp.deleteTrigger(t);
    });
  } catch (err) {
    console.error('clear resume triggers error: ' + err);
  }
}

/** ms 後に dailyNotifyResume を1回だけ動かす（予約は常に1つだけにする）。予約できたら true */
function scheduleResume_(ms) {
  try {
    clearResumeTriggers_();
    ScriptApp.newTrigger(NOTIFY_RESUME_HANDLER).timeBased().after(ms).create();
    return true;
  } catch (err) {
    console.error('schedule resume error: ' + err);
    return false;
  }
}

/** 月の送信数が 180 を超えたら、その月に1回だけ作者に警告する。更新後の送信数を返す */
function maybeWarnAdmin_(month, count) {
  if (count <= NOTIFY_WARN_AT || count >= NOTIFY_HARD_LIMIT) return count;
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty('WARNED_MONTH') === month) return count;
  var admin = prop_('ADMIN_USER_ID');
  if (!admin) return count;
  var text = '【警告】' + month + ' の送信数が ' + count + ' 通になりました（上限 ' + NOTIFY_HARD_LIMIT + ' 通）。\n' +
    '直前の通知だけに絞って送っています。プランの見直しを検討してください。';
  if (pushText(admin, text)) {
    props.setProperty('WARNED_MONTH', month);
    return Math.max(addSendCount(month, 1), count + 1);
  }
  return count;
}

/**
 * 作者にエラーを知らせる。同じ種類（kind）は1日1回まで（送る前に印を付ける）。返り値は送れたかどうか。
 * ADMIN_EMAIL があればメール（LINE の通数を使わない）。なければ ADMIN_USER_ID に LINE で送る
 * （月5通まで、かつ今月の送信数が縮退の基準より少ないときだけ。利用者への通知を優先するため）。
 * 本文には利用者の userId や登録内容を入れない。
 */
function alertAdmin_(kind, today, text) {
  try {
    var props = PropertiesService.getScriptProperties();
    var key = 'ALERTED_' + kind;
    if (props.getProperty(key) === today) return false;
    props.setProperty(key, today);
    var email = prop_('ADMIN_EMAIL');
    if (email) {
      MailApp.sendEmail(email, '【スマホ期限リマインダー】エラーのお知らせ（' + kind + '）', text);
      return true;
    }
    var admin = prop_('ADMIN_USER_ID');
    var month = today.slice(0, 7);
    var lineKey = 'ALERT_LINE_' + month;
    var used = Number(props.getProperty(lineKey) || 0);
    if (!admin || used >= ALERT_LINE_PER_MONTH || getSendCount(month) >= NOTIFY_DEGRADE_AT) return false;
    props.setProperty(lineKey, String(used + 1));
    if (!pushText(admin, text)) return false;
    addSendCount(month, 1);
    return true;
  } catch (err) {
    console.error('alert admin error: ' + err);
    return false;
  }
}

/** 毎月1日：checked_at が 90日以上前の版を作者に知らせる */
function checkStalePlans_(today, month) {
  var stale = findStaleVersions(loadPlans_(), today, NOTIFY_STALE_DAYS);
  if (!stale.length) return;
  var admin = prop_('ADMIN_USER_ID');
  if (!admin) return;
  if (effectiveSendCount_(month) >= NOTIFY_HARD_LIMIT) return;
  var lines = ['【plans.json の確認】' + NOTIFY_STALE_DAYS + '日以上確認していない版があります。'];
  stale.forEach(function (s) {
    lines.push('・' + s.name + '（' + s.code + ' / ' + s.version + '）確認日: ' + (s.checked_at || 'なし'));
  });
  if (pushText(admin, lines.join('\n'))) addSendCount(month, 1);
}
