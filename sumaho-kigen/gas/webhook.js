/**
 * webhook.js — LINE Webhook。
 * GAS では X-Line-Signature を読めないため署名検証ができない。偽のイベント対策として：
 * - follow では users を作らない（作るのは LIFF からの最初の API 呼び出し＝同意の後）。reply だけ返す
 * - 1リクエストで処理するイベントは最大10件。webhookEventId で重複を除く
 * - Webhook 経由の UrlFetch は、users に登録がある人のイベントで1分120回、ない人のイベントで1分30回まで（別々に数える）
 * - replyToken は32桁の16進数の形だけ受け付ける
 * - unfollow はプロフィール API が 404 を返すことを確認してから削除する。
 *   友だちでない人は登録できない（api.js の NOT_FRIEND）ので、データがある人の 404 はブロックの確かな証拠になる
 */

var WEBHOOK_MAX_EVENTS = 10;
var WEBHOOK_FETCH_PER_MINUTE_REGISTERED = 120;
var WEBHOOK_FETCH_PER_MINUTE_UNREGISTERED = 30;
var WEBHOOK_EVENT_TTL_SEC = 21600;

function handleWebhook(body) {
  var events = (body.events || []).slice(0, WEBHOOK_MAX_EVENTS);
  events.forEach(function (ev) {
    // 登録済み（users にいる＝同意して使い始めた人）かどうか。handleEvent_ が users を読んだあとで入れる。
    // 友だち追加しただけの人（と、users を読む前に起きたエラー）のログには userId を書かない（privacy.html）
    var state = { registered: false };
    try {
      if (isDuplicateEvent_(ev)) return;
      handleEvent_(ev, state);
    } catch (err) {
      var uid = state.registered ? ev.source.userId : '(未登録)';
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

/**
 * Webhook 経由の UrlFetch を1回分数える。上限を超えていたら false。
 * users に登録がある人と、ない人とで別々に数える（偽イベントで本物の利用者の返信が止まらないように）
 */
function takeWebhookFetch_(registered) {
  var cache = CacheService.getScriptCache();
  var kind = registered ? 'reg' : 'unreg';
  var limit = registered ? WEBHOOK_FETCH_PER_MINUTE_REGISTERED : WEBHOOK_FETCH_PER_MINUTE_UNREGISTERED;
  var key = 'wh_fetch_' + kind + '_' + Math.floor(Date.now() / 60000);
  var n = Number(cache.get(key) || 0) + 1;
  cache.put(key, String(n), 120);
  if (n > limit) {
    if (n === limit + 1) console.error('webhook fetch limit exceeded: ' + kind);
    return false;
  }
  return true;
}

function isReplyToken_(t) {
  return typeof t === 'string' && /^[0-9a-f]{32}$/.test(t);
}

function reply_(ev, text, registered) {
  if (!isReplyToken_(ev.replyToken) || !takeWebhookFetch_(registered)) return;
  replyText(ev.replyToken, text);
}

function handleEvent_(ev, state) {
  if (!ev || !ev.source || ev.source.type !== 'user' || !ev.source.userId) return;
  var userId = String(ev.source.userId);
  if (!/^U[0-9a-f]{32}$/.test(userId)) return;

  var user = getUser(userId);
  var registered = !!user;
  if (state) state.registered = registered;

  switch (ev.type) {
    case 'follow':
      reply_(ev, welcomeText_(), registered);
      break;

    case 'unfollow':
      if (registered) handleUnfollow_(userId);
      break;

    case 'message':
      if (!isReplyToken_(ev.replyToken)) return;
      var text = ev.message && ev.message.type === 'text' ? String(ev.message.text || '').trim() : '';
      if (text === '一覧') {
        reply_(ev, registered ? listText_(userId) : formatList([], todayJst_()) + '\n\n登録はこちら：' + liffLine_(), registered);
      } else {
        reply_(ev, usageText_(), registered);
      }
      break;

    default:
      break;
  }
}

/** ブロックされたら、プロフィール API が 404 を返すことを確かめて、すぐに全データを削除する */
function handleUnfollow_(userId) {
  if (!takeWebhookFetch_(true)) return;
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
