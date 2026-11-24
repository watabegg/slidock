# Webクライアントとフロントエンドのカスタマイズ

本ガイドでは、SlidockにおけるWebクライアント機能およびフロントエンド画面の設計仕様と、独自の画面構成へカスタマイズする手順を説明します。

Slidockでは、データ通信と画面描画の責務を分離するため、データ取得を担うクライアント（`packages/slidock/src/client`）と、Vueによる描画を担当するフロントエンド（`src/frontend`）を独立させています。クライアント側にはVue、DOM操作、スタイル定義、インポート時の通信処理を含めない設計としており、標準のホーム画面は、表示設定やCSS変数でカスタマイズできます。

---

## カタログクライアント（`@slidock/slidock/client`）

スライドカタログの取得処理には、プライベートパッケージ `@slidock/slidock` の公開サブパスエクスポート `@slidock/slidock/client` を使用します。JavaScriptコードと型定義は `dist/client` に配置されています。

### データソースとカタログ取得

カタログ取得は、データ読み込みを担当するデータソースインターフェース `CatalogSource` を基盤として動作します。

```typescript
export interface CatalogSource {
  load(options?: { signal?: AbortSignal }): Promise<unknown>;
}
```

HTTP経由でカタログを取得する場合は `createHttpCatalogSource` を利用します。取得URLのデフォルト値は `/catalog.json` であり、独自の `fetch` 実装を渡すことも可能です。

```typescript
import {
  createHttpCatalogSource,
  createCatalogClient,
  getCatalog,
} from '@slidock/slidock/client';

// データソースの生成（URLやfetchは省略可能）
const source = createHttpCatalogSource({ url: '/catalog.json' });

// クライアントインスタンスを生成して取得
const client = createCatalogClient(source);
const catalog = await client.getCatalog();

// ユーティリティ関数による直接取得（sourceの省略も可能）
const directCatalog = await getCatalog(source);
```

### スキーマ検証とアダプター仕様

クライアントはプロトコル検証関数 `validateCatalog` を備えており、`getCatalog` の呼び出しごとにスキーマ仕様（v1）との整合性を検証します。キャッシュ処理は行われません。

公開入口 `@slidock/slidock/client` の `createWorkersCatalogSource` は実装済みであり、Workers の `/catalog.json` から全ページを取得して共通 Catalog へ集約します。`CatalogSource` の `load` は protocol v1 の Catalog を返し、`getCatalog` がその内容を検証します。ページネーションの異常や上限超過が発生した場合は、一部のデータのみを暗黙に返すのではなくエラーとして扱います。詳細な仕様については [workers.md](workers.md) を参照してください。

### エラー処理と中断制御

カタログ取得で問題が発生した場合は `CatalogClientError` が送出されます。エラーの根本原因は `cause` プロパティから参照できます。

| エラーコード | 発生条件 |
| --- | --- |
| `ABORTED` | 処理が中断された場合 |
| `NETWORK` | ネットワーク接続に失敗した場合や、独自データソースの読み込みでエラーが発生した場合 |
| `HTTP` | HTTPエラー応答（ステータスコードを保持）を受信した場合 |
| `INVALID_JSON` | レスポンスのJSON解析に失敗した場合 |
| `INVALID_CATALOG` | スキーマ検証（v1）に違反している場合 |

`AbortSignal` を渡した場合、データソース側の処理がシグナルを無視して継続しても、クライアントは待機状態を解除して即座に処理を中断します。ただし、通信自体を停止させるには下位のアダプターがシグナルを適切に処理する必要があります。標準の `fetch` 実装は渡されたシグナルをそのまま下位へ転送します。なお、クライアント側には画面上のエラー通知処理（`onerror`）は含まれていないため、エラー表示は呼び出し元で実装する必要があります。

---

## Vueコンポーネントとcomposable

公開エントリ `@slidock/slidock/frontend` は、既存の `mountHub`、`mountNavigation`、`mountJobStatus` に加え、Vue コンポーネント（`SlidockHome`、`SlideCard`、`CategoryNav`）とデータ取得用の composable `useCatalog` を提供します。カード表示の変更など局所的なカスタマイズのためにフロントエンド全体を再構築する必要はありません。既存の `mountHub` や各種設定オプションは互換性維持のため内部で `SlidockHome` に適合させて存続していますが、新規のカスタマイズには Vue コンポーネントの利用を推奨します。Vue 以外の UI を構築する場合は、引き続きヘッドレスクライアントを利用できます。

コンポーネントのインポートのみでは CSS の適用、マウント、データ取得は行われません。スタイルは `@slidock/slidock/frontend/style.css` を明示的にインポートします。`SlidockHome` 自身は通信を行わないため、データ取得には `setup` 内で `useCatalog` を同期的に呼び出します。`useCatalog` は先行通信の中断や破棄、世代管理による遅延結果の防止を備え、追加の外部依存や共有キャッシュを持たずにエラーを捕捉して状態として返します。`useCatalog` の `pending` と `error` を `SlidockHome` に渡すと、読み込み中・取得失敗・再試行の表示をヘッダーと同じ画面内に描画します。独自の表示にしたい場合は `loading` / `error` スロットで差し替えます。

`SlidockHome` は `defineSlots` による型付きスロットを備え、Slidock 側のルーター統合を行わずに `RouterLink` や独自コンポーネントを配置できます。カード外枠を残してメタデータやプレビューを変更する場合は `SlideCard` のスロットを使い、カード全体を差し替える場合は `SlidockHome` の `card` スロットを利用します。`CategoryNav` は単独でも動作します。

### API 一覧

| API | 種別 | 引数 / Props | 戻り値 / スロット | 仕様概要 |
| :--- | :--- | :--- | :--- | :--- |
| `SlidockHome` | コンポーネント | `catalog: Catalog \| null`（必須。`null` のときは `pending` / `error` に応じた状態を表示）<br>`pending?: boolean`（省略時 `false`）<br>`error?: unknown`（省略時 `null`。`CatalogClientError` に `status` があれば `503 Service Unavailable` の形で併記）<br>`colorScheme?: 'auto' \| 'light' \| 'dark'`（省略時 `'auto'` で OS の配色に連動）<br>`title?: string`（省略時 `'Slidock'`）<br>`logo?: string \| false`（省略時 Slidock SVG）<br>`homeHref?: string`（省略時 `'/'`）<br>`categoryLabels?: Record<string, string>`<br>`deckHref?: (deck: CatalogDeck) => string`（省略時 `deck.entry`）<br>`v-model:category` / `v-model:query` / `v-model:tag` / `v-model:sort`（省略時は内部管理。`sort` は `catalog` / `title` / `date`）<br>イベント: `retry`（失敗表示の「再試行」） | スロット:<br>`brand({ title, href })`<br>`sidebar({ categories, selected, select })`<br>`toolbar({ query, tag, sort, category, setQuery, setTag, setSort, setCategory })`<br>`category-heading({ id, label, decks })`<br>`card({ deck, href })`<br>`empty({ reason })`<br>`loading()`<br>`error({ error, retry })`<br>（以上は標準提供）<br>`nav()`, `header()`, `footer()`（未指定時は非描画） | ポータル全体を描画。タグと並び順はボタンと listbox で選び、カタログにタグが無いときはタグの入力を出さない。並び順の表示は 登録順 / タイトル順 / 新しい順。絞り込み中は件数・条件チップ・「条件をクリア」を表示する。`categoryPath` による子孫の絞り込みと完全パスによるグループ化を行う。デフォルトではヒーロー領域なし。`defineSlots` により型定義され、ルーター統合なしで `RouterLink` や独自コンポーネントを配置可能。 |
| `SlideCard` | コンポーネント | `deck: CatalogDeck`（必須）<br>`href?: string`（省略時 `deck.entry`） | スロット:<br>`preview({ deck })`<br>`default({ deck })` | スライドカードを描画。外側のアンカータグを維持したまま、`preview` でプレビュー領域のみ、`default` でメタデータ部（タイトルや説明等）を差し替え可能。カード全体の差し替えには `SlidockHome` の `card` スロットを使用。 |
| `CategoryNav` | コンポーネント | `categories: CatalogCategory[]`（必須）<br>`total?: number`<br>`labels?: Record<string, string>`<br>`counts?: Record<string, number>`（カテゴリ ID ごとの件数）<br>`variant?: 'list' \| 'row'`（省略時 `'list'`。`'row'` は最上位カテゴリの横スクロール列と、全カテゴリを開くシート）<br>`v-model?: string`（省略時 `''` で全件表示） | - | カテゴリ一覧ナビゲーション。単独コンポーネントとしても利用可能。 |
| `useCatalog` | composable | `source?`<br>（`CatalogSource`、またはそれを返す Ref / ゲッター。省略時は `/catalog.json` を取得） | `{ catalog, pending, error, reload }`<br>・`catalog: Ref<Catalog \| null>`<br>・`pending: Ref<boolean>`<br>・`error: Ref<unknown \| null>`<br>・`reload: () => Promise<void>` | カタログを取得。Vue の `setup` 内で同期呼び出し必須。`onMounted`、`source` 監視、手動 `reload` に対応。先行通信の中断・破棄と世代管理を行い、追加の外部依存や共有キャッシュを持たず、エラーを捕捉して Ref を更新する。 |

### 実装例

以下は、`SlidockHome` と `SlideCard` を使用してカード表示をカスタマイズする例です。

```vue
<script setup lang="ts">
import { ref } from 'vue';
import { SlidockHome, SlideCard, useCatalog } from '@slidock/slidock/frontend';

const { catalog, pending, error, reload } = useCatalog();
const category = ref('');
</script>

<template>
  <SlidockHome
    :catalog="catalog"
    :pending="pending"
    :error="error"
    v-model:category="category"
    title="My slides"
    @retry="reload"
  >
    <template #nav>
      <a href="/about">About</a>
    </template>
    <template #card="{ deck, href }">
      <SlideCard :deck="deck" :href="href">
        <h3>{{ deck.title }}</h3>
      </SlideCard>
    </template>
  </SlidockHome>
</template>
```

エントリファイルでマウントと CSS のインポートを行います。設定の `frontendEntry` には `App.vue` ではなくエントリファイル（`entry.ts` など）を指定し、既存の Vite ビルドで Vue を処理します。リポジトリ内の `examples/custom-frontend/VueHome.vue`（`vue.ts`）や公式デモ `examples/official-themes/App.vue`（`home.ts`）でも本 API を使用しています。

```typescript
import { createApp } from 'vue';
import App from './VueHome.vue';
import '@slidock/slidock/frontend/style.css';

createApp(App).mount('#app');
```

## ローカル開発とホット更新

このリポジトリでは `pnpm dev:slidock` で起動します。Markdown の保存は Slidev、ホームの Vue/CSS の保存は Vite が反映します。タイトル・ページ数・サムネイルも更新されます。静的ビルドの確認には `pnpm build:slidock` と `pnpm preview:slidock` を使います。

独自の構成では Node API を使えます。既存のビルド設定を渡し、終了時に `close()` を呼びます。`outDir` は開発用キャッシュの配置にも使われます。

```ts
import { devHub } from '@slidock/slidock';

const server = await devHub({
  baseDir: process.cwd(),
  sourceRoot: 'slides',
  outDir: 'artifacts/dev',
  frontendEntry: 'src/home.ts',
  port: 4174,
});
console.log(server.url);
// 終了時
await server.close();
```

開発サーバーはローカル編集用です。デッキの追加・削除、プロファイルやエントリー設定を変更した場合は再起動してください。サムネイル生成にはセットアップ済みの Chromium が必要です。

## 互換用のフロントエンドマウント（`@slidock/slidock/frontend`）

画面描画には、同パッケージの公開サブパスエクスポート `@slidock/slidock/frontend` が提供する `mountHub` 関数を使用します。

```typescript
import { mountHub } from '@slidock/slidock/frontend';

const instance = await mountHub('#app', {
  source: customSource, // 未指定時は /catalog.json を使用
  signal: abortController.signal,
  navigation: {
    homeHref: '/',
    homeLabel: 'ホーム',
    deckHref: (deck) => deck.entry,
  },
});

// マウント解除（冪等であり複数回の呼び出しが可能）
instance.unmount();
```

### フロントエンドの特性と制約

- **ビルド要件**: 本パッケージはTypeScriptおよびVueのソースコードを直接エクスポートしています。個別にフロントエンドのバンドラーを構成する場合はViteおよびVueコンパイラが必要ですが、Slidock標準のビルド構成を利用する場合は自動的にコンパイルされます。
- **副作用の排除**: パッケージのインポート時に、画面への自動マウントやデータ取得、スタイルシートの自動読み込みといった副作用は発生しません。
- **エラー処理**: 対象となるDOM要素が存在しない場合やマウントに失敗した場合は、エラーコード `MOUNT` を持つ `FrontendMountError` が送出されます。カタログ取得時のエラーはそのまま上位へ伝播します。
- **安全な画面描画**: スライドのフロントマター（メタデータ）に含まれるHTMLが意図せず実行されることを防ぐため、レンダラーはVueのテキスト補間を用いて安全に描画します。
- **リソースの破棄**: `mountHub` が返すオブジェクトの `unmount` メソッドは冪等であり、複数回呼び出しても安全に動作します。

---

## `mountHub` の互換用表示設定

ホーム画面は `mountHub` を呼び出して設定します。



`home` のキーはすべて省略可能です。`title` を省略した場合は `navigation.homeLabel`、さらに未指定の場合は `Slidock` にフォールバックします（`home.title` は `document.title` を変更しません）。`description` と `footer` は指定しない場合は表示されません。`logo` には画像の URL または非表示にする `false` を指定でき、初期状態では承認済みの Slidock ロゴが表示されます。ただし、カスタマイズされた従来の `navigation.homeLabel` が設定されており、その値が `Slidock` 以外の場合はデフォルトロゴが非表示になります。`links` は `{ label, href }` の配列を受け取り、初期状態では外部リンクを持ちません。`categoryLabels` は完全なカテゴリ ID を表示用ラベルに対応付ける設定で、絞り込み処理や URL は変更しません。

画面はナビゲーションバー、任意のヒーロー領域（`hero: true` のときだけ表示するタイトルと概要）、カテゴリサイドバー、および完全なカテゴリパス（`categoryPath`）でグループ化されたスライド一覧で構成されます。白を基調とした背景にロゴ由来のシアンとミントのアクセント色を用い、デフォルトのスローガンは持ちません。画面幅が狭い環境ではカテゴリが横スクロール表示になり、カードグループが縦に並びます。テキストは補間処理によって描画され、生の HTML は解釈されません。

既存の `frontendEntry`、`source`、`navigation`、および明示的にインポートした `style.css` との後方互換性を維持しています。CSS 変数は従来の8個を保ちつつ、`--hub-hero-background`、`--hub-hero-text`、`--hub-muted`、`--hub-border` が新たに追加されました。デフォルトの最大レイアウト幅は 1200px で、システムフォントが適用されます。

```typescript
import '@slidock/slidock/frontend/style.css'
import { mountHub } from '@slidock/slidock/frontend'

mountHub('#app', {
  home: {
    title: 'チームのスライド',
    links: [
      { label: 'GitHub', href: 'https://github.com/example/slides' }
    ],
    categoryLabels: {
      talks: '登壇'
    }
  }
})
```

---

## スタイル定義とカスタマイズ

スタイルの適用は任意であり、必要な場合はスタイルシートを明示的にインポートします。

```typescript
import '@slidock/slidock/frontend/style.css';
import './my-theme.css'; // 上書き用CSSは基本スタイルの後に読み込む
```

### 提供されているCSS変数

基本スタイルシートは、以下のCSS変数を公開しています。指定がない変数には、Slive と共通の青緑の配色が既定値として入ります。

| 変数 | 用途 | 既定値（ライト / ダーク） |
| :--- | :--- | :--- |
| `--hub-font-family` | 全体のフォントファミリ | `system-ui, 'Noto Sans CJK JP', 'Hiragino Sans', 'Yu Gothic UI', sans-serif` |
| `--hub-background` | ページの背景色 | `#ffffff` / `#17191d` |
| `--hub-surface` | カード・入力欄・ポップアップの地 | `#ffffff` / `#1f2228` |
| `--hub-sunken` | タグ・サムネイル欠損・読み込み中の地 | `#f1f3f6` / `#24282f` |
| `--hub-text` | 基本テキスト色 | `#1f2430` / `#e6e8ed` |
| `--hub-muted` | 補助テキスト色 | `#5b6472` / `#a3abb8` |
| `--hub-border` | 区切り線・カードの枠 | `#dde2e8` / `#343a44` |
| `--hub-border-strong` | 入力欄の枠 | `#b9c1cc` / `#515967` |
| `--hub-hover` | ホバー・listbox のフォーカス位置 | `#eef1f4` / `#2a2f37` |
| `--hub-accent` | アクセント色・フォーカスの輪郭 | `#1a6675` / `#7fd3df` |
| `--hub-accent-bg` | 選択中カテゴリ・条件チップの地 | `#e2f2f1` / `#17383f` |
| `--hub-on-accent` | アクセント地の上の文字 | `#ffffff` / `#0d2227` |
| `--hub-danger` / `--hub-danger-bg` | 失敗表示 | `#a3392f`・`#fbeceb` / `#ffb0a4`・`#3a2220` |
| `--hub-hero-background` / `--hub-hero-text` | `hero` 表示の地と文字 | `--hub-accent-bg` / `--hub-text` |
| `--hub-content-max-width` | コンテンツの最大表示幅 | `1200px` |
| `--hub-layout-gap` | カテゴリ列と一覧の間隔 | `40px` |
| `--hub-card-row-gap` / `--hub-card-column-gap` | カードの行間・列間 | `20px` |

### 配色（ライト / ダーク）

標準ではホームの配色は OS の設定（`prefers-color-scheme`）に連動します。`SlidockHome` の `colorScheme` に `'light'` か `'dark'` を渡すと固定でき、ルート要素に `data-color-scheme` 属性として出力されます。サムネイルやスライド本文は再配色しません。`--hub-*` を独自に指定した場合はその値がライト・ダークの両方で優先されるため、ダークに別の値を使うときは独自 CSS で `@media (prefers-color-scheme: dark)` を併用してください。

### スタイル適用の注意点

- **読み込み順序**: 独自CSSによる変数やスタイルの上書きを反映させるため、基本スタイルシート（`style.css`）を先にインポートしてください。
- **表示領域による変化**: レスポンシブレイアウトの制御により、狭い画面幅では設定した余白（gap）が自動的に上書きされる場合があります。
- **スタイルの適用範囲**: `style.css` はコンポーネントのクラスを対象とし、CSS変数による背景色などの上書きもコンポーネントに適用されます。ホスト側の `:root` や `body` のリセットが必要な場合は、`@slidock/slidock/frontend/site.css` を独自CSSの前に明示的にインポートします。`site.css` は `body` の余白・ページ背景・`color-scheme` などホスト側の指定だけを持ち、配色の `--hub-*` は定義しません（以前の版は `:root` に旧配色を定義していたため、部品の既定値とダーク表示を上書きしていました）。Shadow DOMによるカプセル化は行いません。

---

## ビルド設定と独自エントリーポイント

Slidockのビルド処理は、Node APIまたは設定ファイル（`hub.config.json`）から構成できます。

### 設定インターフェース

```json
{
  "schemaVersion": 1,
  "frontendEntry": "src/frontend/entry.ts",
  "navigation": {
    "enabled": true,
    "homeHref": "/",
    "homeLabel": "一覧へ戻る"
  }
}
```

Node APIから実行する場合は `buildHub` を使用します。

```typescript
import { buildHub } from '@slidock/slidock';

await buildHub({
  baseDir: process.cwd(),
  sourceRoot: 'slides',
  outDir: 'dist',
  frontendEntry: 'src/frontend/entry.ts',
  navigation: {
    enabled: true,
    homeHref: '/',
    homeLabel: '一覧へ戻る',
  },
});
```

### パスの解決規則とセキュリティ要件

- **パス解決**:
  - `hub.config.json` 内のパス: 設定ファイルが配置されているディレクトリからの相対パス。
  - Node API: 絶対パス、または `baseDir` からの相対パス。
  - CLI（`--frontend-entry`）: コマンドを実行したカレントディレクトリからの相対パス。
- **セキュリティ要件**: `frontendEntry` はViteによってバンドルされるローカルの実行可能コードです。外部URLは指定できず、コード内容の検証は行われないため、呼び出し元が信頼できるコードや設定を指定する必要があります。また、出力先ディレクトリの外側に実在するファイル（シンボリックリンクの実体パスを含む）である必要があります。

### ナビゲーション設定の役割分担

ナビゲーションの設定項目は、設定箇所によって対象が異なります。

1. **ビルド時のナビゲーション設定（`buildHub` / `hub.config.json`）**: 各スライド側からホームへ戻るリンクを構成します。リンクは Slidev の操作バーの先頭に、ロゴと「ホーム」（アクセシブル名「ホームに戻る」）として表示されます。操作バーと同じく、ポインターを載せるかキーボードでフォーカスすると現れます。埋め込み表示・Slidev の発表者画面・印刷・サムネイル撮影では表示しません。`homeLabel` で表示とアクセシブル名を、`homeHref` で戻り先を上書きでき、`enabled: false` で無効にできます。
2. **マウント時のナビゲーション設定（`mountHub` の `navigation`）**: ホーム画面内のブランド表示や各スライドへの個別リンクを構成します。

### エントリーポイントの実装責任

- **デフォルト構成**: `frontendEntry` を指定しない場合、標準の `src/frontend/home.ts`（明示的なCSS読み込みと標準Vueコンポーネントのマウントを行う構成）が使用されます。
- **カスタム構成**: 独自のエントリーファイルを指定する場合、マウント処理、スタイルシートの適用、エラー表示UIの実装は開発者側の責任となります。Vueを使用せず、`@slidock/slidock/client` と `document.createElement` を組み合わせてフレームワークに依存しない構成を作ることも可能です。

---

## 公開ジョブクライアントと読み取り専用画面

`@slidock/slidock/client` は `createPublicationJobClient` を公開し、ジョブの submit、status、list、retry、polling を行います。標準の進捗画面は `@slidock/slidock/frontend` の `mountJobStatus` でマウントでき、スタイルは `@slidock/slidock/frontend/job-status.css` を明示的に読み込みます。画面は読み取り専用です。

```typescript
import { createPublicationJobClient } from '@slidock/slidock/client';
import { mountJobStatus } from '@slidock/slidock/frontend';
import '@slidock/slidock/frontend/job-status.css';

const client = createPublicationJobClient({ baseUrl: window.location.origin });
const unmount = mountJobStatus('#job-status', {
  client,
  deckId: 'talks/intro',
  jobId: new URLSearchParams(location.search).get('jobId')!,
});
```

CLI が出力する確認リンクには view token が URL fragment に含まれます。標準画面は fetch の前に fragment を取り除き、token を `sessionStorage` に移して、最長 7 日間の該当 job status だけを取得します。リンク自体は capability として秘密に扱ってください。利用例と状態・認証の契約は[公開ジョブガイド](publication-jobs.md)を参照してください。

## 実行コマンドと構成例

リポジトリ内で提供されているビルドおよび配信コマンドの例です。

```bash
# パッケージのビルド
pnpm build:packages

# 設定ファイルを指定したサイト構築
pnpm slidock build --config examples/custom-frontend/hub.config.json

# 構築したサイトのローカル配信
pnpm slidock serve --site artifacts/custom-frontend/site
```

### 構成パターンの例

- **バニラ構成（`entry.ts` + `style.css`）**: フレームワークを使用せず、クライアントライブラリからDOMを直接構築する最小構成。
- **テーマ適用構成（`themed.ts`）**: `mountHub`、基本スタイルシート、独自テーマスタイル（`theme.css`）を組み合わせた構成。CLIから直接エントリーポイントを上書きしてビルドすることもできます。

```bash
# CLIオプションで設定ファイルのエントリーポイントを上書き
pnpm slidock build --config examples/custom-frontend/hub.config.json --frontend-entry examples/custom-frontend/themed.ts
```

デフォルトの構成を利用する場合は、`frontendEntry` を指定せずにそのままビルドできます。

---

## エラー原因の特定

問題が発生した際は、エラーの種類と出力元を確認して切り分けを行います。

- **クライアント起因のエラー**: `CatalogClientError` が送出され、`ABORTED`、`NETWORK`、`HTTP`、`INVALID_JSON`、`INVALID_CATALOG` のいずれかのコードが設定されます。
- **マウント起因のエラー**: DOM要素が見つからない場合などに `FrontendMountError`（コード: `MOUNT`）が送出されます。
- **スタイル適用の不備**: スタイルが適用されない、あるいは意図しない表示になる場合は、基本スタイルシートが明示的にインポートされているか、独自CSSのインポート順序が基本スタイルの後になっているか、ブラウザの開発者ツールで計算されたCSS変数値を確認してください。
- **エントリーパスの誤り**: 指定したエントリーファイルが存在しない場合、設定検証時に `CONFIG` エラー（CLIでは `INVALID_CONFIG`）が発生します。
- **構文・依存関係の解決エラー**: ビルド時の構文エラーやインポートエラーは `BUILD` エラーとなります。Node API経由ではコンパイラの詳細な診断情報が出力されますが、CLI経由では `BUILD_FAILED` という汎用エラーが表示され、生の診断情報は表示されません。

---

## 検証スクリプトとゲート検証

Webクライアントおよびフロントエンドの仕様適合性を検証するため、検証コマンドが用意されています。

```bash
# クライアント単体機能のテスト
pnpm test:web-client

# フロントエンドカスタマイズ全体の統合検証
pnpm verify:web-customization
```

### 検証範囲と動作確認項目

これらのコマンドは、Web カスタマイズの動作の検証を目的として定義されています。

ブラウザゲート検証では、標準構成、バニラ構成、テーマ適用構成のそれぞれをビルドし、以下の項目を検証します。

- 処理中断（Abort）シグナル受信時の挙動
- 不正な形式のカタログや空のカタログを受信した際の処理
- ナビゲーションリンクの動作
- フロントマターに含まれるテキストの安全な展開（HTMLとして実行されないこと）

検証実行時の結果は `artifacts/step6/gate.json` に保存され、スクリーンショットは同ディレクトリ（`artifacts/step6/`）内にPNGファイルとして保存されます。実行後のテスト結果は `docs/results/final-regression.json` で追跡されます。なお、本検証はローカル環境向けに定義されたものであり、クラウド環境やあらゆるオペレーティングシステムでの動作を保証するものではありません。
