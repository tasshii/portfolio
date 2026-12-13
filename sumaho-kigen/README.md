# スマホ契約の期限リマインダー（MVP）

キャリアの端末返却期限・無料オプションの解約日・割引終了月を自動計算して、LINE で知らせる無料サービス。

| ファイル | 内容 |
|---|---|
| [PLAN.md](PLAN.md) | 企画書（競合・収益・ロードマップ） |
| [SPEC.md](SPEC.md) | 実装仕様（API・データ構造・期限計算のルール） |
| [docs/SETUP.md](docs/SETUP.md) | LINE・Google の登録から公開までの手順 |
| `gas/` | バックエンド（Google Apps Script） |
| `liff/` | 画面（LINE 内で開く Web ページ。Cloudflare Pages で公開） |
| `data/plans.json` | キャリアの返却プログラム定義と格安SIMの料金帯 |
| `test/` | 期限計算のテストと、毎日の通知・回数制限・バックアップのテスト（`gas-harness.js` は GAS の代わりの偽物） |

## まず試す（LINE の設定なし）
`liff/config.js` の `LIFF_ID` が空のときは「デモモード」で動く。データはブラウザ内（localStorage）だけに保存される。

```bash
cd ..            # リポジトリのルート
python3 -m http.server 8000
# ブラウザで http://localhost:8000/sumaho-kigen/liff/ を開く
```

## テスト
```bash
node --test 'sumaho-kigen/test/*.test.js'
```

## 公開前に必ずやること
- **`data/plans.json` の全版が `verified: false`（未確認）**。各社の公式ページで返却期限・数え方・郵送期限を確認し、値を直してから `verified: true` と `checked_at` を更新する。
- 利用規約とプライバシーポリシーの「（運営者名）」「（お問い合わせ先）」を埋める。
- アフィリエイトの URL は、ASP の審査が通ってから `affiliate_links` に入れる（空のリンクは表示されない）。
