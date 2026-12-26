[English](README.md) | 日本語

# Slidock

[![npm version](https://img.shields.io/npm/v/%40slidock%2Fslidock)](https://www.npmjs.com/package/@slidock/slidock)
[![Checks](https://github.com/watabegg/slidock/actions/workflows/checks.yml/badge.svg)](https://github.com/watabegg/slidock/actions/workflows/checks.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Slidock は、複数の [Slidev](https://sli.dev/) 資料から共通バンドルを生成して静的サイトとしてビルドし、資料一覧のホーム画面と Web フロントエンド API を提供するフレームワークです。

本リポジトリにはフレームワーク本体に加えて、ビルド・公開した Slidock サイトやローカル資料を発表者用画面とスライドショー画面の 2 画面で操作するためのデスクトップアプリ **Slive**（Rust / Tauri）も含まれます。Slidock は単体で静的サイトの生成・配信ができ、Slive や常駐サーバーは必須ではありません。

## 主な特徴

- **共通バンドル**: Slidev のバージョン（`52.15.2` / `53.0.0`）、テーマ、`setup`、コンパイル設定が一致する資料間で静的モジュールを共有します。条件が異なる資料は分けてビルドします。
- **静的配信とサブパス配置**: 既定の `static` モードでは各ページを物理 HTML（`ID/index.html`、`ID/N/index.html`）として出力します。SPA フォールバックやリライトなしで、GitHub Pages やサブパス（例: `/slides/`）へそのまま配置できます。
- **カスタマイズ可能な Web フロントエンド**: `pages/index.vue` を置くだけの自動ホーム画面、`SlidockHome`・`SlideCard`・`CategoryNav`・`useCatalog` などの Vue API、フレームワーク非依存のカタログ取得クライアント（`@slidock/slidock/client`）を提供します。
- **デスクトップアプリ Slive**: 発表者用画面とスライドショー画面の 2 画面構成、検索・カテゴリ付きの資料一覧、発表者ノート（リモート資料のノートは端末ローカル保存）を備えています。
- **公開・配信用サーバー（任意構成）**: 静的配信に加えて、Node.js（S3 / GCS / PostgreSQL）および Cloudflare Workers 向けの共通サーバー構成も同梱しています。

## クイックスタート

### Slidock（npm パッケージ）

動作要件は Node.js `>= 24.22.1` です（Rust や Slive は不要です）。

新しいディレクトリを作成して試す場合:

```bash
npm exec --package=@slidock/slidock -- slidock create my-slides
cd my-slides
npm install
npm run dev
```

既存の空ディレクトリへ導入する場合:

```bash
npm install -D @slidock/slidock
npx slidock create .
npx slidock dev
```

静的サイトのビルドとローカルプレビュー:

```bash
npm run build
npm run preview
```

`dev` と `preview` は既定で `http://127.0.0.1:4174` で起動し、`build` は静的ファイルを `dist/` へ出力します。サブパス（例: `/slides/`）や GitHub Pages への配置は `slidock.config.ts` で `basePath` を指定します。設定項目やカスタマイズの詳細は [フレームワーク利用ガイド](docs/guides/framework.md) と [自動 Vue ホームとサブパス配信](docs/guides/pages-subpath.md) を参照してください。

### Slive（デスクトップアプリ）

[GitHub Releases](https://github.com/watabegg/slidock/releases)（`slive-v0.2.1`）からインストーラーを入手できます。

- **Linux**: `.deb` / `AppImage`
- **Windows**: NSIS インストーラー（`.exe`）
- **macOS**: 対応版はありません

初回起動時に Slidock サイトの URL（例: `https://example.com/slides/`）を入力すると、Node.js や CLI なしでリモートサイトへ接続できます。操作方法やソースからのビルド手順は [apps/slive/README.ja.md](apps/slive/README.ja.md) を参照してください。

## ドキュメント

- [フレームワーク利用ガイド](docs/guides/framework.md): プロジェクト作成、CLI コマンド、`slidock.config.ts`
- [自動 Vue ホームとサブパス配信](docs/guides/pages-subpath.md): `pages/index.vue`、`basePath`、GitHub Pages への配置
- [Web フロントエンドのカスタマイズ](docs/guides/web-customization.md): カタログクライアント、Vue コンポーネント、CSS 変数
- [Node API ガイド](docs/guides/slidock-service.md): `buildHub` や `devHub` のプログラマティック利用
- [Slive デスクトップアプリ](apps/slive/README.ja.md): インストール、接続方法、ソースからのビルド
- [CLI ガイド](docs/guides/cli.md) / [公開ジョブガイド](docs/guides/publication-jobs.md): リポジトリ内 CLI と非同期公開ジョブ
- [プラットフォーム導入ガイド](docs/guides/platforms.md) / [Workers ガイド](docs/guides/workers.md): Node.js・S3・GCS・PostgreSQL・Cloudflare Workers のサーバー構成
- [0.2.0 リリースノート](docs/releases/0.2.0.md): 変更点、アップグレード手順、互換性、既知の制限
- [開発ガイド](docs/DEVELOPMENT.md) / [設計判断記録](docs/DECISIONS.md) / [今後の課題](TODO.md) / [検証記録](docs/results/README.md)

## リポジトリ構成

- `packages/slidock`: フレームワーク本体（CLI、ビルド、開発サーバー、クライアント、Vue フロントエンド。npm: [`@slidock/slidock`](packages/slidock/README.ja.md)）
- `packages/protocol`: 共有データ契約・バリデータ・iframe ブリッジ（npm: [`@slidock/protocol`](packages/protocol/README.ja.md)）
- `packages/slidev-adapter`: Slidev `52.15.2` / `53.0.0` 向けの解析・ランタイムアダプター（npm: [`@slidock/slidev-adapter`](packages/slidev-adapter/README.ja.md)）
- `apps/slive`: 発表者用画面とスライドショー画面を提供するデスクトップアプリ（Rust / Tauri）
- `examples/`: 公式テーマデモ（`examples/official-themes`）とフロントエンドカスタマイズ例（`examples/custom-frontend`）
- `packages/cli`・`packages/slive-tools`: リポジトリ内の CLI および Slive 準備ツール（非公開パッケージ）
- `apps/slidock-server`・`apps/slidock-worker`・`packages/server`・`packages/adapter-*`・`packages/storage-*`・`packages/state-postgres`: 公開・配信サーバーおよび各実行環境・永続化アダプター

## 開発

前提条件は Node.js `>= 24.22.1` と pnpm `12.3.4` です。Slive をソースからビルドする場合のみ Rust・Linux SDK・ディスプレイ環境が必要です。

```bash
pnpm install --frozen-lockfile
pnpm browser:install
pnpm build:packages
pnpm check
```

`pnpm check` は `lint`、`format:check`、`typecheck`、`test`、`check:boundaries` を順に実行します。

リポジトリ内の公式テーマデモを起動する場合（`http://localhost:4174`）:

```bash
pnpm dev:slidock
```

静的ビルド結果を確認する場合は `pnpm build:slidock` の後に `pnpm preview:slidock` を実行します。回帰検証やサーバー・Slive の開発手順は [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) を参照してください。

## ライセンス

Slidock 本体と Slive は [MIT License](LICENSE) で公開しています。依存パッケージおよびサンプル資料（[examples/official-themes/README.md](examples/official-themes/README.md)）のライセンスはそれぞれの条件に従います。
