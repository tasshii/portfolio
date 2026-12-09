/* 最小限の Service Worker。
 * Chrome（Android）がインストールの案内（beforeinstallprompt）を出す条件に fetch ハンドラーが含まれるため置いている。
 * キャッシュはしない（古い期限や plans.json を出すほうが危ないため）。
 * 同じオリジンの GET だけをそのままネットワークに流し、それ以外（GAS への POST、LIFF SDK、外部ドメイン）は触らない。
 */
self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (event) { event.waitUntil(self.clients.claim()); });
self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;
  if (new URL(req.url).origin !== self.location.origin) return;
  event.respondWith(fetch(req));
});
