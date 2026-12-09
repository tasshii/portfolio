# セットアップ手順（作者向け）

この手順書どおりに進めると、LINE 公式アカウント・LIFF・Google Apps Script（GAS）・GitHub Pages がつながり、サービスを公開できます。
所要時間の目安は 2〜3 時間です。

> **画面名についての注意**
> LINE Developers コンソールと LINE Official Account Manager の画面名・ボタン名は、2026年時点の公式ドキュメント（「Messaging APIを始めよう」「LIFFを始めよう」）を元に書いています。
> 画面のデザインは変わることがあるため、**画面名が異なる場合があります**。見つからないときは、各公式ドキュメントで最新の手順を確認してください。
> - Messaging API を始めよう: https://developers.line.biz/ja/docs/messaging-api/getting-started/
> - LIFF を始めよう: https://developers.line.biz/ja/docs/liff/getting-started/

## 0. 準備するもの

- LINE アカウント（スマホの LINE アプリ）
- Google アカウント
- GitHub アカウント（このリポジトリを GitHub Pages で公開済みであること）
- メモ帳（途中で出てくる ID や URL を控えます。下の表を写しておくと便利です）

| 控えるもの | どこで使う | 値 |
|---|---|---|
| チャネルアクセストークン（長期） | GAS の `CHANNEL_ACCESS_TOKEN` | |
| LINE ログインチャネルの チャネルID | GAS の `LIFF_CHANNEL_ID` | |
| LIFF ID | `liff/config.js` の `LIFF_ID` | |
| LIFF URL（`https://liff.line.me/<LIFF ID>`） | GAS の `LIFF_URL` | |
| GAS ウェブアプリの URL | LINE の Webhook URL、`liff/config.js` の `GAS_URL` | |
| 公式アカウントの友だち追加 URL（`https://line.me/R/ti/p/@xxxx`） | `liff/config.js` の `LINE_ADD_FRIEND_URL` | |
| 自分の LINE userId | GAS の `ADMIN_USER_ID` | |

> **トークンや ID を GitHub に push しないこと。** `liff/config.js` に書くのは LIFF ID、GAS の URL、友だち追加 URL だけです（どれも公開されても問題ない値です）。チャネルアクセストークンは GAS のスクリプトプロパティにだけ保存します。

---

## 1. LINE 公式アカウントと Messaging API

現在は LINE Developers コンソールから直接 Messaging API チャネルを作ることはできず、**先に LINE 公式アカウントを作り、そこで Messaging API を有効にする**流れです。

### 1-1. LINE 公式アカウントを作る

1. 「LINE Official Account Manager」（https://manager.line.biz/ ）を開き、「LINE公式アカウントをはじめる」などのボタンから作成を始める。
2. ビジネスID でログインする（LINE アカウントまたはメールアドレスで登録できます）。
3. アカウント名・業種などの必須項目を入力して作成する。
4. 料金プランは **コミュニケーションプラン**（無料、月200通まで）のままにしておく。

### 1-2. Messaging API を有効にする

1. LINE Official Account Manager で作成したアカウントを開く。
2. 右上の「設定」→ 左メニューの「Messaging API」を開く。
3. 「Messaging APIを利用する」をクリックする。
4. プロバイダーを選ぶ（初めてなら新規作成。名前は自分の屋号や「スマホ期限」など）。
   - **プロバイダーは後から変更できません。** 手順 2 の LINE ログインチャネルも **同じプロバイダー** に作ります（別のプロバイダーだと userId が一致せず、動きません）。
5. プライバシーポリシー・利用規約の URL は空欄で進めて構いません（あとで `liff/privacy.html` と `liff/terms.html` の URL を入れられます）。

### 1-3. 応答設定（自動応答を止め、Webhook を使う）

LINE Official Account Manager の「設定」→「応答設定」で、次のようにします。

| 項目 | 設定 |
|---|---|
| 応答メッセージ | **オフ** |
| あいさつメッセージ | **オフ**（ようこそメッセージは GAS が送ります） |
| Webhook | **オン** |
| チャット | オフ（オンにすると自動応答と競合することがあります） |

### 1-4. チャネルアクセストークン（長期）を発行する

1. LINE Developers コンソール（https://developers.line.biz/console/ ）にログインする。
2. 1-2 で選んだプロバイダー → 作成されたチャネル（Messaging API）を開く。
3. 「Messaging API設定」タブを開き、いちばん下の「チャネルアクセストークン（長期）」の「発行」を押す。
4. 表示された長い文字列を控える（→ `CHANNEL_ACCESS_TOKEN`）。

> 公式は「任意の有効期間を指定できるチャネルアクセストークン v2.1」を推奨していますが、GAS で扱いやすいのは長期トークンなので、ここでは長期トークンを使います。漏れた場合は同じ画面で「再発行」すれば古いものは無効になります。

同じ「Messaging API設定」タブに **QR コード** があります。後で友だち追加に使います。

### 1-5. 友だち追加 URL を控える

LIFF は、友だち追加していない人には登録画面の代わりに「友だち追加のお願い」を表示し、そのボタンでこの URL を開きます。

1. 同じ「Messaging API設定」タブの「ボット基本ID」（`@` で始まる ID。例 `@123abcde`）を確認する。
2. 友だち追加 URL は `https://line.me/R/ti/p/<ボット基本ID>`（例 `https://line.me/R/ti/p/@123abcde`）です（→ `LINE_ADD_FRIEND_URL`）。
   - LINE Official Account Manager の「友だち追加ガイド」→「URLを作成」に表示される URL でも構いません。
3. スマホのブラウザでこの URL を開き、公式アカウントの友だち追加画面が出ることを確かめる。

---

## 2. LINE ログインチャネルと LIFF アプリ

LIFF アプリは Messaging API チャネルには追加できないため、**LINE ログインチャネル**を別に作ります。

### 2-1. LINE ログインチャネルを作る

1. LINE Developers コンソールで、**1-2 と同じプロバイダー**を開く。
2. 「新規チャネル作成」→「LINEログイン」を選ぶ。
3. 入力する項目（例）：
   - 地域：日本
   - チャネル名：サービス名（例「スマホ期限リマインダー」）。LINE の同意画面に表示されます
   - チャネル説明：短い説明
   - アプリタイプ：**ウェブアプリ** にチェック
   - メールアドレス：自分の連絡先
4. 規約に同意して作成する。
5. 「チャネル基本設定」タブにある **チャネルID**（数字）を控える（→ `LIFF_CHANNEL_ID`）。

### 2-2. Messaging API チャネル（公式アカウント）とリンクする

LIFF を開いたときに公式アカウントの友だち追加を促せるようにします。LIFF の画面は `liff.getFriendship()` で友だちかどうかを確かめるので、**このリンクは必須**です。

1. LINE ログインチャネルの「チャネル基本設定」タブで「リンクされたLINE公式アカウント」の「編集」を押す。
2. 手順 1 で作った公式アカウントを選んで「更新」する。

### 2-3. LIFF アプリを追加する

1. LINE ログインチャネルの「LIFF」タブ →「追加」を押す。
2. 次のように入力する。

| 項目 | 値 |
|---|---|
| LIFFアプリ名 | サービス名 |
| サイズ | **Full** |
| エンドポイントURL | `https://<GitHubユーザー名>.github.io/portfolio/sumaho-kigen/liff/`（最後の `/` を忘れずに） |
| Scope | **openid** と **profile** にチェック（`liff.getFriendship()` に profile が必要。表示名などは取得しません。chat_message.write は不要） |
| 友だち追加オプション | **On (normal)**（LIFF を開いたとき、公式アカウントの友だち追加を表示する） |
| Scan QR など | オフのまま |

3. 「追加」を押すと **LIFF ID**（`1234567890-AbCdEfGh` のような形）が表示されるので控える。
4. LIFF URL は `https://liff.line.me/<LIFF ID>` です（→ `LIFF_URL`）。

### 2-4. チャネルを「公開」にする（忘れやすい）

LINE ログインチャネルは作った直後は「開発中」で、**チャネルの管理者・テスターしか LIFF を開けません**。
自分で動作確認が終わったら、チャネル名の横にある「開発中」を押して「公開」に切り替えます（手順 6 の確認後で構いません）。

---

## 3. Google スプレッドシートと Apps Script

### 3-1. スプレッドシートとスクリプトを作る

1. Google ドライブで「新規」→「Google スプレッドシート」を作る。名前は「スマホ期限DB」など。
   - シート（タブ）は自分で作らなくて構いません。後で `setup` が作ります。
2. メニューの「拡張機能」→「Apps Script」を開く。エディタが新しいタブで開きます。
3. 左上の「無題のプロジェクト」をクリックして、プロジェクト名を付ける。

### 3-2. gas/ のファイルを貼り付ける

リポジトリの `sumaho-kigen/gas/` にあるファイルを、同じ名前で作ります。

1. 最初からある `コード.gs` を開き、中身を全部消して `main.js` の中身を貼り付ける。左のファイル一覧で `コード.gs` の「︙」→「名前を変更」で `main` にする（拡張子 `.gs` は自動で付きます）。
2. 「ファイル」の横の「＋」→「スクリプト」で新しいファイルを作り、名前を付けて中身を貼り付ける。これを次のファイルすべてで繰り返す。
   - `logic` ← `logic.js`
   - `api` ← `api.js`
   - `webhook` ← `webhook.js`
   - `store` ← `store.js`
   - `line` ← `line.js`
   - `notify` ← `notify.js`
   - `setup` ← `setup.js`
3. **appsscript.json（マニフェスト）を表示する**
   1. 左端の歯車アイコン「プロジェクトの設定」を開く。
   2. 「『appsscript.json』マニフェスト ファイルをエディタで表示する」にチェックを入れる。
   3. 左端の「<>」（エディタ）に戻ると `appsscript.json` が表示されるので、中身を全部消して `gas/appsscript.json` の中身を貼り付ける。
   4. タイムゾーンが `Asia/Tokyo` になっていることを確認する。
4. 💾（保存）またはキーボードの Ctrl+S（Mac は ⌘+S）で保存する。

> GAS は全ファイルが同じ場所で読み込まれるので、ファイルの並び順は気にしなくて大丈夫です。

### 3-3. スクリプトプロパティを設定する

1. 左端の歯車「プロジェクトの設定」→ いちばん下の「スクリプト プロパティ」→「スクリプト プロパティを追加」。
2. 次の5つを登録して「スクリプト プロパティを保存」を押す。

| プロパティ | 値 |
|---|---|
| `CHANNEL_ACCESS_TOKEN` | 1-4 で控えたチャネルアクセストークン（長期） |
| `LIFF_CHANNEL_ID` | 2-1 で控えた LINE ログインチャネルの チャネルID（Messaging API チャネルの ID ではない） |
| `LIFF_URL` | `https://liff.line.me/<LIFF ID>` |
| `PLANS_URL` | `https://<GitHubユーザー名>.github.io/portfolio/sumaho-kigen/data/plans.json` |
| `ADMIN_USER_ID` | 自分の LINE userId（下の説明を参照） |

**ADMIN_USER_ID（自分の userId）の調べ方**

userId は `U` で始まる33文字の文字列で、LINE ID（@で始まるもの）とは別物です。

- 方法1（簡単）：LINE Developers コンソールで Messaging API チャネルを開き、「チャネル基本設定」タブの下の方にある「あなたのユーザーID」をコピーする。

ADMIN_USER_ID は送信数の警告などの通知先です。空のままでも動きますが、警告が届きません。

### 3-4. setup を実行して権限を承認する

1. エディタで `setup` ファイルを開き、上部の関数の選択欄で **`setup`** を選んで「▶ 実行」を押す。
2. 「承認が必要です」と出たら「権限を確認」→ 自分の Google アカウントを選ぶ。
3. 「Google hasn't verified this app（このアプリは Google で確認されていません）」と出たら、左下の「詳細」→「（プロジェクト名）（安全ではないページ）に移動」→「許可」を押す。
   - 自分で作ったスクリプトなので問題ありません。
4. 実行ログに完了の表示が出たら、スプレッドシートに戻って `users` / `contracts` / `reminders` / `send_log` の4シートができていることを確認する。
5. 左端の時計アイコン「トリガー」を開き、`dailyNotify` が「時間主導型・日付ベース・午前9時〜10時」で登録されていることを確認する。

### 3-5. ウェブアプリとしてデプロイする

1. 右上の「デプロイ」→「新しいデプロイ」。
2. 「種類の選択」の歯車 →「ウェブアプリ」。
3. 次のように設定する。
   - 説明：`v1` など
   - 次のユーザーとして実行：**自分**
   - アクセスできるユーザー：**全員**（「Google アカウントを持つ全員」ではなく「全員」）
4. 「デプロイ」を押す（ここでも承認を求められたら 3-4 と同じ手順で許可）。
5. 表示された **ウェブアプリの URL**（`https://script.google.com/macros/s/……/exec`）を控える（→ `GAS_URL`）。

> URL は `/exec` で終わるものを使います。`/dev` で終わるテスト用 URL は自分しか使えません。

---

## 4. LINE の Webhook URL に GAS の URL を設定する

1. LINE Developers コンソールで **Messaging API チャネル** を開き、「Messaging API設定」タブへ。
2. 「Webhook URL」の「編集」に、3-5 の GAS の URL（`/exec` まで）を貼り付けて「更新」。
3. 「Webhookの利用」を **オン** にする。
4. 「Webhookの再送」「エラーの統計情報」はオフのままで構いません。

**「検証」ボタンについての注意**

GAS のウェブアプリは、POST を受けると処理（doPost）を実行したあと、結果を別の URL（script.googleusercontent.com）へ **リダイレクト（302）** して返します。
LINE の検証は「200 が返ること」を確認するため、**検証が失敗（302 Found など）と表示されることがあります。** この場合でも doPost 自体は実行されていて、実際のメッセージには応答できることが多いです。
ただし LINE がリダイレクトをどう扱うかは公式には確認できていないため、**検証ボタンの結果ではなく、手順 6 の友だち追加で実際に「ようこそ」が届くかどうかで動作を確かめてください。**

---

## 5. liff/config.js を設定して公開する

1. リポジトリの `sumaho-kigen/liff/config.js` を開き、次のように書き換える。

```js
window.APP_CONFIG = {
  LIFF_ID: "1234567890-AbCdEfGh",                                  // 2-3 の LIFF ID
  GAS_URL: "https://script.google.com/macros/s/xxxxxxxx/exec",     // 3-5 の URL
  PLANS_URL: "../data/plans.json",
  LINE_ADD_FRIEND_URL: "https://line.me/R/ti/p/@123abcde"          // 1-5 の URL
};
```

2. コミットして push する。

```bash
git add sumaho-kigen/liff/config.js
git commit -m "LIFF と GAS の設定を追加"
git push
```

3. 1〜2分待ってから、パソコンのブラウザで `https://<GitHubユーザー名>.github.io/portfolio/sumaho-kigen/liff/` を開く。
   - `LIFF_ID` を設定した後は、通常のブラウザで開いても **デモモードにはなりません**。LINE ログインの画面に移り、ログインすると本番の API を使います（友だちでなければ「友だち追加のお願い」が出ます）。
   - 本番のデータに触れずに画面だけ確かめたいときは、URL の最後に **`?demo=1`** を付けて開く（`.../sumaho-kigen/liff/?demo=1`）。右上に「デモモード」と出て、API は呼ばれず、データはそのブラウザの中にだけ保存されます。画面が表示されれば公開は成功です。
   - LINE 内で「読み込みに失敗しました。LINE を再起動してください」と出るときは、`LIFF_ID` とエンドポイント URL を確認する（8 のトラブルシューティング）。
   - `https://<GitHubユーザー名>.github.io/portfolio/sumaho-kigen/data/plans.json` も開けることを確認する。
4. 更新が反映されないときは、GitHub のリポジトリの「Actions」タブで Pages のデプロイが終わっているか確認し、ブラウザで再読み込み（スーパーリロード）する。

---

## 6. 動作確認チェックリスト

スマホの LINE で、次を上から順に確かめます。

- [ ] **友だち追加 → ようこそ**：1-4 の QR コードで公式アカウントを友だち追加すると、「ようこそ」と LIFF のリンクが届く
- [ ] **友だちでないときの案内**：友だち追加していない別のアカウント（またはブロック中の状態）で LIFF を開くと、「友だち追加のお願い」とボタンが出る。ボタンで友だち追加 → 「追加したので続ける」で同意画面に進む
- [ ] **LIFF で登録**：リンクを開く → 同意画面 → 「追加」でキャリア・プログラム・購入日を入れ、プレビューを確認して登録できる
- [ ] スプレッドシートの `users` / `contracts` / `reminders` に行が増えている
- [ ] 無料オプション・割引終了・自由入力も1件ずつ登録できる
- [ ] **「一覧」送信**：トークで「一覧」と送ると、期限の一覧が返ってくる。ほかの文字を送ると使い方が返ってくる
- [ ] **通知テスト**：自由入力で「今日」の日付の期限を登録する → GAS エディタで `notify` を開き、関数 **`dailyNotify`** を選んで「▶ 実行」→ LINE に通知が1通届く。`send_log` の今月の count が増え、`reminders` の `sent_log` に記録される。もう一度実行しても同じ通知は届かない
- [ ] LINE 内で「カレンダーに追加」を押すと、Google カレンダーのリンクと .ics のコピー画面が出る（パソコンのブラウザで `?demo=1` を付けて開くと .ics がダウンロードされる）
- [ ] 設定で通知を OFF にすると、`users` の `notify_enabled` が変わる
- [ ] **ブロック → データ削除**：公式アカウントをブロックすると、`users` / `contracts` / `reminders` から自分の行が消える（ブロックを解除して友だち追加し直すと、また「ようこそ」が届く）
- [ ] 設定の「全データ削除」で自分のデータが消える
- [ ] 確認が終わったら、2-4 の手順で LINE ログインチャネルを「公開」にする。家族や知人のスマホでも LIFF が開けることを確かめる

---

## 7. 更新・運用

### plans.json を更新する

キャリアの条件が変わったら `sumaho-kigen/data/plans.json` を編集します。

1. 該当プログラムの `versions` を確認する。
   - 条件が **加入日から変わる** 場合は、今の版の `effective_to` に改定前日を入れ、新しい版を追加する（古い版は消さない。過去に加入した人の期限計算に使います）。
   - 誤りの修正だけなら、その版の値を直す。
2. 公式ページの本文で確認できたら `verified: true`、`checked_at` を確認した日にする。確認できない値は `verified: false` のままにし、`notes` に何が未確認かを書く。
3. 一番上の `updated_at` と `disclaimer` の日付も更新する。
4. JSON の形が壊れていないか確認してから push する。

```bash
node -e "JSON.parse(require('fs').readFileSync('sumaho-kigen/data/plans.json','utf8'))"
```

- `checked_at` が90日以上前の版があると、毎月1日に ADMIN_USER_ID へ通知が届きます。その版を見直してください。
- すでに登録済みの人の期限は自動では変わりません（登録時に計算した日付が保存されています）。重要な改定のときは、ユーザーに削除・再登録をお願いする案内を検討してください。

### GAS のコードを更新したとき

GAS はコードを保存しただけでは **公開中のウェブアプリに反映されません**。

1. 右上の「デプロイ」→「デプロイを管理」。
2. 今のデプロイを選んで鉛筆アイコン（編集）を押す。
3. 「バージョン」で **「新バージョン」** を選び、「デプロイ」を押す。

こうすると **URL は変わりません**。「新しいデプロイ」を作ると URL が変わってしまい、LINE の Webhook URL と `config.js` の書き換えが必要になるので注意してください。

### 送信数の確認と上限

- コミュニケーションプラン（無料）は **月200通まで** で、超えるとその月は送れなくなります（Reply＝「一覧」などの応答は数えません）。
- 送信数は、スプレッドシートの `send_log` シート（今月の count）か、LINE Official Account Manager の「分析」などで確認できます。
- 月150通を超えると自動で直前の通知だけに絞ります（縮退モード）。180通を超えると ADMIN_USER_ID に警告が届きます。
- 毎月200通に近づくようになったら、有料のライトプランへの変更を検討します（料金は LINE ヤフー for Business の料金ページで確認）。

### その他

- GAS の実行状況とエラーは、エディタ左の「実行数」で見られます。
- スプレッドシートには利用者の userId が入っています。共有設定を「制限付き」のままにし、他人と共有しないでください。

---

### ホーム画面に追加（ショートカット）

設定タブの「ホーム画面に追加」と、最初に期限を登録したときに1回だけ出る案内から使います。**ホーム画面のアイコンは「LINE で開くための入口」です**（追加したアイコンから、ワンタップで LINE のこの画面を開けます）。開いている場所で動きが変わります。

| 開いている場所 | 動き |
|---|---|
| LINE 内（LIFF） | `liff.isApiAvailable('createShortcutOnHomeScreen')` が true なら、`liff.createShortcutOnHomeScreen({ url: "https://liff.line.me/<LIFF ID>" })` でショートカットを作る。false なら「LINE の右上のメニュー（…）→ ホーム画面に追加」の手順と、「ブラウザで開く」ボタンを出す |
| Android の Chrome | `beforeinstallprompt` を受けたときだけ「ホーム画面に追加」ボタンを出し、押すとインストールの確認が出る。受けていなければメニューからの手順を出す |
| iPhone の Safari | 「共有ボタン → ホーム画面に追加 → 追加」の手順を出す（iOS にはインストールのイベントがないため） |
| ホーム画面のアイコンから起動（standalone）・`LIFF_ID` 設定済み | `liff.init` もログインもせず、アイコンと「LINE で開く」ボタン（`https://liff.line.me/<LIFF ID>` へのリンク）だけの起動画面を出す。自動では移動しない（iOS ではタップしないと LINE アプリに移らないことがあるため） |
| ホーム画面のアイコンから起動・`?demo=1` 付きまたは `LIFF_ID` が空 | デモモードで開く。追加のボタンも案内も出さない |

作者が知っておくこと：

- **LINE 内のショートカットは、おそらく使えない前提で考える。** LINE の公式ドキュメントでは `liff.createShortcutOnHomeScreen()` は **LINE ミニアプリ向けの機能で、審査済み（verified）のミニアプリだけ**が使えるとされています（未審査のミニアプリは開発用の内部チャネルでのテストのみ）。このサービスは LINE ログインチャネルの LIFF アプリなので、`isApiAvailable` が false になり、手順の案内が出る可能性が高いです。【要確認】通常の LIFF アプリで使えるかどうか、LINE の右上メニューに「ホーム画面に追加」が出るかどうかは、実機で確かめてください。コンソール側で追加の設定は見つかっていません。
- iOS でショートカットを作るとき、LINE の公式ドキュメントでは「既定のブラウザが Safari ならすべてのバージョン、Chrome なら iOS 16.4 以降で動作。それ以外のブラウザは 16.4 以降でも動作保証なし」とされ、条件に合わないとエラーページが出ます。Android では、一部の端末で既存のショートカットが消えることがあると注記されています。
- ブラウザでホーム画面に追加したアイコンは GitHub Pages の URL（`.../sumaho-kigen/liff/`）を開きますが、`LIFF_ID` を設定済みなら上の起動画面だけを出し、ログインはしません。iOS のホーム画面から開いた Web アプリは Safari と Cookie を共有しないため、そこで LINE ログインをすると元の画面に戻れないおそれがあるからです。
- ホーム画面からではなく普通のブラウザで開いた場合は、これまでどおり LINE ログインに進みます。
- LINE 内の「ブラウザで開く」ボタンは、URL のクエリ（`liff.state` や認可コードなど）を外し、ページの URL（`origin + pathname`）だけを渡します。
- 関係するファイル：`liff/manifest.webmanifest`、`liff/icons/`（`icon.svg` が元の絵。PNG は 192px・512px・180px）、`liff/sw.js`。
- **`liff/sw.js` は最小限の Service Worker です。** Chrome の案内では、メニューからのインストールには不要になった一方、自動で出るインストールの案内（`beforeinstallprompt`）には今も fetch ハンドラーが必要とされているため入れています。キャッシュはせず、同じオリジンの GET だけをそのままネットワークに流します。GAS への POST、LIFF SDK、ほかのドメインへの通信には触りません。LINE 内では登録しません。不要になったら、`app.js` の `registerSw()` の呼び出しを消し、利用者側の登録は `navigator.serviceWorker.getRegistrations()` で外す（消す場合は、中身を空にした `sw.js` を残すほうが安全です）。
- アイコンを描き直したときは、`icon.svg` を編集してから PNG を書き出し直す（Playwright で SVG を表示してスクリーンショットを撮る方法で作っています）。

---

## 8. トラブルシューティング

| 症状 | 確認すること |
|---|---|
| 友だち追加しても「ようこそ」が来ない | ① 1-3 で Webhook がオン、応答メッセージ・あいさつメッセージがオフか ② Webhook URL が `/exec` で終わる最新の URL か ③ 「Webhookの利用」がオンか ④ GAS の「実行数」に doPost があるか、エラーが出ていないか ⑤ スクリプトプロパティ `CHANNEL_ACCESS_TOKEN` が正しいか（前後の空白に注意） |
| 「ようこそ」とは別に自動応答が届く | 1-3 の応答メッセージ・あいさつメッセージがオフになっているか |
| GAS の実行数に何も出ない | ウェブアプリのアクセスが「全員」か。コード更新後に「デプロイを管理」で新バージョンを作ったか |
| LIFF を開くと「400 Bad Request」や真っ白 | LIFF のエンドポイント URL が GitHub Pages の URL と完全に一致しているか（最後の `/`、`https`）。`config.js` の `LIFF_ID` が正しいか |
| 自分は開けるが他の人が LIFF を開けない | 2-4 の LINE ログインチャネルが「開発中」のままになっていないか |
| LIFF で登録すると「認証エラー」など | スクリプトプロパティ `LIFF_CHANNEL_ID` が **LINE ログインチャネル** の チャネルID か。LINE ログインチャネルと Messaging API チャネルが同じプロバイダーか。LIFF の Scope に openid が入っているか |
| LIFF で「通信エラー」 | `config.js` の `GAS_URL` が `/exec` の URL か。GAS の「実行数」でエラーを確認 |
| ブロックしてもデータが消えない | 「Webhookの利用」がオンか。GAS の「実行数」で unfollow の処理にエラーがないか |
| 通知が届かない | `dailyNotify` のトリガーが登録されているか（3-4 の 5）。`users` の `notify_enabled` が true か。今月の送信数が200通を超えていないか |
| `setup` 実行時に「権限が必要」で止まる | 3-4 の承認手順をやり直す。会社や学校の Google アカウントでは管理者に制限されていることがあるので、個人アカウントを使う |
| plans.json の変更が画面に出ない | GitHub Pages の反映待ち（数分）。ブラウザ・LINE のキャッシュ。JSON の形が壊れていないか（7 のコマンドで確認） |
| GAS の URL が変わってしまった | 「新しいデプロイ」を作ってしまった場合。LINE の Webhook URL と `config.js` の `GAS_URL` を新しい URL に書き換える |

---

## 付録：clasp を使う方法（上級者向け）

コードを手で貼り付ける代わりに、Google 公式のコマンドラインツール **clasp** で `gas/` のファイルをまとめてアップロードできます。

```bash
npm install -g @google/clasp
clasp login                                   # ブラウザで Google にログイン
```

1. https://script.google.com/home/usersettings で「Google Apps Script API」をオンにする。
2. 手順 3-1 で作ったスクリプトの「プロジェクトの設定」にある **スクリプト ID** を控える。
3. `sumaho-kigen/gas/` に `.clasp.json` を作る（`.clasp.json` はコミットしない。`.gitignore` に追加推奨）。

```json
{ "scriptId": "<スクリプトID>", "rootDir": "." }
```

4. `sumaho-kigen/gas/` で `clasp push` を実行すると、`.js` は `.gs` として、`appsscript.json` もまとめて反映される（エディタ上のファイルは上書きされます）。
5. デプロイの更新は 7 と同じく「デプロイを管理」から行うのが安全です（`clasp deploy -i <デプロイID>` でも同じ URL のまま更新できます）。

> clasp のコマンドや設定はバージョンで変わることがあります。うまくいかないときは clasp の README を確認してください。
