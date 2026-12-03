# Slidock

複数の Slidev 資料の共通バンドルと Web フロントエンド API を提供するフレームワークです。互換性のある資料間でモジュールを共有し、異なるテーマや設定の資料は分けてビルドします。

## 公開エントリーポイント

| import 元 | 用途 |
| --- | --- |
| `@slidock/slidock`（`/node` 別名） | `defineConfig`、`loadProject`、`buildHub`、`devHub`、設定の正規化、サムネイル生成 |
| `@slidock/slidock/serve` | 静的成果物のローカル配信 |
| `@slidock/slidock/client` | カタログ取得、公開ジョブの状態取得 |
| `@slidock/slidock/frontend` | `SlidockHome`、`SlideCard`、`CategoryNav`、`useCatalog`、互換マウント API |
| `@slidock/slidock/frontend/style.css` | コンポーネントのスタイル（明示 import） |
| `@slidock/slidock/frontend/site.css` | ページ全体のリセット（任意 import） |
| `@slidock/slidock/frontend/job-status.css` | 公開ジョブ画面のスタイル |
| `@slidock/slidock/icon.svg` | Slidock アイコン |

新しい設定と `create` / `dev` / `build` / `preview` / `check` の使い方は [フレームワーク利用ガイド](https://github.com/watabegg/slidock/blob/main/docs/guides/framework.md) を参照してください。ライセンスは [MIT](https://github.com/watabegg/slidock/blob/main/packages/slidock/LICENSE) です。

利用方法は [Node API](https://github.com/watabegg/slidock/blob/main/docs/guides/slidock-service.md)、[Web フロントエンド API](https://github.com/watabegg/slidock/blob/main/docs/guides/web-customization.md)、[公開ジョブ](https://github.com/watabegg/slidock/blob/main/docs/guides/publication-jobs.md) を参照してください。

## 配信モードとサブパス配置（0.2.0）

0.2.0 の既定は `nativePlayback: 'static'`、`basePath: '/'` です（JSON / TS 設定 / Node API 共通。`hub.config.json` でも `nativePlayback` の既定は `'static'`）。`static` では全 Web デッキに `ID/index.html`（1 ページ目への別名）と `ID/N/index.html`（各有効ページ）を物理出力し、GitHub Pages や任意の静的ホストで SPA フォールバックやリライトなしにサブパス配置（例: `basePath: '/slides/'`）できます。

`static` では配置先の `basePath` に合わせてビルドし、別パスへ移設する場合は `basePath` を変更して再ビルドします。`static`（native-player v3 / Config 2）への接続には Slive 0.2.0 が必須です。Slive 0.1.x を継続利用するルート専用構成向けには `nativePlayback: 'legacy'` と `basePath: '/'` の組み合わせも選択できますが（`legacy` と非ルート `basePath` の組み合わせはエラー）、本番ホスト側で各デッキのエントリへの history rewrite が必要です。新 Slive 0.2.0 は v1 / v2 / v3 のすべてを読み取れます。詳細は [サブパス配信ガイド](https://github.com/watabegg/slidock/blob/main/docs/guides/pages-subpath.md) を参照してください。

## リポジトリ内で動かす

以下はリポジトリのルートから実行します。

```sh
# 公式テーマの利用例をホットリロード付きで起動（localhost:4174）
pnpm dev:slidock

# 同じ利用例を静的ビルドして配信
pnpm build:slidock
pnpm preview:slidock

# 共有バンドルの回帰用フィクスチャ
pnpm build:slidock:fixtures
pnpm verify:slidock:fixtures
```

公式デモのソースは `examples/official-themes/`、回帰用データは `examples/fixtures/` です。開発サーバーは資料ごとの Slidev 開発ランタイムを使います。共通バンドルの生成は静的ビルドの経路で確認します。

公開マニフェストにはローカルのソースパスや発表者ノートを含めず、Slive の準備には非公開ビルドレシートを使います。既定テーマはインストール済みの `@slidev/theme-default` です。テーマ指定やブラウザの準備は [開発ガイド](https://github.com/watabegg/slidock/blob/main/docs/DEVELOPMENT.md) を参照してください。

## 検証

```sh
pnpm --filter @slidock/slidock typecheck
pnpm --filter @slidock/slidock test
```

実施済みの範囲と制限事項は [検証記録](https://github.com/watabegg/slidock/blob/main/docs/results/README.md) を参照してください。
