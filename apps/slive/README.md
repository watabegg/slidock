# Slive

Slidev の発表者用画面とスライドショー画面の 2 画面を提供する、Rust および Tauri ベースのデスクトップアプリケーションです。状態管理の正本として Rust コアを使用し、安定した 2 画面表示を実現します。

本プロジェクトは現在開発中であり、ソースコードは MIT ライセンスで公開しています。0.2.0 に向けて `.github/workflows/slive-installers.yml` による Linux（`ubuntu-24.04` の deb / AppImage）および Windows（`windows-latest` の NSIS exe）向けインストーラーの配布準備を進めていますが、0.2.0 のインストーラー公開は未実施です。また、Windows 環境（NSIS インストール、WebView2 ランタイム、ロック、MSVC ビルドを含む）での動作や物理 2 画面での動作は未検証です。設計上の判断理由については [DECISIONS.md](../../docs/DECISIONS.md) を参照してください。

起動時は発表者のホーム画面だけを表示します。資料を開き、「投影先の設定」で「適用」を押すとスライドショー画面が表示されます。

OS 標準の設定ファイル（Linux: `~/.config/io.github.watabegg.slive/local-config.json`（`$XDG_CONFIG_HOME` 対応）、Windows: `%APPDATA%\io.github.watabegg.slive\local-config.json`）が存在せず、明示的な設定ファイルやプロジェクト／開発フォールバックもない初回起動時は、接続先のサイト URL を入力するフォームを表示します。`https://example.com/slides/` または末尾スラッシュなしの `/slides` も受け付け、検証に成功した場合のみ設定（Config2）を OS 標準パスへ保存して再起動します。インストーラーからのリモート接続に Node、CLI、およびリポジトリは不要です。設定画面（ホーム画面左下または資料表示中右上の歯車アイコン → 接続先 → Slidock の URL → 接続して再起動）からも同じサイト URL で接続でき、接続に失敗した場合は既存の設定が保持されます。

## 主な機能と仕様

仕様の詳細に関する重複した説明を避け、各機能の解説は `../../docs/guides/` 配下の各ガイドに集約しています。

- **ノート機能**:
  - ローカルノート: ソース内の既存コメントの確認とハッシュ検証に基づいて扱います。
  - リモートノート: `local.slidev.lab/remote-notes` ディレクトリ（Linux: `~/.local/share/local.slidev.lab/remote-notes`、Windows: `%APPDATA%\local.slidev.lab\remote-notes`）に保持します。ルート（`/`）は従来のオリジン・ID・ページ単位で、非ルート（例: `/slides/`）は送信元オリジン・サイト `basePath`・デッキ ID・ページ単位で分離して保持するため、同一ホストの `/slides/` と `/talks/` で混在せず、ネットワーク送信も行いません。
- **リモート認証**: ネイティブ側でオリジンを限定したヘッダーを付与して通信します。なお、非認証リモート接続は既存の direct iframe を使用しており、WebView 自体がリダイレクトを追従するため、生レスポンスに対する 1-hop 301 厳格制限の証明はこの経路では行えない残余制約があります。
- **ネイティブプレイヤー**: native-player の Discovery manifest 契約 v1、v2、および static v3（`schemaVersion: 3`、`basePath` 付きサイト URL 対応）を受け取ります。対応デッキが存在しない公開サイトへの接続は拒否します。旧 Slive 0.1.x は v3 と Config2 を読み込めません。
- **クリック操作の制約**: 複雑なクリック操作には無条件で対応していません。制限の詳細は Workers ガイドを参照してください。
- **Node ツール CLI**: 関連する Node CLI ツールの説明は [slive-tools.md](../../docs/guides/slive-tools.md) および [cli.md](../../docs/guides/cli.md) を参照してください。

## 環境要件と実行

Slive 0.2.0 は `static`（native-player v3 / Config 2）への接続に必須です。

### インストーラーからの利用（リモート接続）

`.github/workflows/slive-installers.yml` により、Linux（`ubuntu-24.04` 向け deb / AppImage）および Windows（`windows-latest` 向け NSIS exe）のビルド構成を用意しています（`workflow_dispatch` では artifact 出力のみ、`slive-v*` タグでは Tauri バージョン一致確認後に draft release へ添付。0.2.0 インストーラーの公開・実機検証は未実施）。同ワークフローでは最小 3 ステップのビルド工程（`protocol` ビルド、`slidock` の `build:client`、`slive` UI ビルド）を実行し、インストーラーにはサンプルや Node.js、CLI は同梱せず、初回リモート接続にも Node.js / CLI / リポジトリは不要です。Windows では WebView2 の `downloadBootstrapper`（silent）を使用し、署名未設定のため SmartScreen 警告が出る場合があります（実機未確認）。既存の CLI 環境がある場合は `slive connect https://example.com/slides/` 等も利用できます（[CLI ガイド](../../docs/guides/cli.md) 参照）。

### ソースからのビルド・実行

ソースコードから直接ビルド・実行する場合は、ブラウザ環境および pnpm による依存関係の解決が前提となります。

### Linux 環境の準備
Linux 環境では、Rust、GTK、WebKitGTK、SDK、およびディスプレイ表示環境が必要です。必要に応じて以下のスクリプトで SDK の展開を行えます。

```bash
python3 apps/slive/scripts/prepare-sdk.py
```

※ このスクリプトは OS パッケージをインストールしません。Ubuntu の既存ライブラリなども必要であり、スクリプト単体ですべての依存関係が揃う保証はありません。

開発機で AT-SPI の起動に関する問題を回避する必要がある場合は、環境変数 `NO_AT_BRIDGE=1` を指定して起動してください。これは起動トラブルの回避策であり、アクセシビリティの動作を保証するものではありません。

### アプリケーションの起動
ルートディレクトリから以下のコマンドを実行します。

```bash
pnpm build:slidock:fixtures
pnpm slive:prepare
pnpm slive
```

別の Node CLI ツールを実行する場合は、以下のコマンドを使用します。

```bash
pnpm slive:cli --help
```

## 検証とテスト

各種検証およびテストは以下のコマンドで実行します。

### 型チェックおよびテスト
```bash
pnpm --filter @slidock/slive typecheck
pnpm --filter @slidock/slive test
```

### 実機検証
実行には SDK およびディスプレイ環境が必要です。

```bash
pnpm verify:workers-slive && pnpm verify:slive
```

### Rust コアのテスト
```bash
CARGO_BUILD_JOBS=2 cargo test --locked --manifest-path apps/slive/Cargo.toml -p slive-core -p slive
```

### Linux のアプリ一覧に登録

デスクトップ版をビルドした後、`node apps/slive/scripts/install-desktop.mjs` をリポジトリ直下から実行すると、現在のユーザーのアプリ一覧に Slive を登録します。設定ファイルを変える場合は第1引数にパスを指定します。登録したランチャーは、このチェックアウトの開発用バイナリを起動します。
