# 実装仕様（MVP）— 全担当の共通契約

企画は `PLAN.md`。この文書は実装の取り決め。変更するときは全担当に影響するので、必ずメイン（統括）に相談すること。

## ディレクトリ
```
sumaho-kigen/
  PLAN.md / SPEC.md / README.md
  data/plans.json        … キャリアのプログラム定義と格安SIMの価格帯（GitHub Pages で公開）
  gas/                   … Google Apps Script（スプレッドシートに紐づくスクリプト）
    appsscript.json
    logic.js             … 純粋関数のみ（Apps Script のサービスを使わない）。Node でテストする
    main.js              … doGet / doPost の振り分け
    api.js               … LIFF 向け API
    webhook.js           … LINE Webhook
    store.js             … スプレッドシートの読み書き
    line.js              … LINE API 呼び出し（push / reply / IDトークン検証 / プロフィール取得）
    notify.js            … 毎日の通知（時間主導トリガー）
    setup.js             … 初期化（シート作成・トリガー登録）
  liff/                  … LIFF の画面（GitHub Pages で公開する静的ファイル）
    index.html, app.js, style.css, config.js, privacy.html, terms.html
  test/                  … Node のテスト（`node --test 'sumaho-kigen/test/*.test.js'`）
  docs/SETUP.md          … 利用者（作者）向けの登録・デプロイ手順
```
リポジトリは GitHub Pages で公開済み（ルートに `.nojekyll`）。そのため LIFF の URL は
`https://<user>.github.io/portfolio/sumaho-kigen/liff/`、plans.json は `.../sumaho-kigen/data/plans.json` になる。

## 日付の扱い
- タイムゾーンはすべて Asia/Tokyo。保存する日付は文字列 `YYYY-MM-DD`、年月は `YYYY-MM`。
- 「n カ月目」の数え方は、plans.json の version にある `anchor` で決まる。
  - `purchase_month_as_1`：購入月 = 1カ月目
  - `next_month_as_1`：購入翌月 = 1カ月目
  - `first_billing_month_as_1`：MVP では next_month_as_1 と同じ扱いにし、notes に明記する

## plans.json のスキーマ
```json
{
  "updated_at": "2026-12-09",
  "disclaimer": "情報は2026年12月時点。必ず公式サイトで確認してください。",
  "programs": [
    {
      "code": "docomo_kaedoki", "carrier": "docomo", "carrier_name": "ドコモ",
      "name": "いつでもカエドキプログラム",
      "versions": [
        {
          "version": "2026-03",
          "effective_from": "2026-03-05", "effective_to": null,
          "anchor": "purchase_month_as_1",
          "windows": [
            { "label": "お得に返却できる期限", "from_month": null, "to_month": 23 }
          ],
          "shipping": { "arrival": "next_month_end" },
          "fee_max_yen": 22000,
          "notes": "…",
          "source_url": "https://…", "checked_at": "2026-12-09", "verified": false
        }
      ]
    }
  ],
  "mvno_bands": [
    { "data_gb_max": 3,  "typical_monthly_yen": 1000 },
    { "data_gb_max": 20, "typical_monthly_yen": 2500 },
    { "data_gb_max": null, "typical_monthly_yen": 3500 }
  ],
  "affiliate_links": [
    { "name": "（例）格安SIM A", "url": "", "note": "" }
  ]
}
```
- `shipping.arrival` は `next_month_end`（申込の翌月末必着）、`next_month_15`（翌月15日必着）、`unknown` のいずれか。
- `verified: false` の版は、画面に「要確認」と出す。
- `affiliate_links` の url が空なら、そのリンクは表示しない（ASPの審査が通るまでは空）。

## 期限計算（gas/logic.js、純粋関数）
以下をグローバル関数として定義する（Apps Script でも Node の `vm` でも読めるよう、`module.exports` は `if (typeof module !== 'undefined')` で囲む）。

- `monthIndexToYm(purchaseYm, n, anchor)` → `YYYY-MM`
- `findVersion(program, purchaseDate)` → 加入日（`YYYY-MM-DD`）に当てはまる version、なければ null
- `buildProgramReminders(program, purchaseDate)` → reminder の配列（id は付けない）
  - `to_month` があるウィンドウ：`due_date` = その月の末日、`type: "return"`、label「{program.name}：{window.label}」＋郵送条件（next_month_end→「（郵送は申込の翌月末必着）」、next_month_15→「（郵送は申込の翌月15日必着）」）、`notify_offsets: [30, 7, 0]`
  - `from_month` だけのウィンドウ：`due_date` = その月の1日、`type: "return_start"`、label「{program.name}：{window.label}」、`notify_offsets: [0]`
  - 版が見つからない場合は空配列を返す。呼び出し側（UI）が日付の手入力に切り替える
- `buildOptionReminder({name, freeUntil})` → `type: "option_cancel"`、`due_date = freeUntil`、`notify_offsets: [3, 0]`
- `buildDiscountReminder({name, endYm})` → `type: "discount_end"`、`due_date` = 終了月の1日、`notify_offsets: [30, 0]`
- option の label は `「{name}」の無料期間の終了日`、discount は `「{name}」の割引の終了月`
- `buildCustomReminder({label, dueDate})` → `type: "custom"`、`notify_offsets: [3, 0]`
- `selectDueToday(reminders, todayStr, degraded)` → 今日通知すべきものを `[{reminder, offset}]` で返す
  - 条件：`daysBetween(today, due_date) ∈ notify_offsets`、`status === "active"`、`sent_log` にその offset がまだない
  - `degraded` が true のときは、各 reminder の最小の offset だけを対象にする
- `formatDigest(items, todayStr)` → 1通にまとめた通知文（文字列）。最後に「一覧は『一覧』と送信」「情報は公式で確認」を添える
- `daysBetween(a, b)`、`addDays`、`lastDayOfMonth(ym)` などのヘルパー

## スプレッドシート（gas/store.js）
シート名と列（1行目がヘッダー）：
- `users`: line_user_id, created_at, notify_enabled, last_active_at
- `contracts`: contract_id, line_user_id, carrier, program_code, version, purchase_date, created_at
- `reminders`: reminder_id, line_user_id, contract_id, type, label, due_date, notify_offsets(JSON), sent_log(JSON配列), status, created_at
- `send_log`: month(YYYY-MM), count

ID は `Utilities.getUuid()`。書き込みは `LockService.getScriptLock()` で排他する。

## スクリプトプロパティ
`CHANNEL_ACCESS_TOKEN`（Messaging API）、`LIFF_CHANNEL_ID`（LINEログインチャネルID。IDトークン検証の client_id）、`LIFF_URL`、`PLANS_URL`、`ADMIN_USER_ID`（作者の LINE userId。警告の送り先）

## LIFF → GAS API（gas/api.js）
- 呼び出し方：`fetch(GAS_URL, {method: "POST", headers: {"Content-Type": "text/plain;charset=utf-8"}, body: JSON.stringify({action, idToken, ...})})`
  - text/plain にするのは CORS のプリフライトを避けるため。
- レスポンス：`{ok: true, data}` または `{ok: false, error: "メッセージ"}`。HTTP ステータスは常に 200（GAS の制約）。
- サーバー側で必ず `https://api.line.me/oauth2/v2.1/verify` に id_token と client_id を送って検証し、返ってきた `sub` を userId として使う。クライアントが送ってきた userId は信用しない。
- 最初の API 呼び出しで users に upsert し、last_active_at を更新する。

| action | 入力 | 出力 data |
|---|---|---|
| `getState` | – | `{notifyEnabled, contracts:[...], reminders:[...]}` |
| `addContract` | `{carrier, programCode, purchaseDate}` | `{contract, reminders}`。版が見つからなければ `ok:false, error:"NO_VERSION"` |
| `addReminder` | `{kind:"option"\|"discount"\|"custom", name/label, freeUntil/endYm/dueDate}` | `{reminder}` |

`addContract` と `addReminder` は、保存の前にサーバー側でプロフィール API（`GET /v2/bot/profile/{userId}`）を呼び、404（友だちでない・ブロック中）なら `ok:false, error:"NOT_FRIEND"` を返して保存しない。これで「データがある人は必ず友だち」が成り立つ。getState / setNotify などでは呼ばない。
| `deleteContract` | `{contractId}` | `{}`（紐づく reminders も消す） |
| `deleteReminder` | `{reminderId}` | `{}` |
| `setNotify` | `{enabled}` | `{}` |
| `deleteAll` | – | `{}`（users を含め、本人のデータをすべて削除） |

他人のデータは操作できないよう、必ず line_user_id で絞り込むこと。

## LINE Webhook（gas/webhook.js）
- doPost の body に `events` があれば Webhook として扱う。
- GAS では `X-Line-Signature` ヘッダーを読めないため、署名検証はできない。代わりに次のように対策する：
  - `unfollow`：users に登録がある人について、プロフィール API（`GET /v2/bot/profile/{userId}`）が 404 を返したら、すぐにそのユーザーのデータをすべて削除する（偽の unfollow イベントで他人のデータを消されないため）。友だちでない人は登録できない（NOT_FRIEND）ので、404 はブロックの確かな証拠になる。例外は設けない
  - `follow`：users は作らない（同意前に userId を保存しないため。作成は最初の API 呼び出し時）。reply で「ようこそ」と LIFF リンクを返すだけ
  - 偽 Webhook 対策：1リクエスト最大10イベント、webhookEventId で重複除去、Webhook 経由の UrlFetch は users に登録がある人のイベントで1分120回、ない人のイベントで1分30回まで（別々に数える）、replyToken は32桁の16進数のみ受け付ける
  - `message`（テキスト「一覧」）：reply で期限一覧を返す（Reply は通数に数えない）。それ以外のテキストには、使い方を reply で返す
- replyToken は偽物だと LINE 側で失敗するので、それで実害はない

## 毎日の通知（gas/notify.js）
- `dailyNotify()` を毎日 9 時（JST）の時間主導トリガーで実行する。
- 今月の送信数が 150 を超えていたら `degraded = true` にする。180 を超えたら ADMIN_USER_ID に警告を送る（その月に1回だけ）。
- 通知を ON にしているユーザーごとに `selectDueToday` を実行し、1通にまとめて push する。送信に成功したら sent_log と send_log を更新する。
- 毎月1日：checked_at が 90日以上前の版があれば、ADMIN_USER_ID に知らせる。
- 毎日：last_active_at が 365日以上前のユーザーのデータを削除する。

## LIFF 画面（liff/）
- `config.js`：`window.APP_CONFIG = {LIFF_ID: "", GAS_URL: "", PLANS_URL: "../data/plans.json", LINE_ADD_FRIEND_URL: ""}`
- `calc.js`：期限計算（logic.js と同じ規則）。ブラウザでは `window.Calc`、Node では `module.exports`
- 友だち確認：LIFF の初期化後に `liff.getFriendship()` を呼び、友だちでなければ登録画面の代わりに「通知を受け取るには、公式アカウントの友だち追加が必要です」と追加ボタン（`LINE_ADD_FRIEND_URL` を `liff.openWindow` で開く）を出す。API が `NOT_FRIEND` を返したときも同じ案内を出す
- 画面（1ページの SPA、タブかセクションで切り替え）：
  1. 初回の同意（利用規約・プライバシーポリシーへのリンクとチェックボックス。同意済みかどうかは localStorage に保存）
  2. 一覧：期限の近い順。「要確認」バッジ、.ics ダウンロード（全件 / 1件ずつ）、削除
  3. 追加：端末プログラム（キャリア → プログラム → 購入日。登録前にプレビューを表示）、無料オプション（名前、無料期間の終了日。補助ボタン「初月無料＝加入月の月末」「○日間無料」）、割引終了（名前と終了月）、自由入力（名前と日付）
  4. 割高診断：月額料金の帯とデータ使用量の帯を選ぶ → plans.json の mvno_bands と比べて、節約できる額の目安を出す。「PR」表記と根拠（データの日付・計算方法）を示す。affiliate_links は url があるものだけ表示する。サーバーへの送信・保存はしない
  5. 設定：通知の ON/OFF、全データ削除（確認ダイアログあり）
- 期限の計算結果はサーバーから返ってきたものを表示する。プレビュー用の計算は、plans.json を使って画面側でも簡易に行ってよい。
- `LIFF_ID` が空の場合、または URL に `?demo=1` がある場合は「デモモード」にする。API を呼ばず、友だち確認もせず、データは localStorage に保存して動かす（作者が動作を確認するため）。
- `LIFF_ID` があれば、通常のブラウザでも LIFF として動かす（未ログインなら `liff.login()`）。`liff.init` に失敗したら「読み込みに失敗しました。LINE を再起動してください」と表示し、デモモードにはしない。
- スマホ優先のレスポンシブ。外部ライブラリは LIFF SDK（`https://static.line-scdn.net/liff/edge/2/sdk.js`）だけ。
- 免責文「情報は◯年◯月時点。必ず公式サイトで確認を」を常に表示する。
