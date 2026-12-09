// 公開前に LIFF_ID と GAS_URL を設定する（手順は docs/SETUP.md）。
// どちらかが空のとき、または LINE アプリの外で開いたときは「デモモード」で動く
// （API を呼ばず、データはこの端末の localStorage に保存する）。
window.APP_CONFIG = {
  LIFF_ID: "",
  GAS_URL: "",
  PLANS_URL: "../data/plans.json"
};
