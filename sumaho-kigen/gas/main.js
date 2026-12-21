/**
 * main.js — Web アプリの入口。doPost の body に events があれば LINE Webhook、なければ LIFF 向け API。
 */

function doGet() {
  return jsonOutput_({ ok: true, data: { service: 'sumaho-kigen', status: 'ok' } });
}

function doPost(e) {
  var body;
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '');
  } catch (err) {
    return jsonOutput_({ ok: false, error: 'BAD_REQUEST' });
  }
  if (body && Array.isArray(body.events)) {
    try {
      handleWebhook(body);
    } catch (err) {
      console.error('webhook error: ' + (err && err.stack ? err.stack : err));
    }
    // LINE には常に 200 を返す（再送させない）
    return ContentService.createTextOutput('OK');
  }
  return jsonOutput_(handleApi(body));
}

function jsonOutput_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/** 共通ユーティリティ */
function todayJst_() {
  return Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd');
}

function nowJst_() {
  return Utilities.formatDate(new Date(), 'Asia/Tokyo', "yyyy-MM-dd'T'HH:mm:ssXXX");
}

function prop_(key) {
  return PropertiesService.getScriptProperties().getProperty(key) || '';
}

/** plans.json を取得する（CacheService で6時間キャッシュ） */
function loadPlans_() {
  var cache = CacheService.getScriptCache();
  var cached = cache.get('plans_json');
  if (cached) {
    try {
      return JSON.parse(cached);
    } catch (e) {
      // 壊れていたら取り直す
    }
  }
  var url = prop_('PLANS_URL');
  if (!url) throw new Error('PLANS_URL is not set');
  var res = UrlFetchApp.fetch(url, { method: 'get', muteHttpExceptions: true });
  var code = res.getResponseCode();
  if (code !== 200) throw new Error('plans fetch failed: HTTP ' + code);
  var text = res.getContentText('UTF-8');
  var plans = JSON.parse(text);
  // CacheService の値は 100KB まで
  if (Utilities.newBlob(text).getBytes().length < 100000) {
    cache.put('plans_json', text, 21600); // 6時間（CacheService の上限）
  }
  return plans;
}

function findProgram_(plans, programCode) {
  var list = (plans && plans.programs) || [];
  for (var i = 0; i < list.length; i++) {
    if (list[i].code === programCode) return list[i];
  }
  return null;
}
