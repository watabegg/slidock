# 自動 Vue ホームとサブパス配信

Next.js の `page.tsx` に類似したファイル配置規約を用いて、`main.ts` や `createApp` による初期化コードを書かずにカスタムホーム画面を構築できます。あわせて、特定のサブパス配下にスタンドアロンで展開する配信機能を提供します。高度な埋め込み構成については、既存の [framework.md](framework.md) を参照してください。

## 設計方針

執筆用のファイル配置規約とデプロイ時のマウントパスを分離し、汎用的なルーティングフレームワークの導入を避けながら、高度な用途に必要な埋め込み用 API や明示的なエントリ指定の手段を残します。

## プロジェクト構成と規約

プロジェクトの基本構成は次のとおりです。

```text
├── slidock.config.ts
├── pages/
│   └── index.vue
└── slides/
    └── welcome/
        └── slides.md
```

CLI および `loadProject` は、対象の `slidock.config.ts` と同じ階層（設定ファイルがない場合はプロジェクトルート）にある `pages/index.vue` を自動的に検出します。

- `pages/index.vue` がない場合は、標準のホーム画面が表示されます。
- 設定で `frontendEntry` が明示されている場合は、その指定が優先されます。
- 従来の `hub.config.json` では明示的なエントリ指定の動作が維持されます。低レベル API の `buildHub` は直接 `frontendEntry` を受け取り、ファイル配置による自動選択は `loadProject` を経由した場合にのみ機能します。
- 汎用的なページルーターは提供せず、ホーム画面用として `pages/index.vue` のみが予約されています。

## カスタムホームの実装

`pages/index.vue` はフレームワークによって自動的に `#app` にマウントされ、フレームワークのコンポーネント用スタイル（`style.css`）と全画面用スタイル（`site.css`）が適用されます。`main.ts` や `createApp` を用意する必要はありません。

```vue
<script setup>
import { SlidockHome, useCatalog } from '@slidock/slidock/frontend';

const { catalog, pending, error, reload } = useCatalog();
</script>

<template>
  <div v-if="pending">読み込み中...</div>
  <div v-else-if="error">
    <button @click="reload">再試行</button>
  </div>
  <SlidockHome
    v-else-if="catalog"
    :catalog="catalog"
    title="研究室の資料"
  >
    <template #card="{ deck, href }">
      <a :href="href">{{ deck.title }}</a>
    </template>
  </SlidockHome>
</template>
```

`slidock.config.ts` の `home` 設定は標準ホーム画面が使用するものであり、ユーザーが作成した Vue ファイルへ自動的にプロパティとして渡されることはありません。カスタムホーム画面のタイトルや独自設定は、コンポーネント自身のプロパティやデータとして管理します。

## サブパス配信設定

特定のサブパス配下に展開する場合は、`slidock.config.ts` で `basePath` を指定します。

```ts
import { defineConfig } from '@slidock/slidock';

export default defineConfig({
  basePath: '/slides/',
});
```

- `basePath` のデフォルト値は `'/'`、`nativePlayback` のデフォルト値は `'static'` です。
- `'/slides'` と指定した場合も正規化されて `'/slides/'` として扱われます。`'/docs/slides/'` のような階層構造も指定可能です。
- パスセグメントに使用できる文字は、ASCII 英数字および `.`、`_`、`~`、`-` です。空のセグメント、`.`、`..`、クエリ文字列、フラグメント、`%` エンコーディングは使用できません。
- 設定により、ホーム（`/slides/`）、スライド本文（例: `/slides/welcome/1/`）、カタログ、アセット、サムネイルの各 URL にプレフィックスが付与されます。
- `navigation.homeHref`、`home.links`、`logo`、`deckHref`、明示的なカタログソースなど、設定で直接指定した URL は自動的に書き換えられず、指定した値が維持されます。

## 静的出力とルーティング（static モード）

既定の `nativePlayback: 'static'` では、すべての Web デッキに対して `ID/index.html`（1 ページ目への別名）および `ID/N/index.html`（各有効ページ）が物理ファイルとして出力されます。デッキデータと JS/CSS は互換グループ単位で共有され、ページごとに複製されることはありません。

- 正規エントリは `/slides/welcome/1/`（ルート配信時は `/welcome/1/`）、ネストされた ID の場合は `/repo/slides/topic/deep/2/` の形式になります。
- `/slides/welcome/` および `/slides/welcome/index.html` は、JS ブートストラップによって `/slides/welcome/1/` へ `replace` されます。`/N/index.html` は `/N/` へ `replace` され、生のクエリ文字列とハッシュが保持されます。
- 末尾スラッシュなしのリンクは directory index を扱うホスト側でスラッシュ付与リダイレクトが行われます。共有リンクには末尾スラッシュ付きの URL を推奨します。
- 対応する Slidev バージョンは CLI・クライアントともに `52.15.2` および `53.0.0` です。`static` モードでは任意のカスタムルートに対応していないため、deck・theme・addon などの解決ルートに `setup/routes.ts`、`setup/routes.js`、`setup/routes.mts`、`setup/routes.mjs` が存在する場合はビルドエラーとなります（`setup` 全般が禁止されるわけではありません）。
- `talk` と `talk/1`、あるいは `talk` と `talk/overview` のような生成ルートとの競合、予約プレフィックス（`assets` など）、ファイルとディレクトリの衝突、大文字・小文字や NFC 正規化差による衝突、Windows デバイス名や末尾のドット・スペースを含む名前はエラーとなり、ID を黙って変更せずに停止します。

## 開発・プレビュー・デプロイ

`@slidock/slidock`（`0.2.0` 配布準備済み。npm レジストリへの実公開は別途実施）が利用可能な環境を前提として、操作には以下のコマンドを使用します。

```bash
npx slidock dev
npx slidock build
npx slidock preview
```

- 開発中の Vue ファイルの変更には HMR（ホットモジュール置換）が機能します。`pages/index.vue` を追加または削除した場合は、ブラウザのリロードによってカスタム画面と標準画面が切り替わります。`dev` では資料ごとの Slidev 開発サーバーと HMR が維持されるため、物理出力の検証は `build` および `preview` で行います。
- 開発サーバーの起動中に `basePath` を変更した場合はサーバーの再起動が必要です（直前の状態を保ったまま対処方法を示すエラーが表示されます）。汎用ルーターのような設定変更のホットリロードは保証されません。
- ビルドの成果物は `basePath` が `/slides/` であっても `dist/slides/` のようなサブパス構造には出力されず、`dist/index.html`、`dist/welcome/1/index.html`、`dist/catalog.json`、`dist/assets/`、`dist/_profiles/...` という配置で出力されます。
- デプロイ時は、同じビルド成果物をバイト変更せず、ホストの自動ビルドや後加工を経由せずに指定のマウントパス配下へ配置してください。GitHub Pages や任意の静的ホストでは、directory index と欠損時の HTTP 404 応答が必要です。`static` モードでは SPA フォールバック、リライト、カスタムヘッダ、CORS 設定は要求しません。
  - GitHub Pages のプロジェクトサイト（`https://USER.github.io/REPO/`）では `basePath: '/REPO/'` を指定し、`/REPO/slides/` を使う場合はその `basePath` でビルドして公開ルートの `slides/` に `dist` の内容を配置します。ユーザーサイトや独自ドメインのルートでは `'/'` を指定します。配信時は GitHub Actions のカスタムワークフロー（[Using custom workflows with GitHub Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)）を用い、`upload-pages-artifact` に `dist`（またはマウントパスに対応した公開ルート）を渡して `deploy-pages` で配信し、Jekyll 等の再加工を経由させないでください。`/slides/` から別のパスへ移設する場合は、`basePath` を変更して再ビルドしてください。なお、実際の GitHub Pages へのデプロイは未検証です。
- `slidock preview` は、後から変更された設定ファイルではなくビルド時のマニフェストに記録されたベースパスを読み取ります。`manifest.staticRoutes.kind = 'directory-index'`（`version: 1`）を検出した場合は物理 `index.html` を配信し、マウントパスや物理ディレクトリの末尾スラッシュ不足には生のクエリを保持したまま `301` リダイレクトを返します。未知のパス、欠損ページ、範囲外ページに対しては、ベースホームへのリンクを持つ最小限の `404.html` を HTTP 404 で返します（SPA 復元コードや 200 フォールバックは行いません）。任意の静的ホストで同じ 404 本文を返したい場合は、ホスト標準の 404 ページ指定機能を利用してください。
- `nativePlayback: 'legacy'`（`basePath: '/'` のみ）を選択した場合のプレビューでは、従来の history fallback が維持されます。

### `legacy` 配信（Slive 0.1.x 継続利用向け）

Slive 0.1.x を継続利用するルート専用サイトでは、`nativePlayback: 'legacy'` と `basePath: '/'` を明示します（`legacy` と非ルート `basePath` の組み合わせはエラーになります）。

```ts
export default {
  basePath: '/',
  nativePlayback: 'legacy',
};
```

`legacy` では従来の `/id/N`（末尾スラッシュなし）と native manifest v1 が使用され、本番ホスト側で各デッキのエントリへの history rewrite が必要です。`static`（native-player v3）へ接続する場合は Slive 0.2.0 が必須となります。

## クライアント API と既存アプリケーションへの組み込み

ブラウザ環境向けに、`@slidock/slidock/client` から `getSiteBasePath()` が提供されています。フレームワークのメタデータを読み取ってベースパスを取得し、メタデータが存在しない場合は `'/'` にフォールバックします。

- `useCatalog()` や `getCatalog()` のデフォルトエンドポイント、および `SlidockHome` やナビゲーションのデフォルトの `homeHref` は設定したベースパスに追従します。明示的に指定されたソースは変更されません。
- 独自にリンクを生成する場合は、ベースパスが `'/'` であると決め打ちせず、`getSiteBasePath()` を利用してください。
- `/slides` などのパスに配置された既存の Vue や Nuxt のルートから、フロントエンドコンポーネントやクライアント API を直接利用することも可能です。この構成では `pages` 規約は不要であり、ホスト側のルーターが URL を管理します。
- 自動生成されたページの外側ではメタデータによるベースパスの自動推論が行われないため、必要に応じて `useCatalog` に明示的なカタログソース（例: `createHttpCatalogSource({ url: '/slides/catalog.json' })`）を渡してください。React 用コンポーネントの提供はありません。

## ネイティブ環境の対応と検証状況

- 既定の `nativePlayback: 'static'` では、`native-player.json` に `schemaVersion: 3`、`protocolVersion: 1`、`basePath`、および各デッキの `routing.kind = 'directory-index'`（`entry` は `base + id + '/1/'`）が出力され、Slive `0.2.0` によるサブパス配信への接続に対応します。
- Slive `0.1.x` を使い続けるルートパス（`'/'`）環境向けには、`nativePlayback: 'legacy'` と `basePath: '/'` のオプトインが用意されています（`legacy` と非ルート `basePath` の組み合わせはエラーになります）。
- 対応デッキが空、またはすべてネイティブ非対応であっても Web ビルド自体は可能ですが、Slive は対応デッキが存在しない場合は接続を拒否します。
- W6 の検証では、Slidev `52.15.2` / `53.0.0` と `'/'`・`'/slides/'`・`'/repo/slides/'` の 6 構成において Web 48 項目の確認が行われています。一方、実際の GitHub Pages デプロイ、Windows 実機、物理 2 画面構成などは未検証です。
