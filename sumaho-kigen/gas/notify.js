/**
 * notify.js — 毎日の通知（時間主導トリガー、毎日9時 JST）。
 */

var NOTIFY_DEGRADE_AT = 150;   // これを超えたら縮退（各 reminder の最小 offset だけ）
var NOTIFY_WARN_AT = 180;      // これを超えたら作者に警告（月1回）
var NOTIFY_HARD_LIMIT = 200;   // 無料プランの上限。これ以上は送らない
var NOTIFY_STALE_DAYS = 90;
var NOTIFY_INACTIVE_DAYS = 365;

function dailyNotify() {
  var today = todayJst_();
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

function sendDueNotifications_(today, month) {
  var count = getSendCount(month);
  maybeWarnAdmin_(month, count);
  count = getSendCount(month);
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
      appendSentLog(items.map(function (it) { return { reminder_id: it.reminder.reminder_id, offset: it.offset }; }));
      count = addSendCount(month, 1);
      if (!degraded && count > NOTIFY_DEGRADE_AT) degraded = true;
      maybeWarnAdmin_(month, count);
    }
  });
}

/** 月の送信数が 180 を超えたら、その月に1回だけ作者に警告する */
function maybeWarnAdmin_(month, count) {
  if (count <= NOTIFY_WARN_AT || count >= NOTIFY_HARD_LIMIT) return;
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty('WARNED_MONTH') === month) return;
  var admin = prop_('ADMIN_USER_ID');
  if (!admin) return;
  var text = '【警告】' + month + ' の送信数が ' + count + ' 通になりました（上限 ' + NOTIFY_HARD_LIMIT + ' 通）。\n' +
    '直前の通知だけに絞って送っています。プランの見直しを検討してください。';
  if (pushText(admin, text)) {
    props.setProperty('WARNED_MONTH', month);
    addSendCount(month, 1);
  }
}

/** 毎月1日：checked_at が 90日以上前の版を作者に知らせる */
function checkStalePlans_(today, month) {
  var stale = findStaleVersions(loadPlans_(), today, NOTIFY_STALE_DAYS);
  if (!stale.length) return;
  var admin = prop_('ADMIN_USER_ID');
  if (!admin) return;
  if (getSendCount(month) >= NOTIFY_HARD_LIMIT) return;
  var lines = ['【plans.json の確認】' + NOTIFY_STALE_DAYS + '日以上確認していない版があります。'];
  stale.forEach(function (s) {
    lines.push('・' + s.name + '（' + s.code + ' / ' + s.version + '）確認日: ' + (s.checked_at || 'なし'));
  });
  if (pushText(admin, lines.join('\n'))) addSendCount(month, 1);
}
