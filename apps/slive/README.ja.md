[English](README.md) | 日本語

# Slive

Slidev 資料を発表者用画面とスライドショー画面の 2 画面で操作するための、Rust と Tauri ベースのデスクトップアプリです。状態の正本を Rust コアに置き、発表者用画面とスライドショー画面の同期を行います。

## 主な特徴

- **2 画面でのスライドショー操作**: 起動時は発表者のホーム画面だけを表示します。資料を開き、「投影先の設定」で「適用」を押すとスライドショー画面が表示されます。誤操作を防ぐため、スライド本文のクリックによるページ送りは行いません。
- **リモートサイトへの接続**: 初回起動時の URL 入力フォーム、または設定画面（ホーム左下の「設定」／資料表示中右上の歯車アイコン → 接続先 → Slidock の URL）から、`https://example.com/slides/` のようなサイト URL で接続できます。Node.js、CLI、リポジトリは不要です。接続に失敗した場合は既存の設定が保持されます。
- **資料一覧と外観**: サムネイルや frontmatter から資料を選べるカテゴリ別のホーム画面、検索、外観（ライト・ダーク・システム）の切り替えに対応します。
- **発表者ノート**:
  - ローカル資料: 元の Markdown 内のコメントをハッシュ検証付きで更新します。
  - リモート資料: 端末ローカル（Linux: `~/.local/share/local.slidev.lab/remote-notes`、Windows: `%APPDATA%\local.slidev.lab\remote-notes`）にオリジン・`basePath`・デッキ ID・ページ単位で保存し、ネットワーク送信は行いません。
- **対応プロトコル**: native-player の Discovery v1 / v2 / static v3（サブパス配信対応）に対応します。Slidock 0.2.0 既定の `static` サイトへ接続するには Slive 0.2.0 が必要です。

## インストール

[GitHub Releases](https://github.com/watabegg/slidock/releases)（`slive-v0.2.1`）からインストーラーを入手できます。

- **Linux**: `.deb` / `AppImage`（Ubuntu 24.04 向けビルド）
- **Windows**: NSIS インストーラー（`.exe`）。WebView2 ランタイムは自動で導入されます。コード署名未設定のため、SmartScreen の警告が表示される場合があります。
- **macOS**: 対応版はありません

設定ファイルは OS 標準の保存先へ書き込まれます。

- Linux: `~/.config/io.github.watabegg.slive/local-config.json`（`$XDG_CONFIG_HOME` 対応）
- Windows: `%APPDATA%\io.github.watabegg.slive\local-config.json`

Windows は Windows 11 の仮想マシン（画面 1 枚）で動作を確認しています。物理 2 画面環境での動作は未検証です。また、クリック操作は単純な `v-click` 構文のみに対応します。互換性や制限事項の詳細は [0.2.0 リリースノート](../../docs/releases/0.2.0.md) および [TODO.md](../../TODO.md) を参照してください。

## ソースからのビルドと実行

### 前提条件

- Node.js `>= 24.22.1`、pnpm `12.3.4`
- Rust ツールチェーン
- Linux の場合: GTK / WebKitGTK などの開発ライブラリおよびディスプレイ環境

Linux で SDK を展開する補助スクリプトを用意しています（OS パッケージ自体のインストールは行いません）。

```bash
python3 apps/slive/scripts/prepare-sdk.py
```

### 起動

リポジトリのルートディレクトリから実行します。

```bash
pnpm build:slidock:fixtures
pnpm slive:prepare
pnpm slive
```

Linux で AT-SPI に起因する起動トラブルを回避する必要がある場合は `NO_AT_BRIDGE=1` を付けて起動します。

デスクトップ版をビルドした後、`node apps/slive/scripts/install-desktop.mjs` をリポジトリ直下から実行すると、現在のユーザーのアプリ一覧へ開発用バイナリのランチャーを登録できます（設定ファイルを変える場合は第 1 引数にパスを指定）。

リポジトリ内の Node CLI ツールは `pnpm slive:cli --help` で確認できます。

## テストと検証

```bash
# TypeScript の型チェック・テスト
pnpm --filter @slidock/slive typecheck
pnpm --filter @slidock/slive test

# Rust コア・ホストのテスト
CARGO_BUILD_JOBS=2 cargo test --locked --manifest-path apps/slive/Cargo.toml -p slive-core -p slive
```

SDK とディスプレイ環境がある場合のネイティブ実機検証:

```bash
pnpm verify:workers-slive && pnpm verify:slive
```

## 関連ドキュメント

- [Slidock リポジトリトップ](../../README.ja.md)
- [0.2.0 リリースノート](../../docs/releases/0.2.0.md)
- [Slive ツールガイド](../../docs/guides/slive-tools.md)
- [CLI ガイド](../../docs/guides/cli.md)
- [設計判断記録](../../docs/DECISIONS.md)

## ライセンス

[MIT License](../../LICENSE)
