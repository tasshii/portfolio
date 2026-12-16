# 実装仕様（MVP）— 全担当の共通契約

企画は `PLAN.md`。この文書は実装の取り決め。変更するときは全担当に影響するので、必ずメイン（統括）に相談すること。

## 2つの版（2026-12-16〜）
- **カレンダー版（標準）**：`liff/config.js` の `NOTIFY_MODE: "calendar"`（または `LIFF_ID` が空）。画面はブラウザの中だけで動き、データは端末の localStorage にだけ保存する。API（GAS）も LINE も呼ばない。期限のお知らせは、利用者が「カレンダーに追加」した予定の通知（.ics の VALARM）で届く。公開に必要なのは静的なファイルの配信（Cloudflare Pages）だけ。詳しくは下の「カレンダー版」。
- **LINE 版（任意）**：`NOTIFY_MODE: "line"` かつ `LIFF_ID` あり。以下の「スプレッドシート」「LIFF → GAS API」「LINE Webhook」「毎日の通知」は LINE 版だけの取り決め。LINE の無料枠（月200通）が小さいため標準から外したが、コードは残し、設定で戻せるようにしている。

## ディレクトリ
```
sumaho-kigen/
  PLAN.md / SPEC.md / README.md
  data/plans.json        … キャリアのプログラム定義と格安SIMの価格帯（Cloudflare Pages で公開）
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
  liff/                  … 画面（Cloudflare Pages で公開する静的ファイル）
    index.html, app.js, style.css, config.js, privacy.html, terms.html
    calc.js              … 期限計算（logic.js と同じ規則。Node でテストする）
    ics.js               … .ics と Google カレンダーのリンク（純粋関数。Node でテストする）
    backup.js            … データの書き出し・読み込みの確認（純粋関数。Node でテストする）
  test/                  … Node のテスト（`cd sumaho-kigen && node --test test/*.test.js`。ディレクトリを渡すと失敗する）
  docs/SETUP.md          … 利用者（作者）向けの登録・デプロイ手順
```
リポジトリのルートを Cloudflare Pages で公開する（ビルドなし、本番ブランチは main。GitHub Pages は商用目的の利用制限があるため使わない）。そのため LIFF の URL は
`https://<project>.pages.dev/sumaho-kigen/liff/`、plans.json は `.../sumaho-kigen/data/plans.json` になる。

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
- `shipping.arrival` は `next_month_end`（申込の翌月末必着）、`next_month_end_assessed`（申込の翌月末までに**回収と査定が完了**。届くだけでは足りない。日付は next_month_end と同じ。2026-12-13 追加：ソフトバンクの2プログラム）、`next_month_15`（申込の翌月15日までに返送。公式が必着かどうかを書いていないので「必着」とは書かない）、`next_month_25`（申込の翌月25日まで（発送か到着かは公式に書いていない。早めに送るよう案内する）。店頭に持ち込む場合は申込の翌月末まで。2026-12-13 追加：au＋と UQ 通常版。au 無印は25カ月目のうちの回収が条件なので unknown にして、郵送・店頭の期限は user_note で案内する）、`unknown` のいずれか。
- `verified: false` の版は、画面に「要確認」と出す。
- プログラムに `input_base: "join_ym"` があるときは、購入日ではなく、契約画面で確認した**加入年月（YYYY-MM）**を基準にする（2026-12-10〜 ドコモ通常版「いつでもカエドキプログラム」）。`input_note` は入力欄の説明文。加入年月がない・確認できないときは推定で計算せず、確認した日付を自由入力（custom）で登録してもらう。
- ウィンドウの `kind: "milestone"` は「その月が目安」という意味で、返却手続きの最終期限ではない（type: return_milestone。label は「{n}か月目（YYYY年M月）＝{window.label}」）。
- `shipping.separate_item: true` のときは、郵送の条件を label に付けず、「その月に申し込んだ場合の郵送の期限」を type: return_shipping の別項目にする（next_month_end → 申込月の翌月末「郵送返却の到着期限」、next_month_end_assessed → 翌月末「回収・査定の完了期限」、next_month_15 → 翌月15日「郵送返却の返送期限」、next_month_25 → 翌月25日「郵送返却の期限（…。早めに発送。店頭は申込の翌月末まで）」。label は `shippingItemLabel`。notify_offsets は [7, 0]）。
- 年月で計算する月に版の切り替えがある（候補が2つ以上）ときは、推定で選ばず、利用者に加入日の期間を選んでもらう。
- `affiliate_links` の url が空なら、そのリンクは表示しない（ASPの審査が通るまでは空）。
- トップレベルの `carriers`：`[{code, name}]`。キャリア選択の表示順（docomo, au, softbank, rakuten, uq, ymobile）。各プログラムの `carrier` / `carrier_name` はここの `code` / `name` と一致させる。
- 2026-12-10 追加（UQ mobile・ワイモバイル。条件は依頼者の指示によるもので、公式ページは未確認。verified はすべて false）：
  - 版の `effective_period_unverified: true`：適用期間が未確認。`effective_from: "2000-01-01"` / `effective_to: null` は期間で絞り込まないための技術的な値で、事実ではない。
  - ウィンドウの `show_month: true`（from_month のウィンドウ）：label を「{program.name}：{n}か月目（YYYY年M月）＝{window.label}」にする。
  - ウィンドウの `start_text`（任意。from_month だけのウィンドウ）：開始の当日の通知文。reminder の start_text に写して保存し、formatDigest が共通の文「今日からお得に返却できます」の代わりに使う。全員に当てはまるとは限らない開始（例：ソフトバンク（旧）はタイプで13か月目か25か月目か変わる）に付ける。
  - ウィンドウの `kind: "estimate_only"`：表示専用の目安。reminder は作らない（保存・通知・カレンダーに使わない）。`estimateWindows` で `[{label, n, ym}]` を得る。
  - プログラムの `manual_only: true` と `manual_note`：計算しない（versions は []）。画面は manual_note を出し、確認した日付を自由入力（custom）で登録してもらう。API の addContract は `MANUAL_ONLY` を返す。
  - プログラムの `input_base: "confirmed_dates"`：購入日から期限を計算せず、契約画面で確認した日付（特典の受付開始日・返却の申込日）から作る。版の `confirmed: {start_label, apply_arrival}` を使う（apply_arrival は shipping.arrival と同じ値）。
  - 該当：`uq_smatoku` / `uq_smatoku_plus`（13か月目＝利用できるようになる月、25か月目＝最終回分が不要になる回収の区切り（kind: milestone）。2026-12-13 に公式で確認し、通常版の郵送は next_month_25、＋は公式に具体的な期限がないので arrival: unknown）、`uq_kaetoku`（manual_only）、`ymobile_shintoku_a`（confirmed_dates。25か月目は estimate_only の目安で、請求月の締め日が未確認のため暦月で数えた参考値）。
  - source_url は依頼者（公開前レビュー）が示した公式ページの URL。この作業環境からは開けず未確認のため、checked_at は null・verified は false（findStaleVersions は checked_at がない版を毎月作者に知らせる）。
- 2026-12-13：全プログラムの条件を公式ページで照合し直した（checked_at はすべて 2026-12-13）。`verified: true` は、アプリが使う項目をすべて公式で確認できた版だけ（現在はドコモ 2026-03 版のみ）。ほかは notes に未確認の点を書いてある。ソフトバンクの2プログラムは購入日が属する請求月＝1か月目（anchor: purchase_month_as_1）。ソフトバンク（旧）は、どのタイプかで特典を使える月が違う（13か月目＝バリュー・早トクオプション付きプレミアム、25か月目＝スタンダード・オプションなしプレミアム）ので、開始の窓（return_start）を2つにして label にタイプを書く（期限のお知らせにはしない）。開始の当日の文は start_text「今日から使える場合があります（タイプによって13か月目または25か月目から）」。プログラムの版の任意項目 `source_url_terms`（提供条件書など）は表示には使わない。

## 期限計算（gas/logic.js、純粋関数）
以下をグローバル関数として定義する（Apps Script でも Node の `vm` でも読めるよう、`module.exports` は `if (typeof module !== 'undefined')` で囲む）。

- `monthIndexToYm(purchaseYm, n, anchor)` → `YYYY-MM`
- `findVersion(program, purchaseDate)` → 加入日（`YYYY-MM-DD`）に当てはまる version、なければ null
- `buildProgramReminders(program, base, versionCode?)` → reminder の配列（id は付けない）。base は `input_base` に従い、加入年月（YYYY-MM）か購入日（YYYY-MM-DD）。形式が違えば空配列。versionCode を渡すと、候補の中からその版で計算する（候補にない版なら空配列）
- `findVersionCandidates(program, base)` / `pickVersion(program, base, versionCode)` / `shippingArrivalDate(applyYm, arrival)`（next_month_end と next_month_end_assessed は翌月末、next_month_25 は翌月25日を返す。発送か到着かは言い切らない） / `shippingItemLabel(prefix, applyYm, arrival)`
  - `to_month` があるウィンドウ：`due_date` = その月の末日、`type: "return"`、label「{program.name}：{window.label}」＋郵送条件（next_month_end→「（郵送は申込の翌月末必着）」、next_month_end_assessed→「（申込の翌月末までに回収・査定完了が必要）」、next_month_15→「（郵送は申込の翌月15日までに返送）」、next_month_25→「（郵送は申込の翌月25日まで。届くまでの日数を見込んで早めに。店頭は申込の翌月末まで）」）、`notify_offsets: [30, 7, 0]`
  - `from_month` だけのウィンドウ：`due_date` = その月の1日、`type: "return_start"`、label「{program.name}：{window.label}」、`notify_offsets: [0]`。window.start_text があれば `start_text` も付ける
  - 版が見つからない場合は空配列を返す。呼び出し側（UI）が日付の手入力に切り替える
- manual_only のプログラムと input_base: confirmed_dates のプログラムでは `buildProgramReminders` は空配列。kind: estimate_only のウィンドウはスキップする
- `programInputBase(program)` → `'join_ym'` / `'confirmed_dates'` / `'purchase_date'`。`isManualOnly(program)` → boolean
- `estimateWindows(program, purchaseDate, versionCode?)` → estimate_only のウィンドウの目安 `[{label, n, ym}]`（表示専用）
- `buildConfirmedReminders(program, {startDate, applyDate}, versionCode?)`（confirmed_dates のプログラムだけ。それ以外は空配列）
  - `{type: "return_start", label: "{name}：{confirmed.start_label}", due_date: startDate, notify_offsets: [7, 0]}`
  - applyDate があれば `{type: "return_collection", label: "{name}：回収・査定完了期限（YYYY年M月D日に申し込んだ場合）", due_date: 申込月の翌月末（confirmed.apply_arrival）, notify_offsets: [7, 0]}` も返す
  - startDate が不正、applyDate が不正または startDate より前なら空配列
  - 通知文では return_collection は通常の期限と同じ表示（「今日が期限です」「あと◯日」）
- `findSameConfirmedContract(contracts, reminders, programCode, startDate, purchaseDate?)` → 同じ端末の契約（複数なら created_at が最も古いもの）、なければ null。purchaseDate と contract.purchase_date が両方あって違えば対象外
- `planApplyDate(program, startDate, applyDate, existingCollection, versionCode?)` → `{action: 'add'|'update'|'none', fields}`。回収・査定完了期限を作れないときは `{action: 'none', fields: null}`
- `liff/calc.js` は上の関数を同じ規則・同じ結果で持つ（test/calc-parity.test.js・test/uq-ymobile.test.js で突き合わせる）
- `buildOptionReminder({name, freeUntil})` → `type: "option_cancel"`、`due_date = freeUntil`、`notify_offsets: [3, 0]`
- `buildDiscountReminder({name, endYm})` → `type: "discount_end"`、`due_date` = 終了月の1日、`notify_offsets: [30, 0]`
- option の label は `「{name}」の無料期間の終了日`、discount は `「{name}」の割引の終了月`
- `buildCustomReminder({label, dueDate})` → `type: "custom"`、`notify_offsets: [3, 0]`
- `selectDueToday(reminders, todayStr, degraded)` → 今日通知すべきものを `[{reminder, offset}]` で返す
  - 条件：`daysBetween(today, due_date) ∈ notify_offsets`、`status === "active"`、`sent_log` にその offset がまだない
  - `degraded` が true のときは、各 reminder の最小の offset だけを対象にする
- `formatDigest(items, todayStr)` → 1通にまとめた通知文（文字列）。最後に「一覧は『一覧』と送信」「情報は公式で確認」を添える。return_start の当日は start_text（空なら「今日からお得に返却できます」）
- `formatList(reminders, todayStr)` → 『一覧』への返信。期限は「あとN日」「今日が期限です」、開始（return_start）は「N日後から」「今日から」、目安（return_milestone）は「目安」
- `daysBetween(a, b)`、`addDays`、`lastDayOfMonth(ym)` などのヘルパー

## スプレッドシート（gas/store.js）
シート名と列（1行目がヘッダー）：
- `users`: line_user_id, created_at, notify_enabled, last_active_at
- `contracts`: contract_id, line_user_id, carrier, program_code, version, purchase_date, created_at
- `reminders`: reminder_id, line_user_id, contract_id, type, label, due_date, notify_offsets(JSON), sent_log(JSON配列), status, created_at, start_text（開始の当日の通知文。なければ空。2026-12-13 に最後の列として追加）
- reminders は登録したときに計算して保存する。あとで plans.json を直しても、保存済みの reminders は計算し直さない（直した内容は、登録し直した分から反映される）
- `send_log`: month(YYYY-MM), count

ID は `Utilities.getUuid()`。書き込みは `LockService.getScriptLock()` で排他する。

## スクリプトプロパティ
`CHANNEL_ACCESS_TOKEN`（Messaging API）、`LIFF_CHANNEL_ID`（LINEログインチャネルID。IDトークン検証の client_id）、`LIFF_URL`、`PLANS_URL`、`ADMIN_USER_ID`（作者の LINE userId。警告の送り先）、`ADMIN_EMAIL`（任意。エラーのお知らせのメール送り先）。
プログラムが自分で使うもの：`NOTIFY_RUN`（その日の通知の進み具合の JSON）、`WARNED_MONTH`、`ALERTED_<種類>`（エラーのお知らせを送った日）、`BACKUP_SLOT_0〜2`（バックアップの日付）

## LIFF → GAS API（gas/api.js）
- 呼び出し方：`fetch(GAS_URL, {method: "POST", headers: {"Content-Type": "text/plain;charset=utf-8"}, body: JSON.stringify({action, idToken, ...})})`
  - text/plain にするのは CORS のプリフライトを避けるため。
- レスポンス：`{ok: true, data}` または `{ok: false, error: "メッセージ"}`。HTTP ステータスは常に 200（GAS の制約）。
- サーバー側で必ず `https://api.line.me/oauth2/v2.1/verify` に id_token と client_id を送って検証し、返ってきた `sub` を userId として使う。クライアントが送ってきた userId は信用しない。
- 最初の API 呼び出しで users に upsert し、last_active_at を更新する。
- IDトークンは、先に手元で payload の形・aud・iss（`https://access.line.me`）・exp・sub を確かめ（`precheckIdToken`）、LINE の verify API で確かめたものはトークンの SHA-256 をキーに期限まで（最長6時間）CacheService に置く。
- 回数制限（CacheService で数える）：キャッシュにないトークンを verify API に確かめに行く回数は全員の合計で1分60回・1時間400回まで（UrlFetch の1日の上限を残すため）、確認のあとは1人あたり1分30回・1時間300回まで。超えたら `RATE_LIMITED`。
- 想定外のエラーは `SERVER_ERROR` を返し、作者にお知らせする（1日1回まで。userId は書かない）。

| action | 入力 | 出力 data |
|---|---|---|
| `getState` | – | `{notifyEnabled, contracts:[...], reminders:[...]}` |
| `addContract` | `{carrier, programCode, purchaseDate}`（`input_base: join_ym` のプログラムは `{carrier, programCode, joinYm, version?}`） | `{contract, reminders}`。版が見つからなければ `NO_VERSION`、加入年月が必要なのに無ければ `NEED_JOIN_YM`、候補の版が2つ以上で version が無い・候補外なら `NEED_VERSION`。join_ym のとき contracts.purchase_date には YYYY-MM を保存する。manual_only のプログラムは `MANUAL_ONLY`。`input_base: confirmed_dates` のプログラムは `{carrier, programCode, startDate, applyDate?, purchaseDate?, version?}`：startDate がなければ `NEED_CONFIRMED_DATE`、applyDate は startDate 以降、purchaseDate は未来でない正しい日付（不正なら `BAD_REQUEST`）。版は `pickVersion(program, purchaseDate \|\| startDate, version)`、reminders は buildConfirmedReminders、contracts.purchase_date は purchaseDate（なければ空文字）。**同じ端末**（同じユーザー・同じ program_code・return_start の due_date が同じ受付開始日。ただし新しい入力の purchaseDate と既存の contract.purchase_date がどちらも空でなく違うときは別の端末。`findSameConfirmedContract`）の登録があれば新しい契約は作らず、applyDate があれば setApplyDate と同じ処理をして `{contract, reminders, merged: true}`、なければ既存をそのまま `merged: true` で返す（purchaseDate・version は既存のまま） |
| `setApplyDate` | `{contractId, applyDate}` | `{contract, reminders}`（その契約の reminders）。本人の契約でない・confirmed_dates のプログラムでない・return_start がなければ `NOT_FOUND`。applyDate が不正・受付開始日より前なら `BAD_REQUEST`。`planApplyDate` に従い、回収・査定完了期限（return_collection）を追加（add）、内容が同じなら何もしない（none。sent_log を保持）、違えば同じ行を更新（update。sent_log は []、status は active に戻す）。保存前に NOT_FRIEND の確認を行う。受付開始日の reminder だけを消した登録は NOT_FOUND になるので、端末プログラムごと削除して登録し直す。addContract（confirmed_dates）と setApplyDate は、友だち確認（UrlFetch）をロックの外で先に済ませ、同じ端末を探すところから書き込むところまでを1つの `withLock_`（再入可能）の中で行う |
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
- その日の進み具合は `NOTIFY_RUN` に保存し、動かすかどうかは `planNotifyRun`、終わったあとは `finishNotifyRun`（logic.js）で決める。
- その日の1回目の最初に `backupSheets`（store.js）で4シートを非表示シート `bk{0,1,2}_*` に写す（日ごとに順番に上書きし、直近3日分が残る）。続けて `clearStaleBackups` で、3日より古い写しと日付の記録がない（書きかけの）写しの中身を消す。
- 今月の送信数が 150 を超えていたら `degraded = true` にする。その日に一度縮退したら `NOTIFY_RUN` に残し、やり直しでも縮退のまま送る。180 を超えたら ADMIN_USER_ID に警告を送る（その月に1回だけ）。
- 通知を ON にしているユーザーごとに `selectDueToday` を実行し、1通にまとめて push する。送信に成功したら sent_log と send_log を更新する。1人の失敗（例外を含む）は数えて、次の人へ進む。
- push には、人・日付・内容から作った `X-Line-Retry-Key`（`notifyIdentity` → SHA-256 → `retryKeyFromBytes`）を付ける。LINE が 409（同じキーで受付済み）を返したら送信済みとして扱う。
- 4分30秒を過ぎたら途中でやめる。送れなかった人がいる・途中でやめたときは、`dailyNotifyResume` の一回限りのトリガーを予約して同じ日のうちに続きをする（時間切れは1分後、失敗は30分後。1日4回まで）。強制終了に備えて、毎回の最初に10分後のやり直しを予約しておき、終わったら入れ直す。4回で終わらなければ作者に知らせる。ロックが空かなかったときは1分後のやり直しを予約する。やり直しの予約に失敗したときも作者に知らせる。送ったあと sent_log の記録に失敗した人も「送れなかった人」に数え、やり直しで同じキーを送って（409）記録する。
- 送り終えたら：毎月1日は checked_at が 90日以上前の版を ADMIN_USER_ID に知らせ、毎日 last_active_at が 365日以上前のユーザーのデータを削除する。失敗しても同じ日にはやり直さず、作者に知らせる。
- 作者へのエラーのお知らせ（`alertAdmin_`）は ADMIN_EMAIL があればメール、なければ月5通まで・今月150通未満のときだけ ADMIN_USER_ID に LINE で送る。同じ種類は1日1回まで（送る前に印を付ける）。
- 行の削除（`removeWhere_`）は、2行目から最後の行までを「残す行＋空の行」で1回で書き直す。行を足すときは、シートの行数が足りなければ先に増やす（`ensureRows_`）。契約の削除は reminders を先に消す。

## カレンダー版（liff/。標準）
- 版の判定：`calendarMode = !(NOTIFY_MODE === 'line' && LIFF_ID)`。カレンダー版では LIFF SDK を読み込まず、友だち確認・起動画面（launcher）・通知の ON/OFF を出さない。
- 出し分け：index.html の `data-only="line"` / `data-only="calendar"` の要素を、起動時に `applyModeVisibility()` が出し分ける。カレンダー版の画面には「LINE」「友だち」「デモ」の語を出さない（test/ics-backup.test.js で確認）。
- 保存：登録データは localStorage の `sumahoKigen.demoState.v1`（名前は以前のデモモードのまま。保存済みのデータを引き継ぐため）に `{notifyEnabled, contracts, reminders}` の形で保存する。登録・削除・申込日の追加は、画面の中の `Local.handle(action, payload)` が gas/api.js と同じ規則で行う（同じ action 名・同じエラーコード）。上限は期限100件。
- カレンダーで確認した印：`sumahoKigen.calendarAdded.v1` に `{reminder_id: {sig: Ics.signature(reminder), date: 追加したときの期限の日}}`（以前の形式の文字列 `{reminder_id: 目印}` も読める）。.ics のダウンロード・コピー・Google カレンダーのリンクを押しただけでは付けない。押したあとに「カレンダーに予定と通知が入ったのを確認しましたか？」（はい／まだ）を一覧の上と「うまく追加できないとき」の画面に出し、「はい」のときだけ付ける。Google のリンクで追加した分には「通知は付かないので自分で足してから『はい』」と出す。日付・名前・通知の日が変わると目印が合わなくなり、「カレンダー未追加」に戻る（申込日の変更など）。
- 古い予定の案内：確認済みの期限の中身が変わったとき（印の sig が今と違う）、または確認済みの期限を削除したときは、「カレンダーに古い予定が残っています」に古い日付と名前を出す（削除・上書きした分は `sumahoKigen.calendarStale.v1` に `[{date, label}]` で残す）。「古い予定を消しました」で閉じる。過ぎた日付のものは出さない。「あと1ステップ」にも赤字で出す。削除の確認文にも「カレンダーの予定は消えない」と書く。
- 一覧：今日以降の期限に「カレンダー未追加」または「カレンダーで確認済み」のバッジ。未追加が1件以上あれば「カレンダーに追加していない期限がN件あります」と「未追加の分をカレンダーに追加」を出す。
- 登録した直後：一覧の先頭に「あと1ステップ：カレンダーに追加」を出す（このアプリは通知を送らず、追加しないとお知らせが届かないことを説明）。ボタン1つで、いま登録した期限（今日以降のもの）の .ics を開く。申込日を追加・変更して回収・査定完了期限が増えた・変わったときも出す。
- 一覧の上のまとめて追加のボタン：まずはカレンダーで確認していない今日以降の期限だけ（重複を避ける）。全部確認済みのときだけ、「すでにカレンダーにある予定は、もう1件増えることがあります」と確かめてから今日以降の全部。期限が過ぎたものは入れない。
- うまく追加できないとき（ダイアログ）：.ics をもう一度ダウンロード／Google カレンダーに1件ずつ（リンク。**この方法では通知を設定できない**と画面に書く）／.ics の内容をコピー。LINE の中のブラウザと、iPhone のホーム画面から開いたとき（ダウンロードが届かないことが多い）は、最初からこのダイアログを出す。どの方法でも、押しただけでは印を付けず、上の確認の質問を出す。Google のリンクは参照元を送らない（`noreferrer`／`referrerpolicy="no-referrer"`）。
- .ics（`liff/ics.js`）：
  - 終日イベント（`DTSTART;VALUE=DATE` と翌日の `DTEND`）、`UID:{reminder_id}-{Ics.signature(reminder)}@sumaho-kigen`（内容が変われば別の予定になる）、`TRANSP:TRANSPARENT`、行末 CRLF、1行75オクテットで折り返し（マルチバイト文字の途中で切らない）、TEXT は `\ ; , 改行` をエスケープし、ほかの制御文字は消す。
  - 通知（VALARM、`ACTION:DISPLAY`）は reminder の `notify_offsets` ごとに1つ（重複・不正な値は除く。ない場合は 30・7・0日前）。開始の日（`return_start`）はカウントダウンにせず、当日の1つだけ（文は start_text）。
  - 時刻は「N日前の朝9時（端末の時刻）」。TRIGGER は終日の開始（0:00）からの相対で、当日 `PT9H`、1日前 `-PT15H`、N日前 `-P{N-1}DT15H`（7日前 `-P6DT15H`、30日前 `-P29DT15H`）。iPhone のカレンダーが終日の予定の通知を書き出すときと同じ形で、RFC 5545 で書ける形（`-P30DT-9H` のような符号の混在は書けない）。理由と制限は docs/SETUP.md「カレンダーの通知（VALARM）」。
  - 書き出す日（今日）より前になる通知は付けない（過去の通知が一度に鳴らないように）。前の日までの通知が1つも残らないときは、前日の朝9時が今日以降なら「1日前」（`-PT15H`）を足す（当日の通知も残す。開始の日は除く）。画面の「通知：…」は同じ関数（`Ics.alarmDays` / `selectAlarms`）から作るので、ファイルの中身と必ず一致する。
- データの書き出し・読み込み（設定。`liff/backup.js`）：
  - 書き出し：`{format: "sumaho-kigen-backup", version: 1, exported_at, contracts, reminders, calendar_added}` の JSON をファイルで保存（できない環境ではコピー用のダイアログ）。
  - 読み込み：ファイル選択または貼り付け。`Backup.parse` が形式・版・件数（期限100件・契約100件まで）・ID（英数字とハイフン64文字まで、重複なし）・キャリアとプログラムのコード・期限の種類・名前（300文字まで、空と制御文字は不可）・日付（実在する日、2000〜2100年）・通知の日（0〜366の整数、1〜5個、重複なし）・契約とのつながり・確認済みの印（`{sig: 8桁の16進数, date}`、または以前の形式の8桁の文字列）を確かめ、1つでもおかしければ全体を読み込まない。知らない項目は捨て、決まった項目だけで作り直す。名前の表には `Object.create(null)` を使い、`toString` などの ID がすり抜けないようにする。読み込む前に、置き換える件数を示して確認する。確認済みの印があるときは「この端末のカレンダーに前の予定（通知つき）がすでに入っていますか？」を聞き、「入っていない」なら印を引き継がない。
  - 設定画面に、ブラウザのデータを消したり端末を替えたりすると登録が消えること、Safari ではしばらく開かないとデータが消えることがあること、書き出して保管することを書く。起動時に `navigator.storage.persist()` を頼む（失敗しても無視）。
- 保存に失敗したとき（容量オーバーなど）：画面に「この端末に保存できませんでした…」を出す（`api` の `.catch`、印の保存）。
- 設定：「お知らせのしくみ」の説明（期限を削除してもカレンダーの予定は消えない）、データのバックアップ、「すべてのデータを削除」（端末のデータと追加済みの印を消す）。通知の ON/OFF は出さない。
- 規約・ポリシー（terms.html / privacy.html）はカレンダー版の内容（LINE なし、サーバーに保存しない、localStorage、Cloudflare のアクセス記録、Google カレンダーのリンクを押したときだけ Google に渡す、.ics は端末で作る、アフィリエイトと ASP の Cookie、解析タグなし）。改定したら app.js の `CONSENT_VERSION` を上げる（2026-12-16）。LINE 版に戻すときは、規約・ポリシーも LINE 版の内容に書き直すこと（git の履歴に 2026-12-09 版がある）。

## LIFF 画面（liff/。LINE 版）
- `config.js`：`window.APP_CONFIG = {NOTIFY_MODE: "calendar", PLANS_URL: "../data/plans.json", LIFF_ID: "", GAS_URL: "", LINE_ADD_FRIEND_URL: ""}`。LINE 版は `NOTIFY_MODE: "line"` にして LIFF_ID・GAS_URL・LINE_ADD_FRIEND_URL を入れる
- `calc.js`：期限計算（logic.js と同じ規則）。ブラウザでは `window.Calc`、Node では `module.exports`
- 友だち確認：LIFF の初期化後に `liff.getFriendship()` を呼び、友だちでなければ登録画面の代わりに「通知を受け取るには、公式アカウントの友だち追加が必要です」と追加ボタン（`LINE_ADD_FRIEND_URL` を `liff.openWindow` で開く）を出す。API が `NOT_FRIEND` を返したときも同じ案内を出す
- 画面（1ページの SPA、タブかセクションで切り替え）：
  1. 初回の同意（利用規約・プライバシーポリシーへのリンクとチェックボックス。同意済みかどうかは localStorage に保存）
  2. 一覧：期限の近い順。「要確認」バッジ、.ics ダウンロード（全件 / 1件ずつ）、削除
  3. 追加：端末プログラム（キャリア → プログラム → 購入日。登録前にプレビューを表示）、無料オプション（名前、無料期間の終了日。補助ボタン「初月無料＝加入月の月末」「○日間無料」）、割引終了（名前と終了月）、自由入力（名前と日付）
  4. 割高診断：月額料金の帯とデータ使用量の帯を選ぶ → plans.json の mvno_bands と比べて、節約できる額の目安を出す。「PR」表記と根拠（データの日付・計算方法）を示す。affiliate_links は url があるものだけ表示する。サーバーへの送信・保存はしない
  5. 設定：通知の ON/OFF、全データ削除（確認ダイアログあり）
- 期限の計算結果はサーバーから返ってきたものを表示する。プレビュー用の計算は、plans.json を使って画面側でも簡易に行ってよい。
- LINE 版で URL に `?demo=1` がある場合は「デモモード」にする（右上に「デモモード」のバッジ）。API を呼ばず、友だち確認もせず、データは localStorage に保存して動かす（作者が動作を確認するため）。`LIFF_ID` が空のときは、デモモードではなくカレンダー版として動く。
- `LIFF_ID` があれば、通常のブラウザでも LIFF として動かす（未ログインなら `liff.login()`）。`liff.init` に失敗したら「読み込みに失敗しました。LINE を再起動してください」と表示し、デモモードにはしない。
- スマホ優先のレスポンシブ。外部ライブラリは LIFF SDK（`https://static.line-scdn.net/liff/edge/2/sdk.js`）だけ（カレンダー版では読み込まない）。
- 免責文「情報は◯年◯月時点。必ず公式サイトで確認を」を常に表示する。
