# Slidev adapter

Slidev 依存境界。`/inspect-deck`、`/native-manifest`、`/runtime`、`/static-runtime` を公開し、これらの Node 専用入口をブラウザーや Worker runtime から使用しない。`/clicks` は Node 非依存の解析入口として Worker からも利用する。

0.2.0 では既定の `static` ビルド（`/static-runtime`、ページ単位の物理出力、native-player v3 対応、`basePath` 対応、任意のカスタムルート `setup/routes.*` の検出・拒否）に対応している。

CLI/client の対応組み合わせは 52.15.2 と 53.0.0。ルートの `pnpm build:packages` で生成し、`pnpm test:contracts` でパーサー・ノートの UTF-8 位置・ソースパッチを検証する。詳細は [開発ガイド](https://github.com/watabegg/slidock/blob/main/docs/DEVELOPMENT.md) を参照。
