/**
 * setup.js — 初期化。スクリプトエディタから setup() を1回実行する。
 * シートとヘッダーを作り、dailyNotify の時間主導トリガー（毎日9時 JST）を重複しないよう登録する。
 */

function setup() {
  Object.keys(STORE_SHEETS).forEach(function (name) { ensureSheet_(name); });

  var exists = ScriptApp.getProjectTriggers().some(function (t) {
    return t.getHandlerFunction() === 'dailyNotify';
  });
  if (!exists) {
    ScriptApp.newTrigger('dailyNotify')
      .timeBased()
      .everyDays(1)
      .atHour(9)
      .inTimezone('Asia/Tokyo')
      .create();
  }

  var missing = ['CHANNEL_ACCESS_TOKEN', 'LIFF_CHANNEL_ID', 'LIFF_URL', 'PLANS_URL', 'ADMIN_USER_ID']
    .filter(function (k) { return !prop_(k); });
  console.log('setup done. trigger ' + (exists ? 'already exists' : 'created') +
    (missing.length ? '. missing script properties: ' + missing.join(', ') : '.'));
}
