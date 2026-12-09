// 公開前に設定する（手順は docs/SETUP.md の 5）。
// LIFF_ID が空のとき、または URL に ?demo=1 を付けたときは「デモモード」で動く
// （API を呼ばず、データはこの端末の localStorage に保存する。友だち確認もしない）。
window.APP_CONFIG = {
  LIFF_ID: "",
  GAS_URL: "",
  PLANS_URL: "../data/plans.json",
  // 公式アカウントの友だち追加 URL（例 https://line.me/R/ti/p/@xxxx）
  LINE_ADD_FRIEND_URL: ""
};
