/**
 * webhook.js — LINE Webhook。
 * GAS では X-Line-Signature を読めないため署名検証ができない。偽のイベント対策として：
 * - follow では users を作らない（作るのは LIFF からの最初の API 呼び出し＝同意の後）。reply だけ返す
 * - 1リクエストで処理するイベントは最大10件。webhookEventId で重複を除く
 * - Webhook 経由の UrlFetch は1分あたり60回まで（CacheService で数える）
 * - replyToken は32桁の16進数の形だけ受け付ける
 * - unfollow はプロフィール API が 404 を返すことを確認してから削除する。
 *   ただし直近30日以内に使っているユーザーは消さない（LIFF だけ使っている人を偽の unfollow から守る）
 */

var WEBHOOK_MAX_EVENTS = 10;
var WEBHOOK_FETCH_PER_MINUTE = 60;
var WEBHOOK_EVENT_TTL_SEC = 21600;
var WEBHOOK_UNFOLLOW_PROTECT_DAYS = 30;

function handleWebhook(body) {
  var events = (body.events || []).slice(0, WEBHOOK_MAX_EVENTS);
  events.forEach(function (ev) {
    try {
      if (isDuplicateEvent_(ev)) return;
      handleEvent_(ev);
    } catch (err) {
      var uid = ev && ev.source && ev.source.userId;
      console.error('event error: type=' + (ev && ev.type) + ' user=' + uid + ' ' + (err && err.stack ? err.stack : err));
    }
  });
}

/** webhookEventId を見て、処理済みなら true。初めてなら記録して false */
function isDuplicateEvent_(ev) {
  var id = ev && ev.webhookEventId;
  if (!id || typeof id !== 'string' || id.length > 64) return false;
  var cache = CacheService.getScriptCache();
  var key = 'wh_evt_' + id;
  if (cache.get(key)) return true;
  cache.put(key, '1', WEBHOOK_EVENT_TTL_SEC);
  return false;
}

/** Webhook 経由の UrlFetch を1回分数える。1分あたりの上限を超えていたら false */
function takeWebhookFetch_() {
  var cache = CacheService.getScriptCache();
  var key = 'wh_fetch_' + Math.floor(Date.now() / 60000);
  var n = Number(cache.get(key) || 0) + 1;
  cache.put(key, String(n), 120);
  if (n > WEBHOOK_FETCH_PER_MINUTE) {
    if (n === WEBHOOK_FETCH_PER_MINUTE + 1) console.error('webhook fetch limit exceeded');
    return false;
  }
  return true;
}

function isReplyToken_(t) {
  return typeof t === 'string' && /^[0-9a-f]{32}$/.test(t);
}

function reply_(ev, text) {
  if (!isReplyToken_(ev.replyToken) || !takeWebhookFetch_()) return;
  replyText(ev.replyToken, text);
}

function handleEvent_(ev) {
  if (!ev || !ev.source || ev.source.type !== 'user' || !ev.source.userId) return;
  var userId = String(ev.source.userId);
  if (!/^U[0-9a-f]{32}$/.test(userId)) return;

  switch (ev.type) {
    case 'follow':
      reply_(ev, welcomeText_());
      break;

    case 'unfollow':
      handleUnfollow_(userId);
      break;

    case 'message':
      if (!isReplyToken_(ev.replyToken)) return;
      var text = ev.message && ev.message.type === 'text' ? String(ev.message.text || '').trim() : '';
      if (text === '一覧') {
        touchUser(userId);
        reply_(ev, listText_(userId));
      } else {
        reply_(ev, usageText_());
      }
      break;

    default:
      break;
  }
}

function handleUnfollow_(userId) {
  var u = getUser(userId);
  if (!u) return;
  var last = String(u.last_active_at || u.created_at || '').slice(0, 10);
  if (isValidDateStr(last) && daysBetween(last, todayJst_()) < WEBHOOK_UNFOLLOW_PROTECT_DAYS) {
    // 最近使っている人は消さない（1年使われていないデータの自動削除でいずれ消える）
    return;
  }
  if (!takeWebhookFetch_()) return;
  var status = getProfileStatus(userId);
  if (status === 404) {
    deleteUserData(userId);
  } else {
    console.error('unfollow ignored: user=' + userId + ' profile HTTP ' + status);
  }
}

function liffLine_() {
  var url = prop_('LIFF_URL');
  return url ? '\n' + url : '';
}

function welcomeText_() {
  return 'ようこそ！\n' +
    'スマホの「端末の返却期限」「無料オプションの解約日」「割引の終了月」を登録すると、期限の前にLINEでお知らせします。\n\n' +
    '登録はこちらから：' + liffLine_() + '\n\n' +
    '『一覧』と送ると、登録中の期限を返信します。\n' +
    '※情報は変わることがあります。必ず公式サイトで確認してください。';
}

function usageText_() {
  return '使い方\n' +
    '・期限の登録・削除・通知の設定：下のリンクから' + liffLine_() + '\n' +
    '・『一覧』と送信：登録中の期限を返信します';
}

function listText_(userId) {
  var text = formatList(listReminders(userId), todayJst_());
  return text + '\n\n登録・削除はこちら：' + liffLine_();
}
