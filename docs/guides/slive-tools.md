# ステージツール開発者ガイド

## 責務と構成

`packages/slive-tools` では Node 側の prepare、connect、config と CLI 側の cwd、env、args が分離されています。Rust host は config、paths、commands、server の各モジュールで構成され、Rust core を正本として扱います。これらを操作する CLI は [cli.md](cli.md) から利用可能です（UI 刷新は別扱いとなります）。

## セットアップと提供機能
本パッケージは外部公開しない非公開ワークスペース `@slidock/slive-tools`（バージョン `0.1.0`）として配置され、ステージの準備と接続を担う関数、型定義、およびエラー型を提供します。

```bash
pnpm install --frozen-lockfile
pnpm build:packages
```

エクスポートされる主な要素は `prepareStage`、`connectStage`、`StageToolsError`、および関連する型定義です。

## ステージ準備 API (`prepareStage`)
ローカル配信に必要な資材を検証・配置し、設定ファイルを構築します。暗黙の作業ディレクトリ（CWD）や環境変数への依存を排除するため、APIの引数にはすべて絶対パスを指定します。

```typescript
import { prepareStage } from '@slidock/slive-tools';

const result = await prepareStage({
  site: '/abs/hub/site',
  fixturesRoot: '/abs/slides',
  configPath: '/abs/project/.slidev-stage/local-config.json',
});
// 戻り値: { config, configPath, siteRoot }
```

`receiptPath` は任意であり、明示的な絶対パスで上書きできます。省略した場合は隣接する `site.receipt.json` が既定値として使用されます。

- **マニフェスト照合と設定生成**: 既定の static ビルドに対しては、公開マニフェストの `staticRoutes` / `basePath` と `native-player.json`（`schemaVersion: 3`）を照合し、期待されるすべての物理ページを検査したうえで Config2（`schemaVersion: 2`）を生成します。`legacy` ビルドに対しては Config1（`schemaVersion: 1`）を生成します。対応デッキが存在しないサイトに対しては接続を拒否します。
- **パス解決とソース検証**: 公開マニフェスト内の `sourcePath` は引き続き受け付けますが、相対パスが含まれる場合は `legacySourceRoot`（開発ラッパーのSlidockルート）の明示指定が必要です。マニフェスト不在時の旧フィクスチャへの自動フォールバックは行われず、開発ラッパーから明示的に渡された `fallbackDecks` のみを使用します。依存 Slidev CLI のディレクトリは `dependencyRoot` で明示でき、省略時は `slive-tools` 自体が内包する 53.0.0 を使用します。承認済みソースルート（`approvedSourceRoot`）は `realpath` で検証します。レシートによるソース承認は行われず、`sourceRevision` がノートの編集を妨げることはありません。
- **データ分離と更新保護**: 公開サイトからのノート除去は Slidock のビルド処理が行い、`prepareStage` は提供された構築済みサイトをそのままコピーして `PRIVATE_NOTE_` センチネルのみを検証します。ソースパスやリビジョンなどの対応関係は非公開設定にのみ保持されます。配置処理は設定ファイルの親ディレクトリ配下にステージング領域 `versions/<unique>/site` を作成して検証とコピーを行い、権限 `0600` の設定ファイルを不可分（アトミック）に置換して確定版を `siteRoot` に指定します。以前のバージョンは保持され、自動的なガベージコレクションは行われません。設定置換前に処理が失敗した場合は旧設定とサイトがそのまま維持されます。このローカルファイルシステム上のアトミックな置換はポインタ更新を目的としており、停電耐性やネットワークファイルシステムでの動作を普遍的に保証するものではありません。同一設定ファイルに対する並行更新は、共有ロックファイル（`configPath.lock`、権限 `0600`）により拒否されます。これにより Node 側の準備・接続処理と Rust 側のノート保存処理が協調し、古い設定によって最新のサイトポインタが上書きされるのを防ぎます。
- **進捗とエラー処理**: `onProgress` コールバックにより `validate`、`copy`、`promote` の各フェーズが通知されます。処理失敗時は `process.exit` を呼ばず、型付きエラー（`StageToolsError`）で拒否します。

## ステージ接続 API (`connectStage`)
リモート配信サーバーへの接続情報を検証・取得し、設定ファイルに書き込みます。公開オプション名 `origin`（および CLI の `--origin`）は維持しつつ、値としてはデッキの `/welcome/1/` ではなくサイトのホーム URL（例: `https://slides.example.com/slides/`）を指定します。

```typescript
import { connectStage } from '@slidock/slive-tools';

const result = await connectStage({
  origin: 'https://slides.example.com/slides/',
  configPath: '/abs/project/.slidev-stage/local-config.json',
  headersFile: '/abs/private/headers.json',
});
// 戻り値: { config, configPath, unsupportedDecks }
```

- **通信仕様**: サイト URL には HTTPS、またはリテラルの HTTP ループバックアドレス（`localhost`、`127.0.0.1`、`[::1]`）のみを指定できます。`basePath` の各セグメントは ASCII `[A-Za-z0-9._~-]` のみ許可され、`%` エンコーディング、クエリ、ハッシュ、資格情報、空白、バックスラッシュ、連続スラッシュ、ドットセグメントは拒否されます（前後の空白トリムも行いません）。サーバー情報の探索は `siteUrl + 'native-player.json'` に対して行い、取得した `basePath` を期待値（`expectedBasePath`）と照合します。`native-player.json` の応答サイズ上限は 1 MiB（catalog は既存 4 MiB のまま）、タイムアウトは 10 秒とし、メタデータおよびアセット取得時はリダイレクトに追従しません。接続成功時は v1 / v2 / v3 のいずれに対しても Config2（`schemaVersion: 2`）を出力します。
- **認証と保護**: `headersFile` は同一オリジンであることを検証し、サイズ上限 64 KiB、Unix の非公開アクセス権、シンボリックリンクの不使用を要求します。機密情報のマスク処理は維持されます。既存の認証ファイルは参照のみを行い、複製や新規生成はしません。生成される設定ファイルは権限 `0600` で保護され、ブラウザに機密情報が渡ることはありません。接続処理に失敗した場合は既存の設定ファイルが維持されます。なお、テストで用いるモックヘッダーは実際の Cloudflare Access を検証するものではありません。

## 設定ロックとアップグレード

`prepare`、`connect`、および Slive のローカルノート保存処理は、設定ファイルパス `configPath` を正規化した親ディレクトリに配置される永続的なサイドカーファイル `configPath.lock` を共有して同時書き込みを制御します。プロセス間の排他制御には、Rust 側の `File::try_lock` と Node 側の `fs-ext-extra-prebuilt@2.2.17`（`flockSync('exnb')`）による OS レベルのノンブロッキングロックを使用します。Node 側では、ロック取得の競合時に `CONFIG_LOCKED`、ネイティブバインディングの読み込み失敗を含むその他の取得失敗時に `CONFIG_WRITE_FAILED` を返します。OS レベルのロックは強制終了を含むプロセス終了時に OS によって解放され、サイドカーファイル自体は完了後も保持されるため手動で削除しないでください。

存在マーカー方式を用いる旧バージョンの書き込み処理とは互換性がないため、また旧 Slive 0.1.x は v3 および Config2 を読み込めないため、アップグレードを行う際は旧バージョンの Slive および CLI の書き込みプロセスをすべて停止したうえで、両方を同時にアップデートし、再度 `connect` または `prepare` を実行してください（旧設定ファイルを手編集して新しいフィールドを追加しないでください）。古いバージョンによって作成された空のサイドカーファイル（`configPath.lock`）が残っていても削除する必要はありません。

`fs-ext-extra-prebuilt`（バージョン `2.2.17`、Node.js 24 / ABI 137 向け）には、macOS（darwin）、Windows、および Linux（glibc）の各環境における `x64` と `arm64` 向け（計 6 プラットフォーム）のビルド済みバイナリが同梱されています。ただし、実際のロードおよび実行テストまで完了しているのは **Linux x64** 環境のみです。Linux の musl 環境向けのビルド済みバイナリは提供されておらず動作サポートは保証されません。また、Windows および macOS 環境における実機でのロード・ロック動作確認も未実施（今後の確認項目）です。

## 設定ファイルのスキーマ
現在の標準スキーマは Config2（`schemaVersion: 2`）です。新規のリモート接続（v1 / v2 / v3 いずれも）および static ローカル prepare で使用され、トップレベルに `decks`、`notes`、`approvedSourceRoot`、`viewerBasePath`、`playerSchemaVersion` を配置し、各 deck オブジェクト内に `routing` を配置します。配信先としてローカルの `siteRoot` またはリモートの `viewerOrigin`（`https://host:port` のような origin）のどちらか一方のみを排他で指定します。`authHeadersFile` はリモート接続時のみ任意で指定できます。`notes` はリモート接続時は `{}`、ローカル時はプライベートレシートからの既存ソースマップを保持します。

```json
{
  "schemaVersion": 2,
  "viewerBasePath": "/slides/",
  "playerSchemaVersion": 3,
  "decks": [
    {
      "id": "demo",
      "revision": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      "entry": "/slides/demo/1/",
      "clickTotals": [0],
      "routing": {
        "kind": "directory-index"
      }
    }
  ],
  "notes": {},
  "approvedSourceRoot": "/abs/slides",
  "siteRoot": "/abs/project/.slidev-stage/versions/v1/site"
}
```

旧スキーマ（`schemaVersion: 1`）および `schemaVersion` を持たない既存設定も互換性のため自動書き換えを行わずにサポートされ、root / legacy-history として読み込まれます（Config 1 のローカル配信は `siteRoot` を明示し、バージョンなしの既存設定のみ設定ファイルの親ディレクトリ配下の `site` が推測されます。旧来の `viewerOrigin` もリモートとして動作します）。

Rust 内部では `Playback` 列挙型によってローカルとリモートを分離しています。

## 起動コマンドと開発ラッパー
ホスト環境の起動には以下のコマンドを使用します。

```bash
pnpm slive --config /abs/project/.slidev-stage/local-config.json
```

- **起動とパス探索**: `run.sh` は呼び出し元の CWD を変更せずに引数を転送します。ホスト側での設定ファイルの探索順序は、コマンドラインで明示された `--config`、次に `cwd/.slidev-stage/local-config.json`、デバッグビルド時は開発成果物へのフォールバック、最後に OS 標準設定パス（Linux: `~/.config/io.github.watabegg.slive/local-config.json`、Windows: `%APPDATA%\io.github.watabegg.slive\local-config.json`）です。リリースビルドではチェックアウト先への暗黙のフォールバックは存在しません。
- **初回起動と設定画面からの URL 接続**: OS 標準設定が未存在で明示設定や project/dev フォールバックもない場合、初回起動時にサイト URL 入力フォームが表示されます。また、ホーム左下「設定」（資料表示中は右上歯車）→「接続先」→「Slidock の URL」からもサブパス付きサイト URL（`https://example.com/slides/` 等）を接続できます（`static` / v3 への接続には Slive 0.2.0 が必須です。詳細は [apps/slive/README.md](../../apps/slive/README.md) を参照）。
- **相対パスの解決**: `--config` に相対パスが渡された場合は呼び出し元の CWD を基準に解決され、絶対パスであれば空の CWD でも動作します。ソースパスなどの旧来の相対パスは、`realpath` で検証された絶対パスのみを受け付けます。
- **開発ラッパー**: 既存の運用との互換性を保つため、`pnpm slive:prepare` および `node apps/slive/scripts/connect.mjs <origin> [--headers-file ...] [--config ...]` が維持されています。`prepare` は `--site`、`--fixtures-root`、`--receipt`、`--config` を受け付けます。互換用として `apps/slive/artifacts/local-config.json` を既定値として使用しますが、個別プロジェクトでは明示的に `--config` を指定してください。サービス層がプロジェクトの既定パスを独自に決定することはありません。

## ノートデータの保持仕様
- **リモートノート**: OS の標準データディレクトリ配下の `local.slidev.lab/remote-notes`（Linux: `~/.local/share/local.slidev.lab/remote-notes`、Windows: `%APPDATA%\local.slidev.lab\remote-notes`）に保存され、プロジェクト設定から独立して維持されます。ルート（`/`）は従来の `origin/deck/page` キーを使用し、非ルート（例: `/slides/`）は `site-v1:` + `JSON.stringify([canonicalSourceOrigin, canonicalBasePath, deckId, page])` によって送信元オリジン・サイト `basePath`・デッキ ID・ページ単位で分離されます。プロキシポート、クリック数、リビジョンはキーに含めず、別 `basePath` からルートへのフォールバックや自動移行は行いません。
- **ローカルノート**: ソース Markdown 内の HTML コメントとして保持され、リビジョンの競合検証を行います。
- 設定ファイルの配置場所を変更しても、ノートデータの保存領域は自動で移行されません。

## 検証手順
検証結果の件数は `docs/results/final-regression.json` に記録されます。動作の再現と検証は以下の手順で行います。

```bash
pnpm test:slive-tools # Node サービス層テスト、および Rust コア、認証、ホスト設定の検証
pnpm check            # 静的解析と整合性の確認
pnpm verify:slive     # prepare、デスクトップビルド、Chromium プロトコル、WebKit ネイティブ表示の検証
```

- **前提環境**: Linux デスクトップ環境および SDK が必要であり、環境が不足している場合は準備ゲートで明示的に失敗します。
- **スコープ**: WebKit の検証結果は Chromium と明確に区別されます。また、Windows 環境、物理マルチディスプレイ（全 OS）、および実際のクラウド環境は本検証の対象外です。
