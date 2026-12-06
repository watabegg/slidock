[English](README.md) | 日本語

# @slidock/protocol

Slidock と Slive の間で共有するデータ契約（Catalog、Discovery / native-player v1/v2/v3、サイト URL 正規化、公開ジョブ型、iframe ブリッジ契約）とランタイムバリデータを提供するパッケージです。

`@slidock/protocol`（および `@slidock/protocol/contracts`）は Node.js や Slidev の実行時依存を持たないため、ブラウザやエッジ環境でも利用できます。動作要件は Node.js `>= 24.22.1` です。

## インストール

```bash
npm install @slidock/protocol
```

## 使用例

```ts
import {
  parseRemoteSiteUrl,
  validateCatalog,
  validatePlayerDocument,
} from '@slidock/protocol';

const site = parseRemoteSiteUrl('https://example.com/slides/');
const catalog = validateCatalog(
  await fetch(`${site.siteUrl}catalog.json`).then((res) => res.json()),
);
const player = validatePlayerDocument(
  await fetch(`${site.siteUrl}native-player.json`).then((res) => res.json()),
  { expectedBasePath: site.basePath },
);
```

## エントリーポイント

| import 元 | 用途 |
| --- | --- |
| `@slidock/protocol`（`/contracts` 別名） | Catalog・Discovery v1/v2/v3・サイト URL・公開ジョブ・iframe ブリッジの型とバリデータ（実行時依存なし） |
| `@slidock/protocol/bridge` | ブラウザ向け iframe ブリッジスクリプト（`dist/deck-bridge.js`、IIFE 形式） |
| `@slidock/protocol/build` | リポジトリ内ビルド用スクリプト（Node.js 専用） |

## 関連パッケージ・ドキュメント

- [`@slidock/slidock`](https://www.npmjs.com/package/@slidock/slidock): Slidock フレームワーク本体
- [`@slidock/slidev-adapter`](https://www.npmjs.com/package/@slidock/slidev-adapter): Slidev 解析・ランタイムアダプター
- [Slidock リポジトリ](https://github.com/watabegg/slidock)
- [開発ガイド](https://github.com/watabegg/slidock/blob/main/docs/DEVELOPMENT.md)

## ライセンス

[MIT License](https://github.com/watabegg/slidock/blob/main/packages/protocol/LICENSE)
