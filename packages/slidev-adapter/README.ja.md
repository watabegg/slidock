[English](README.md) | 日本語

# @slidock/slidev-adapter

Slidock 内部で Slidev 本体との依存境界を担うアダプターパッケージです。Slidev 資料の解析、ネイティブプレイヤー用マニフェスト生成、静的ビルド・開発サーバー向けランタイム連携、およびクリック構文の検査を提供します。通常は [`@slidock/slidock`](https://www.npmjs.com/package/@slidock/slidock) 経由で利用されます。

動作要件は Node.js `>= 24.22.1` です。対応する Slidev バージョンは `@slidev/cli` と `@slidev/client` の同一バージョン組み合わせで `52.15.2` および `53.0.0` です。

## インストール

```bash
npm install @slidock/slidev-adapter
```

## 使用例

```ts
import { inspectNativeClicks } from '@slidock/slidev-adapter/clicks';

const clickTotals = inspectNativeClicks(
  [{ content: '# Title' }, { content: '<div v-click>Item</div>' }],
  'welcome',
);
// => [0, 1]
```

## エントリーポイント

`@slidock/slidev-adapter/clicks` 以外のエントリーポイントは Node.js 専用です。ブラウザや Worker ランタイムからは使用しません。

| import 元 | 実行環境 | 用途 |
| --- | --- | --- |
| `@slidock/slidev-adapter/clicks` | 環境非依存 | スライド本文のクリック構文検査（`inspectNativeClicks`） |
| `@slidock/slidev-adapter/inspect-deck` | Node.js 専用 | Slidev パーサーを用いた資料解析・ノート位置・クリック数取得 |
| `@slidock/slidev-adapter/native-manifest` | Node.js 専用 | `native-player.json` 用マニフェスト生成 |
| `@slidock/slidev-adapter/runtime` | Node.js 専用 | Slidev CLI・パーサーの解決とバージョン検証 |
| `@slidock/slidev-adapter/static-runtime` | Node.js 専用 | 静的ビルド向けの変換・パッチ・カスタムルート（`setup/routes.*`）検査 |
| `@slidock/slidev-adapter/dev-runtime` | Node.js 専用 | 開発サーバー用の Slidev ランタイム起動・資料読み取り |

## 関連パッケージ・ドキュメント

- [`@slidock/slidock`](https://www.npmjs.com/package/@slidock/slidock): Slidock フレームワーク本体
- [`@slidock/protocol`](https://www.npmjs.com/package/@slidock/protocol): 共有データ契約・バリデータ・iframe ブリッジ
- [Slidock リポジトリ](https://github.com/watabegg/slidock)
- [開発ガイド](https://github.com/watabegg/slidock/blob/main/docs/DEVELOPMENT.md)

## ライセンス

[MIT License](https://github.com/watabegg/slidock/blob/main/packages/slidev-adapter/LICENSE)
