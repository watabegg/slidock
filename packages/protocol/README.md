# Shared protocol

`src/contracts/` は Catalog・Discovery v1/v2/v3・iframe bridge の型とバリデータを提供する。公開入口は `@slidock/protocol` と `/contracts`。Node や Slidev の実行時依存を持たない。

0.2.0 では既定の `static` 配信向けに、Discovery / native-player v3（`schemaVersion: 3`、`protocolVersion: 1`、`basePath`、`routing.kind: 'directory-index'`）、サイト URL ベースの接続先解決ヘルパー、および iframe bridge 契約を提供している。

`pnpm build:packages` で ESM 契約と classic bridge（`dist/deck-bridge.js`、`/bridge`）を生成する。`/build` は Node 専用のビルドツール。Slive の私有型は `apps/slive/src/types/`、資料解析と manifest 生成は `@slidock/slidev-adapter` に移動した。

検証はルートの `pnpm test:contracts`。詳細は [開発ガイド](https://github.com/watabegg/slidock/blob/main/docs/DEVELOPMENT.md) を参照。
