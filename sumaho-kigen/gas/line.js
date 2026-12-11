/**
 * line.js — LINE API 呼び出し（push / reply / IDトークン検証 / プロフィール取得）。
 * UrlFetchApp は muteHttpExceptions: true にし、ステータスを確認する。
 * ログにはトークンやメッセージ本文を出さない。
 */

var LINE_API = 'https://api.line.me';
var LINE_MAX_MESSAGES = 5;   // 1リクエストの吹き出しの上限
var LINE_MAX_TEXT = 5000;    // テキスト1つの文字数の上限

function lineHeaders_() {
  var token = prop_('CHANNEL_ACCESS_TOKEN');
  if (!token) throw new Error('CHANNEL_ACCESS_TOKEN is not set');
  return { Authorization: 'Bearer ' + token };
}

/** テキストを最大5つの吹き出し（各5000字以内）に分ける */
function textMessages_(text) {
  return splitForLine(text, LINE_MAX_TEXT, LINE_MAX_MESSAGES).map(function (t) {
    return { type: 'text', text: t };
  });
}

/**
 * push。成功なら true。
 * retryKey（UUID）を渡すと X-Line-Retry-Key に使う。同じキーで2回目を送ると LINE は 409 を返して送らないので、
 * 409 は「すでに届いている」として true を返す（毎日の通知のやり直しで二重に届かないように）。
 */
function pushText(userId, text, retryKey) {
  var headers = lineHeaders_();
  headers['X-Line-Retry-Key'] = retryKey || Utilities.getUuid();
  var res = UrlFetchApp.fetch(LINE_API + '/v2/bot/message/push', {
    method: 'post',
    contentType: 'application/json',
    headers: headers,
    payload: JSON.stringify({ to: userId, messages: textMessages_(text) }),
    muteHttpExceptions: true
  });
  var code = res.getResponseCode();
  if (code === 409 && retryKey) {
    console.log('push already accepted (retry key): user=' + userId);
    return true;
  }
  if (code !== 200) {
    console.error('push failed: user=' + userId + ' HTTP ' + code + ' ' + safeBody_(res));
    return false;
  }
  return true;
}

/** reply。成功なら true（replyToken が偽物なら LINE 側で失敗するだけ） */
function replyText(replyToken, text) {
  var res = UrlFetchApp.fetch(LINE_API + '/v2/bot/message/reply', {
    method: 'post',
    contentType: 'application/json',
    headers: lineHeaders_(),
    payload: JSON.stringify({ replyToken: replyToken, messages: textMessages_(text) }),
    muteHttpExceptions: true
  });
  var code = res.getResponseCode();
  if (code !== 200) {
    console.error('reply failed: HTTP ' + code + ' ' + safeBody_(res));
    return false;
  }
  return true;
}

/**
 * LIFF の IDトークンを検証し、userId（sub）を返す。無効なら null。
 * client_id は LINEログインチャネルID（LIFF_CHANNEL_ID）。
 */
function verifyIdToken(idToken) {
  if (!idToken || typeof idToken !== 'string') return null;
  var clientId = prop_('LIFF_CHANNEL_ID');
  if (!clientId) throw new Error('LIFF_CHANNEL_ID is not set');
  var res = UrlFetchApp.fetch(LINE_API + '/oauth2/v2.1/verify', {
    method: 'post',
    payload: { id_token: idToken, client_id: clientId },
    muteHttpExceptions: true
  });
  var code = res.getResponseCode();
  if (code !== 200) {
    console.error('id token verify failed: HTTP ' + code);
    return null;
  }
  var data = JSON.parse(res.getContentText());
  if (!data.sub || String(data.aud) !== String(clientId)) return null;
  if (data.exp && Number(data.exp) * 1000 < Date.now()) return null;
  return String(data.sub);
}

/**
 * プロフィール取得の HTTP ステータスを返す（200: 友だち、404: ブロック／未登録など）。
 * プロフィールの中身（表示名など）は使わず、保存もしない。
 */
function getProfileStatus(userId) {
  var res = UrlFetchApp.fetch(LINE_API + '/v2/bot/profile/' + encodeURIComponent(userId), {
    method: 'get',
    headers: lineHeaders_(),
    muteHttpExceptions: true
  });
  return res.getResponseCode();
}

/** エラー本文を短くして返す（個人情報を含まない LINE のエラー説明のみ） */
function safeBody_(res) {
  try {
    var b = JSON.parse(res.getContentText());
    return String(b.message || '').slice(0, 200);
  } catch (e) {
    return '';
  }
}

/**
 * 今月の送信数（LINE が数えた値）を返す。取得に失敗したら null。
 * GET /v2/bot/message/quota/consumption → {totalUsage}
 */
function getQuotaConsumption() {
  try {
    var res = UrlFetchApp.fetch(LINE_API + '/v2/bot/message/quota/consumption', {
      method: 'get',
      headers: lineHeaders_(),
      muteHttpExceptions: true
    });
    var code = res.getResponseCode();
    if (code !== 200) {
      console.error('quota consumption failed: HTTP ' + code);
      return null;
    }
    var n = Number(JSON.parse(res.getContentText()).totalUsage);
    return isFinite(n) ? n : null;
  } catch (e) {
    console.error('quota consumption error: ' + e);
    return null;
  }
}
