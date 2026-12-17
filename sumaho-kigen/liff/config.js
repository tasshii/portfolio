// 公開前に設定する（手順は docs/SETUP.md）。
//
// NOTIFY_MODE（お知らせの方法）
//   'calendar'（標準）：データはこの端末のブラウザ（localStorage）にだけ保存し、
//       期限のお知らせは、利用者のカレンダーに追加した予定の通知（.ics の VALARM）で届ける。
//       サーバー（GAS）も LINE も使わない。静的なファイルの公開（Cloudflare Pages）だけで動く。
//   'line'（LINE 版。任意）：LINE の中（LIFF）で開き、GAS に保存して LINE で通知する。
//       LIFF_ID と GAS_URL も設定する（docs/SETUP.md「付録：LINE 版（任意）」）。
//       LINE 版で URL に ?demo=1 を付けたときは「デモモード」で動く。
//   LIFF_ID が空なら、NOTIFY_MODE が 'line' でもカレンダー版として動く。
window.APP_CONFIG = {
  NOTIFY_MODE: "calendar",
  PLANS_URL: "../data/plans.json",
  // ↓ LINE 版だけで使う
  LIFF_ID: "",
  GAS_URL: "",
  // 公式アカウントの友だち追加 URL（例 https://line.me/R/ti/p/@xxxx）
  LINE_ADD_FRIEND_URL: ""
};
