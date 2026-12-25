# スマホ契約の期限リマインダー（MVP）

キャリアの端末返却期限・無料オプションの解約日・割引終了月を自動計算して、**スマホのカレンダーの通知**で知らせる無料サービス。

- **カレンダー版（標準）**：画面はブラウザの中だけで動き、登録した内容はその端末（localStorage）にだけ保存する。期限のお知らせは、利用者が「カレンダーに追加」した予定の通知（.ics の VALARM）で届く。サーバーも LINE も使わないので、**静的なファイルの公開（Cloudflare Pages）だけで動く**。
- **LINE 版（任意）**：以前の作り。LINE の中（LIFF）で開き、Google Apps Script とスプレッドシートに保存して、毎朝 LINE で通知する。LINE の無料枠（月200通）が小さいため、標準をカレンダー版に切り替えた。コードは `gas/` と `liff/app.js` に残してあり、`liff/config.js` の `NOTIFY_MODE` を `'line'` にすると戻せる。

| ファイル | 内容 |
|---|---|
| [PLAN.md](PLAN.md) | 企画書（競合・収益・ロードマップ） |
| [SPEC.md](SPEC.md) | 実装仕様（API・データ構造・期限計算のルール） |
| [docs/SETUP.md](docs/SETUP.md) | 公開の手順（カレンダー版は Cloudflare Pages だけ。LINE 版の登録手順は付録） |
| `liff/` | 画面（Cloudflare Pages で公開する静的ファイル）。`calc.js` 期限計算、`ics.js` カレンダー用ファイル、`backup.js` データの書き出し・読み込み、`app.js` 画面 |
| `gas/` | LINE 版だけで使うバックエンド（Google Apps Script）。カレンダー版では使わない |
| `data/plans.json` | キャリアの返却プログラム定義と格安SIMの料金帯 |
| `test/` | 期限計算・.ics・データの読み込みのテストと、LINE 版の毎日の通知・回数制限・バックアップのテスト（`gas-harness.js` は GAS の代わりの偽物） |

## まず試す
`liff/config.js` はそのままでカレンダー版として動く（`NOTIFY_MODE: "calendar"`、`LIFF_ID` は空）。データはブラウザ内（localStorage）だけに保存される。

```bash
cd ..            # リポジトリのルート
python3 -m http.server 8000
# ブラウザで http://localhost:8000/sumaho-kigen/liff/ を開く
```

## テスト
```bash
cd sumaho-kigen && node --test test/*.test.js
```

## 公開前に必ずやること
- **`data/plans.json` は 2026-12-25 に全版を公式で確認し直した**。`verified: true` は4版（ドコモ 2026-03、ソフトバンク 旧・＋、ワイモバイル）。残りの6版は、公式に書かれていない点が残るので `verified: false` のまま（理由は各版の notes の【未確認】）。郵送の「翌月25日」「翌月15日」が発送か到着かなど、キャリアに問い合わせないと決まらない点が中心。条件は変わるので、公開後も定期的に確認して `checked_at` を更新する。
- 利用規約とプライバシーポリシーは記入済み（運営者名・お問い合わせフォーム・制定日 2026年12月21日）。書き換えたら「最終改定日」と CONSENT_VERSION を更新する。
- iPhone（Safari と、ホーム画面から開いたとき）と Android（Chrome）の実機で、「カレンダーに追加」→ 予定と通知（30日前・7日前・当日の朝9時など）が入ることを確かめる（docs/SETUP.md の動作確認）。
- アフィリエイトの URL は、ASP の審査が通ってから `affiliate_links` に入れる（空のリンクは表示されない）。
