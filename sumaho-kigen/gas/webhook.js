/**
 * webhook.js — LINE Webhook。
 * GAS では X-Line-Signature を読めないため署名検証ができない。
 * unfollow はプロフィール API が 404 を返すことを確認してから削除する（偽イベント対策）。
 */

function handleWebhook(body) {
  (body.events || []).forEach(function (ev) {
    try {
      handleEvent_(ev);
    } catch (err) {
      var uid = ev && ev.source && ev.source.userId;
      console.error('event error: type=' + (ev && ev.type) + ' user=' + uid + ' ' + (err && err.stack ? err.stack : err));
    }
  });
}

function handleEvent_(ev) {
  if (!ev || !ev.source || ev.source.type !== 'user' || !ev.source.userId) return;
  var userId = String(ev.source.userId);
  if (!/^U[0-9a-f]{32}$/.test(userId)) return;

  switch (ev.type) {
    case 'follow':
      upsertUser(userId);
      if (ev.replyToken) replyText(ev.replyToken, welcomeText_());
      break;

    case 'unfollow':
      var status = getProfileStatus(userId);
      if (status === 404) {
        deleteUserData(userId);
      } else {
        console.error('unfollow ignored: user=' + userId + ' profile HTTP ' + status);
      }
      break;

    case 'message':
      if (!ev.replyToken || !ev.message || ev.message.type !== 'text') {
        if (ev.replyToken) replyText(ev.replyToken, usageText_());
        return;
      }
      var text = String(ev.message.text || '').trim();
      if (text === '一覧') {
        if (getUser(userId)) upsertUser(userId);
        replyText(ev.replyToken, listText_(userId));
      } else {
        replyText(ev.replyToken, usageText_());
      }
      break;

    default:
      break;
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
