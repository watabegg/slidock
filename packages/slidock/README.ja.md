[English](README.md) | 日本語

# @slidock/slidock

複数の Slidev 資料から共通バンドルを生成して静的サイトとしてビルドし、資料一覧のホーム画面と Web フロントエンド API を提供するフレームワークです。互換性のある資料間でモジュールを共有し、テーマや設定が異なる資料は分けてビルドします。

既定の `static` モードでは各ページを物理 HTML（`ID/index.html`、`ID/N/index.html`）として出力するため、SPA フォールバックやリライトなしで GitHub Pages やサブパス（例: `/slides/`）へ配置できます。

動作要件は Node.js `>= 24.22.1` です。対応する Slidev バージョンは `52.15.2` および `53.0.0` です。

## インストールと最小例

新しいプロジェクトを作成して起動する場合:

```bash
npm exec --package=@slidock/slidock -- slidock create my-slides
cd my-slides
npm install
npm run dev
```

既存のディレクトリへ導入する場合:

```bash
npm install -D @slidock/slidock
npx slidock create .
npx slidock dev
```

静的サイトのビルドとプレビュー（`dist/` へ出力、`http://127.0.0.1:4174` で起動）:

```bash
npx slidock build
npx slidock preview
```

### 設定ファイル（`slidock.config.ts`）

```ts
import { defineConfig } from '@slidock/slidock';

export default defineConfig({
  basePath: '/slides/',
  home: {
    title: '資料一覧',
  },
});
```

### ホーム画面のカスタマイズ（`pages/index.vue`）

`pages/index.vue` を配置すると、`main.ts` や `createApp` を書かずにカスタムホーム画面として読み込まれます。

```vue
<script setup lang="ts">
import { SlidockHome, useCatalog } from '@slidock/slidock/frontend';

const { catalog, pending, error, reload } = useCatalog();
</script>

<template>
  <SlidockHome :catalog="catalog" :pending="pending" :error="error" @retry="reload" />
</template>
```

## エントリーポイント

| import 元 | 用途 |
| --- | --- |
| `@slidock/slidock`（`/node` 別名） | `defineConfig`、`loadProject`、`buildHub`、`devHub`、`normalizeHubConfig`、`HubBuildError`、`generateThumbnails` |
| `@slidock/slidock/cli` | プロジェクト CLI 実行関数 `runProjectCli`（`slidock` コマンドも同梱） |
| `@slidock/slidock/serve` | 静的成果物のローカル配信（`createServer` など） |
| `@slidock/slidock/client` | カタログ取得（`getCatalog`、`createCatalogClient`、`createHttpCatalogSource`、`createPaginatedCatalogSource`、`selectCatalogDecks`、`getSiteBasePath`）、公開ジョブクライアント |
| `@slidock/slidock/frontend` | Vue コンポーネント（`SlidockHome`、`SlideCard`、`CategoryNav`）、`useCatalog`、マウント API（`mountHub`、`mountNavigation`、`mountJobStatus`） |
| `@slidock/slidock/frontend/style.css` | コンポーネント用スタイル（明示 import） |
| `@slidock/slidock/frontend/site.css` | ページ全体のリセット用スタイル（任意 import） |
| `@slidock/slidock/frontend/job-status.css` | 公開ジョブ画面用スタイル |
| `@slidock/slidock/icon.svg` | Slidock アイコン |

## ドキュメント

- [フレームワーク利用ガイド](https://github.com/watabegg/slidock/blob/main/docs/guides/framework.md)
- [自動 Vue ホームとサブパス配信](https://github.com/watabegg/slidock/blob/main/docs/guides/pages-subpath.md)
- [Web フロントエンドのカスタマイズ](https://github.com/watabegg/slidock/blob/main/docs/guides/web-customization.md)
- [Node API ガイド](https://github.com/watabegg/slidock/blob/main/docs/guides/slidock-service.md)
- [公開ジョブガイド](https://github.com/watabegg/slidock/blob/main/docs/guides/publication-jobs.md)
- [0.2.0 リリースノート](https://github.com/watabegg/slidock/blob/main/docs/releases/0.2.0.md)

## 関連パッケージ

- [`@slidock/protocol`](https://www.npmjs.com/package/@slidock/protocol): 共有データ契約・バリデータ・iframe ブリッジ
- [`@slidock/slidev-adapter`](https://www.npmjs.com/package/@slidock/slidev-adapter): Slidev 解析・ランタイムアダプター
- [Slidock リポジトリ / Slive デスクトップアプリ](https://github.com/watabegg/slidock)

## ライセンス

[MIT License](https://github.com/watabegg/slidock/blob/main/packages/slidock/LICENSE)
