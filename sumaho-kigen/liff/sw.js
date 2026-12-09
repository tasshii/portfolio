/* 最小限の Service Worker。
 * Chrome（Android）がインストールの案内（beforeinstallprompt）を出す条件に fetch ハンドラーが含まれるため置いている。
 * キャッシュはしない（古い期限や plans.json を出すほうが危ないため）。すべてそのままネットワークに流す。
 */
self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (event) { event.waitUntil(self.clients.claim()); });
self.addEventListener('fetch', function (event) {
  event.respondWith(fetch(event.request));
});
