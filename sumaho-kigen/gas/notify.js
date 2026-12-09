/**
 * notify.js — 毎日の通知（時間主導トリガー、毎日9時 JST）。
 * 同じ日に2回は動かない（LAST_RUN_DATE）。手動で再実行するときは dailyNotifyForce() を使う。
 */

var NOTIFY_DEGRADE_AT = 150;   // これを超えたら縮退（各 reminder の最小 offset だけ）
var NOTIFY_WARN_AT = 180;      // これを超えたら作者に警告（月1回）
var NOTIFY_HARD_LIMIT = 200;   // 無料プランの上限。これ以上は送らない
var NOTIFY_STALE_DAYS = 90;
var NOTIFY_INACTIVE_DAYS = 365;

function dailyNotify() {
  var today = todayJst_();
  // 同時に起動された場合に備え、LAST_RUN_DATE の確認と記録だけを排他する
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    console.error('dailyNotify skipped: lock busy');
    return;
  }
  try {
    var props = PropertiesService.getScriptProperties();
    if (props.getProperty('LAST_RUN_DATE') === today) {
      console.log('dailyNotify skipped: already ran today');
      return;
    }
    props.setProperty('LAST_RUN_DATE', today);
  } finally {
    lock.releaseLock();
  }
  runDailyNotify_(today);
}

/** 手動での再実行用。同じ日に実行済みでも動かす（sent_log があるので同じ通知は二重に送らない） */
function dailyNotifyForce() {
  var today = todayJst_();
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    console.error('dailyNotifyForce skipped: lock busy');
    return;
  }
  try {
    PropertiesService.getScriptProperties().setProperty('LAST_RUN_DATE', today);
  } finally {
    lock.releaseLock();
  }
  runDailyNotify_(today);
}

function runDailyNotify_(today) {
  var month = today.slice(0, 7);

  try {
    sendDueNotifications_(today, month);
  } catch (err) {
    console.error('dailyNotify send error: ' + (err && err.stack ? err.stack : err));
  }

  if (today.slice(8, 10) === '01') {
    try {
      checkStalePlans_(today, month);
    } catch (err) {
      console.error('dailyNotify stale check error: ' + (err && err.stack ? err.stack : err));
    }
  }

  try {
    var removed = purgeInactiveUsers(today, NOTIFY_INACTIVE_DAYS);
    if (removed.length) console.log('purged inactive users: ' + removed.length);
  } catch (err) {
    console.error('dailyNotify purge error: ' + (err && err.stack ? err.stack : err));
  }
}

/** 今月の送信数。LINE の実数（quota/consumption）と send_log の大きい方。取得に失敗したら send_log */
function effectiveSendCount_(month) {
  var logged = getSendCount(month);
  var actual = getQuotaConsumption();
  return actual == null ? logged : Math.max(logged, actual);
}

function sendDueNotifications_(today, month) {
  var count = effectiveSendCount_(month);
  count = maybeWarnAdmin_(month, count);
  var degraded = count > NOTIFY_DEGRADE_AT;

  var byUser = {};
  listAllReminders().forEach(function (r) {
    (byUser[r.line_user_id] = byUser[r.line_user_id] || []).push(r);
  });

  listUsers().forEach(function (u) {
    if (!u.notify_enabled || !byUser[u.line_user_id]) return;
    var items = selectDueToday(byUser[u.line_user_id], today, degraded);
    if (!items.length) return;
    if (count >= NOTIFY_HARD_LIMIT) {
      console.error('monthly limit reached, skipped: user=' + u.line_user_id);
      return;
    }
    if (pushText(u.line_user_id, formatDigest(items, today))) {
      var updates = [];
      items.forEach(function (it) {
        it.markOffsets.forEach(function (o) { updates.push({ reminder_id: it.reminder.reminder_id, offset: o }); });
      });
      appendSentLog(updates);
      touchUser(u.line_user_id);
      count = Math.max(addSendCount(month, 1), count + 1);
      if (count > NOTIFY_DEGRADE_AT) degraded = true;
      count = maybeWarnAdmin_(month, count);
    }
  });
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
