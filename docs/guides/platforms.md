# Slidockサーバーの実行環境と導入

本ドキュメントは、Slidockサーバーを運用または開発するエンジニアに向けて、サポートされている各実行環境の責務分担、Node.js環境でのローカル起動手順、本番環境向けのストレージ構成、コンテナおよびデプロイ用テンプレートの利用方法、プライベートパッケージの導入手順、ならびに現在の制約事項を解説する導入ガイドです。アーキテクチャの背景や決定事項については [../DECISIONS.md](../DECISIONS.md) を、Cloudflare Workers 固有の運用については [workers.md](workers.md) を、CLI の利用法については [cli.md](cli.md) を参照してください。

## 実行環境とパッケージの責務分担

Slidockサーバーは、中核ロジックを共有パッケージに集約し、実行基盤や永続化の差異をアダプター層で吸収する構成を採用しています。

### パッケージ構成と責務

| パッケージ | 主な責務と対応環境 | 依存関係と補足 |
| :--- | :--- | :--- |
| `packages/server` | コアロジック（HTTP ルーティング、配信処理 `publishDeck`、スライドコンパイラ） | 外部プラットフォーム依存を持たず、ES2022 および DOM 型定義のみに依存（`types: []`）。`createHubServer(options)` は `{ fetch(Request): Promise<Response> }` オブジェクトを返却 |
| `packages/protocol` | サーバー・クライアント間のデータ構造および API リクエスト／レスポンス型定義 | 共通型定義 |
| `packages/slidev-adapter` | Slidev スライドのパース、メタデータ抽出、ビルド連携 | スライド変換抽象化 |
| `packages/adapter-cloudflare` | Cloudflare Workers 環境への接続。R2（`FILES`）、Durable Objects（`VERSIONS`、`CATALOG`）、静的アセット（`STATIC`）、プロファイル環境変数のマッピングとサムネイル取得 | Wrangler 生成型および実プラットフォーム型を使用。Durable Objects の `DeckVersions` クラスや SQL 状態は `apps/slidock-worker/src/versions.ts`、`CatalogIndex` は `apps/slidock-worker/src/catalog-index.ts`、マイグレーション v1/v2 設定は `apps/slidock-worker/wrangler.jsonc` に配置され、本アダプターには内包されない |
| `packages/adapter-node` | Node.js 環境への接続。`@hono/node-server` による HTTP 起動、ローカルファイルシステム成果物保存、インメモリ配信ストア、静的アセット配信 | HTTP 起動や静的アセット配信は Node.js 実行共通で利用され、ファイルシステム保存とインメモリ配信ストアのみがローカル開発専用 |
| `packages/storage-s3` | AWS S3 をバックエンドとする成果物保存（`ArtifactStore`）の実装 | AWS SDK クレデンシャルチェーンに依存。ストリーム PUT はメモリへバッファして Content-Length を指定した単一条件付き PUT として送信 |
| `packages/storage-gcs` | Google Cloud Storage をバックエンドとする成果物保存（`ArtifactStore`）の実装 | Google Cloud ADC（Application Default Credentials）に依存。GCS SDK 依存関係を隔離 |
| `packages/state-postgres` | PostgreSQL をバックエンドとする配信ストア（`PublicationStore`）の実装 | `pg.Pool` を利用したマニフェスト永続化、世代管理、初期化関数を提供 |
| `apps/slidock-server` | Node.js リファレンスサーバーアプリケーション | 各種アダプターと永続化層を統合して起動 |

## Node.js環境でのローカル起動とCLI配信

Node.js 環境上で手軽にサーバーを起動し、CLI からスライドを配信して動作確認を行えます。

### 前提条件

- Node.js 24.22.1 以上
- pnpm 12.3.4
- 初回ビルド時のインターネット接続（オフラインでの依存関係導入はキャッシュメタデータの欠落により保証されません）

### ソースコードからの起動手順

1. 依存関係のインストールとサーバーランタイムの事前ビルドを実行します。
   ```bash
   pnpm install --frozen-lockfile
   pnpm build:server-runtime
   ```
   ※ `build:server-runtime` は単一のビルダー（`apps/slidock-worker/scripts/build-runtime.mjs`）を実行し、`apps/slidock-worker/artifacts/site` 配下に静的アセットと `runtime-manifest.json` を生成します。

2. ローカルでの変更操作を許可して開発サーバーを起動します。
   ```bash
   HUB_ALLOW_LOCAL_MUTATIONS=true HUB_JOBS_ENABLED=true pnpm dev:server
   ```
   サーバーはデフォルトで `127.0.0.1:4180` で待機します。

3. 別のターミナルから CLI を用いてスライドを配信します。
   ```bash
   pnpm slidock publish --origin http://127.0.0.1:4180 --id demo/intro --source examples/workers/slides.md
   ```

### ローカル起動時の挙動と留意事項

- ローカルのデフォルト構成では、インメモリ配信ストア（`HUB_PUBLICATIONS=memory`）とファイルシステム成果物保存（`HUB_STORAGE=filesystem`）が使用されます。上記の `HUB_JOBS_ENABLED=true` はジョブ受付を明示的に有効にし、インメモリ構成では API と同一 Node プロセス内に開発用 worker を起動します。再起動後も残るジョブ処理には PostgreSQL 構成を使用してください。
- サーバーを再起動すると、インメモリに保持されていた配信ポインタ（`current`）は失われますが、ファイルシステム上の成果物実体（`artifacts/hub-server/objects` 配下）は残存します。
- `HUB_ALLOW_LOCAL_MUTATIONS=true` は、本番環境以外で `HUB_PUBLISH_TOKEN` が未設定のときに使う認証フォールバックです。Node リファレンスアプリは `HOST` が文字どおり `127.0.0.1` または `::1`（既定値は `127.0.0.1`）の場合だけ設定を受け付け、`localhost` は拒否します。共通サーバーもリクエスト URL のホスト名を検査しますが、カスタム統合では信頼できるトランスポートやリッスン先の境界を別途制限し、呼び出し元が指定できる `Host` ヘッダーだけでローカル接続を判定してはいけません。
- 認証が必要な環境に対して CLI から配信を行う場合は、パーミッション `0600` の設定ファイル（`--headers-file`）を介して Bearer トークンを渡してください。詳細は [cli.md](cli.md) を参照してください。

## 環境変数一覧と設定仕様

サーバーアプリケーション（`apps/slidock-server/src/config.ts` および `start.ts`）で読み込まれる環境変数の仕様は以下のとおりです。

| 環境変数名 | デフォルト値 | 許容値 / 型 | 説明 |
| :--- | :--- | :--- | :--- |
| `NODE_ENV` | なし | 文字列 | `production` 指定時、`HUB_STORAGE=filesystem` または `HUB_PUBLICATIONS=memory` の組み合わせは起動時に明示的に拒否されます |
| `HOST` | `127.0.0.1` | 任意のホスト名文字列 | サーバーがリッスンするホストアドレス |
| `PORT` | `4180` | 整数（`0`〜`65535`） | リッスンポート番号。`0` を指定した場合はエフェメラルポートを使用 |
| `HUB_STATIC_DIR` | `apps/slidock-worker/artifacts/site` | ディレクトリパス | 静的アセット配置先。ビルド済みの `runtime-manifest.json` が必須であり、プロファイルはこのマニフェストから導出されます（Node.js 環境向けの `PROFILE_*` 環境変数は存在しません） |
| `HUB_STORAGE` | `filesystem` | `filesystem` / `s3` / `gcs` | 成果物の保存先ドライバー |
| `HUB_ARTIFACT_DIR` | `artifacts/hub-server/objects` | ディレクトリパス | `HUB_STORAGE=filesystem` 選択時の保存先ディレクトリ |
| `HUB_BUCKET` | なし | 文字列 | `s3` または `gcs` 利用時に必須となるバケット名 |
| `AWS_REGION` | なし | 文字列 | S3 利用時のリージョン名（任意） |
| `HUB_S3_ENDPOINT` | なし | URL 文字列 | S3 互換ストレージやローカル検証用のエンドポイント URL（任意） |
| `HUB_S3_FORCE_PATH_STYLE` | なし | `true` / `false` | S3 パススタイルアクセスの強制（ローカル互換ストレージ等で使用） |
| `GOOGLE_CLOUD_PROJECT` | なし | 文字列 | GCS 利用時のプロジェクト ID（任意） |
| `HUB_PUBLICATIONS` | `memory` | `memory` / `postgres` | 配信状態ストアのドライバー |
| `HUB_DATABASE_URL` | なし | 接続 URL 文字列 | `postgres` 利用時に必須となる PostgreSQL 接続文字列 |
| `HUB_DATABASE_INIT` | なし | `true` / `false` | `true` の場合、サーバー起動時にテーブル初期化を実行します（リクエストごとではありません）。未指定または `false` の場合は初期化を行いません |
| `HUB_JOBS_ENABLED` | 未設定 | `true` / `false` | 設定するとジョブストアを構成します。`true` は新規受付を有効化し、`false` は新規受付を止めつつ設定済みストアを worker が読み取り、既存ジョブを drain できるようにします |
| `HUB_THUMBNAIL_RENDERER` | `none` | `none` / `playwright` | Node の自動サムネイル生成は既定で無効です。`playwright` の場合は Chromium 実行ファイルと `HUB_PUBLIC_ORIGIN` も必要です |
| `HUB_CHROMIUM_EXECUTABLE` | なし | 実行ファイルパス | Playwright renderer が起動する Chromium の明示的なパス |
| `HUB_PUBLIC_ORIGIN` | なし | HTTP(S) origin | 任意 renderer が接続するスライドの origin。`playwright` 使用時は必須で、API リクエストから推測しません |
| `HUB_PUBLISH_TOKEN` | なし | 文字列 | 設定時、Bearer トークンによる変更操作（mutation）を有効化 |
| `HUB_ALLOW_LOCAL_MUTATIONS` | なし | `true` / `false` | `true` は本番以外・`HUB_PUBLISH_TOKEN` 未設定でのみ有効。Node リファレンスアプリは `HOST=127.0.0.1` または `::1` のみ許可し、`localhost` は受け付けません |

クラウドストレージの認証情報はコードやリポジトリ、コンテナイメージに直接埋め込まず、AWS SDK 標準の認証情報チェーン、または Google Cloud の ADC（Application Default Credentials）を使用します。

## 本番ストレージ構成とPostgreSQL配信ストア

本番環境（`NODE_ENV=production`）では、成果物保存先に S3 または GCS を、配信状態ストアに PostgreSQL を組み合わせて運用します。

### 配信状態の永続化モデル

PostgreSQL ストアでは、`hub_publications` にデッキ単位の最新マニフェストと世代番号（`generation`）を保持し、公開済みリビジョンの台帳 `hub_publication_revisions` と一覧用の `hub_catalog` を同じトランザクションで更新します。

- **`begin`（配信開始）**: アトミックな UPSERT を実行し、世代番号（`generation bigint`）をインクリメントします。この時点では既存の `current_manifest` は上書きされず維持されます。
- **成果物永続化とインデックスマーカー**: 生成された成果物群とマニフェストをオブジェクトストレージに永続化した後、インデックスマーカーを配置します。
- **`commit`（配信確定）**: 直前の `begin` で発行された最新トークンと合致する場合に限り、条件付き UPDATE を実行して `current_manifest` を更新します。同一の最新トークンを用いた再コミットは許容されます。
- **競合調停規則（latest-begin-wins）**: 最新の `begin` が常に優先されます。新しく開始された `begin` が正常に発行された後に公開処理が失敗した場合、その新しい世代によってそれ以前の古いトークンは無効化されます。一方で、データベース接続失敗などでストレージ更新に至らず失敗した `begin` は、既存のトークンを無効化しません。
- **障害時の保護**: 処理の失敗時や HTTP 409 競合が発生した場合も、既存の `current` 状態は保護されます。
- **設計境界**: デッキをまたぐグローバルトランザクション、オブジェクトストレージの CAS（Compare-And-Swap）による配信ドライバー、外部 broker の導入は行いません。PostgreSQL では公開状態と公開ジョブを同じトランザクションで更新し、worker は `SKIP LOCKED` によるポーリングで処理します。

### データベーススキーマ

```sql
CREATE TABLE IF NOT EXISTS hub_publications (
  deck_id text PRIMARY KEY,
  generation bigint NOT NULL CHECK (generation >= 0),
  current_manifest jsonb
);
```

公開ジョブを有効にする場合は `HUB_JOBS_ENABLED=true` を設定し、既存の `hub_publications` テーブルを用意した上で、デプロイ前に `002-publication-jobs.sql`、`003-job-retention.sql`、`004-job-cleanup-schedule.sql`、`005-publication-revisions.sql`、`006-catalog-index.sql` を順に適用します（ファイルは `packages/state-postgres/migrations/` にあります）。PostgreSQL 構成では API（`node dist/start.js`）と worker（`node dist/worker.js`）を別プロセスで起動し、同じ DB と ArtifactStore を使います。worker の既定並列数は 2 です。`HUB_JOBS_ENABLED=false` は新規受付を止めても job store を構成したままにし、worker は既存ジョブを drain できます。ローカル memory は再起動でジョブ状態が失われるため開発用です。自動クリーンアップはこの worker が実行し、API プロセス単体では動作しません。詳細は[公開ジョブガイド](publication-jobs.md)を参照してください。

### 既存環境の移行（公開台帳・カタログ）

公開台帳とカタログインデックスを導入する際は、新規公開を停止した状態でバックアップを取り、利用中のバックエンドに応じたスキーマ更新とカタログのバックフィルを行ってから公開受付を再開してください。

1. **新規公開の停止と完了待ち**
   `HUB_JOBS_ENABLED=false` で非同期の公開ジョブの新規受付を停止し、あわせてデプロイ構成や受付制御により同期公開（`POST /api/decks/:id`）の新規受付も停止します。その後、ワーカーを稼働させたまま、進行中の同期公開および公開ジョブがすべて完了するまで待機します。

2. **変更前のバックアップとジョブ結果の保持**
   変更前に、公開成果物および利用中の状態ストア（PostgreSQL データベースまたは Cloudflare Durable Objects）をバックアップします。保持済みの公開ジョブ結果を公開台帳へ取り込む場合は、`005-publication-revisions.sql` によるバックフィルが完了するまで自動クリーンアップを停止してジョブ結果を保持してください。

3. **PostgreSQL のマイグレーション（PostgreSQL 利用時）**
   既存の `hub_publications` テーブルがあるデータベースに対し、`packages/state-postgres/migrations` 配下の SQL を順番に適用します。

   - `002-publication-jobs.sql`、`003-job-retention.sql`、`004-job-cleanup-schedule.sql`（未適用の場合）
   - `005-publication-revisions.sql`（現行の公開状態および保持済みの公開ジョブ結果のみを公開台帳へ記録）
   - `006-catalog-index.sql`（`hub_catalog` テーブルを作成）

   `005` と `006` は非同期ジョブを無効化している環境でも読み取りと同期公開に必須です。`HUB_DATABASE_INIT=false` のテンプレート構成では新しい API サーバーやワーカーを起動する前に手動で適用してください（`HUB_DATABASE_INIT=true` による初期化もありますがデフォルトではありません）。

4. **Cloudflare Durable Objects の更新（Cloudflare 利用時）**
   Wrangler の設定では `v1` の `DeckVersions` を維持したまま `v2` で `CatalogIndex` と `CATALOG` バインディングを追加します。`DeckVersions` は各インスタンスの初期化時にスキーマバージョン `5` へ初期化またはアップグレードされるため、一度スキーマバージョン `5` へ更新されたインスタンスは、以降スキーマバージョン `4` 以下のみに対応する旧コードでは拒否されてダウングレードできません。

5. **新サービス起動とインデックス構築スクリプトの実行**
   新規公開を停止したまま新しい API サーバーとワーカーを起動し、環境変数 `PUBLISH_TOKEN` を設定してリポジトリから次のスクリプトを実行します（`--headers-file` は使用しません）。

   ```bash
   node scripts/migrate-publication-index.mjs <hub-origin>
   ```

   スクリプトが呼び出す `POST /api/publication-index` は、インデックスマーカーと正本となる現行の公開状態からカタログ射影を構築します（公開台帳のマイグレーションは代替しません）。続いてスクリプトはすべての `/catalog.json` ページを取得し、一意な行を `deckId` のみでソートした `[deckId, revision]` の組から算出した SHA-256 ダイジェストの期待値と実測値、件数、および既存サムネイルの有無を検証します（Cloudflare の結果整合性のため最大 60 秒待機します）。

6. **実行結果の照合と公開受付の再開**
   成功時は JSON 形式で `scanned`・`skipped`・`indexed`・`digest` が出力されます。`indexed` の件数とデッキ集合が期待する現行公開の一覧と一致することを照合し、`skipped` は孤立オブジェクトか正本の現行状態欠落かを調査してください。期待する現行公開のスキップや不一致がある場合は、公開停止を維持したまま原因を修正してスクリプトを再実行します（再実行は冪等です）。出力を記録して一致を確認した後にのみ、新規公開の受付を再開してください。

7. **復旧境界と移行後の挙動・検証状況**
   移行に失敗した場合は公開停止を維持したままスキーマ・バインディング・現行状態・マーカーを修正してスクリプトを再実行します。コード上、スキーマバージョン `5` へ更新した `DeckVersions` をその場で `4` 以下へ戻すことはできず、バックアップからの復旧手順や本番環境での復元は未リハーサルです。移行後、台帳上の証明記録を持たない古いピン留め公開へのアクセスは `Cache-Control: no-store` 付きで `404` を返し、オブジェクトが存在しても自動補完されません（証明済みの履歴は維持されます）。本手順はローカルの PostgreSQL と `workerd` で確認済みですが、実際の Cloudflare 環境および本番 PostgreSQL での移行リハーサルは未実施です。

## コンテナ環境とデプロイ用テンプレート

### DockerfileによるOCIイメージのビルド

リポジトリルートから以下のコマンドでビルドします。

```bash
docker build -f apps/slidock-server/Dockerfile -t slidock:server .
```

- マルチステージビルドにより、単一のランタイムビルダーで静的アセットを構築し、本番依存関係のみ（`deploy --prod`）で構成されたアプリケーションイメージを出力します。
- イメージ内のランタイム環境変数は `NODE_ENV=production`、`HOST=0.0.0.0`、`PORT=8080`、`HUB_STATIC_DIR=/app/static` です。本番起動には S3/GCS および PostgreSQL の環境変数を注入する必要があります。

### ローカル検証用Docker Compose

ローカルで PostgreSQL と組み合わせた動作確認を行うための構成が `apps/slidock-server/deploy/compose.yaml` に用意されています。

```bash
docker compose -f apps/slidock-server/deploy/compose.yaml up --build
```

- 開発用構成（`HUB_STORAGE=filesystem` + PostgreSQL）で動作し、`localhost:8080` で待機します。
- テスト用の固定トークン `local-dev-only-publish-token` が設定されており、CLI からの接続には `--headers-file` による認証が必要です。この固定認証情報を本番環境で使用してはなりません。クリーンインストール検証の範囲と結果は[フォローアップ記録](../results/publication-jobs-followup.json)に記録します。
- API と `node dist/worker.js` は別サービスで同じ PostgreSQL と成果物 volume を使います。両方に `HUB_JOBS_ENABLED` を設定し、`HUB_JOBS_ENABLED=false` に切り替えると新規受付を止めて worker の drain を続けられます。
- Compose は `HUB_THUMBNAIL_RENDERER=none` を既定とします。任意で Playwright を使う場合は `HUB_INSTALL_CHROMIUM=true` でイメージをビルドし、`HUB_THUMBNAIL_RENDERER=playwright` を設定します。イメージの build は browser を自動ダウンロードせず、Compose の API はクライアント向け localhost origin、renderer worker は内部 `http://hub:8080` origin を使います。

### クラウドデプロイ用テンプレート

デプロイ構成のひな型として以下のテンプレートが同梱されています。

- **AWS ECS Fargate向け**: `apps/slidock-server/deploy/aws-ecs-task-definition.template.json`（ECS Fargate + S3 + PostgreSQL）
- **Google Cloud Run向け**: `apps/slidock-server/deploy/gcp-cloud-run-service.template.yaml`（Cloud Run + GCS + PostgreSQL）

`apps/slidock-server/deploy/aws-ecs-task-definition.template.json` および `apps/slidock-server/deploy/gcp-cloud-run-service.template.yaml` は、リソースをプロビジョニングするコマンドではなく参照用の設定テンプレートであるため、含まれるすべての `REPLACE_*` プレースホルダーを運用者の実際の値に置き換える必要があります。テンプレートは PostgreSQL の API と別 worker を `HUB_PUBLICATIONS=postgres`、`HUB_JOBS_ENABLED=true` で構成し、両方に同じ database と ArtifactStore の設定を渡します。`HUB_DATABASE_INIT=false` のため、既存の `hub_publications` テーブルを用意した上で `002-publication-jobs.sql`、`003-job-retention.sql`、`004-job-cleanup-schedule.sql`、`005-publication-revisions.sql`、`006-catalog-index.sql`（`packages/state-postgres/migrations/`）をデプロイ前に順に適用してください。クリーンアップを使う実行主体には、対象となる private input のみを削除できる `s3:DeleteObject` または `storage.objects.delete` が必要です。実際の AWS/GCP 受け入れ検証、デプロイ、IAM やネットワークの設定検証は実施されていないため、利用側で既存の bucket、接続可能な PostgreSQL database、実行・サービスアカウントの IAM 権限、シークレット連携、ネットワーク設定、イメージレジストリとイメージを事前に準備してください。

いずれのテンプレートも `HUB_DATABASE_INIT=false`、`HUB_THUMBNAIL_RENDERER=none` を設定しています。レンダラーを有効にする場合は Chromium を明示的に含むイメージをビルドして `HUB_THUMBNAIL_RENDERER=playwright`、`HUB_CHROMIUM_EXECUTABLE`、`HUB_PUBLIC_ORIGIN` を構成してください。Playwright のインストールはブラウザを自動ダウンロードしません。認証情報はテンプレートやイメージ内に含めず、各種シークレット管理サービスから注入してください。テンプレート単体でのデプロイコマンドや実環境での展開テストは提供されていません。

クリーンアップはオブジェクトキーの削除を要求しますが、S3 バージョニングでは delete marker が作成され、GCS の soft delete や Object Versioning では過去データが保持される場合があります。物理消去やバックアップの消去を保証しない点と、削除権限の設定は[公開ジョブガイド](publication-jobs.md)を参照してください。詳細は公式資料の [S3 DeleteObject](https://docs.aws.amazon.com/AmazonS3/latest/API/API_DeleteObject.html)、[Cloud Storage deleting objects](https://docs.cloud.google.com/storage/docs/deleting-objects)、[soft delete](https://docs.cloud.google.com/storage/docs/soft-delete)、[Object Versioning](https://docs.cloud.google.com/storage/docs/object-versioning) を参照してください。

Cloudflare Workers では `DeckVersions` と Wrangler migration v1 を維持し、migration v2 で `CatalogIndex`（`CATALOG`）を追加します。`DeckVersions` の内部 SQLite スキーマは v5 となり、初期化後は v4 以前しか扱えない旧コードへ戻せません。無停止移行や旧イメージへのロールバックは検証されていません。既存の alarm は publication の後に自動クリーンアップも試し、外部 cron や新しい queue は追加しません。初期化前の完了 job は自動では再登録されないため、後続 publication がない場合は手動 `slidock jobs cleanup` が必要です。詳細と検証状況は[公開ジョブガイド](publication-jobs.md)および[自動保持記録](../results/publication-jobs-auto-retention.json)を参照してください。

## プライベートtarballパッケージの利用

外部プロジェクトや独自のサーバー構成にライブラリを組み込むために、プライベート tarball パッケージ群を出力できます。

### パッケージの出力

```bash
pnpm pack:server
```
出力先 `artifacts/server-package/` には、`package.json`、`pnpm-workspace.yaml`、および `tarballs/` ディレクトリ配下に9つのパッケージ（`protocol`、`slidev-adapter`、`server`、`adapter-cloudflare`、`adapter-node`、`storage-s3`、`storage-gcs`、`state-postgres`、`renderer-playwright`）が生成されます。

### パッケージの制約と導入手順

- ソースコードディレクトリは不要ですが、外部 npm レジストリへの依存関係解決は必要です（オフライン導入は保証されません）。
- **含まれない成果物**: この tarball セットには `server-app`、ビルド済みランタイム出力、および CLI ツールは含まれません（CLI は別途 `pnpm pack:cli` で出力します）。
- 利用先では `artifacts/server-package` ディレクトリ全体を相対パス構造を維持してコピーし、以下を実行します。
  ```bash
  pnpm install --ignore-scripts
  ```
- インポートの疎通確認は以下で行えます（モジュールのインポート可否を確認するものであり、完全なワークフローを検証するものではありません）。
  ```bash
  node --input-type=module -e 'import {createHubServer} from "@slidock/server"; console.log(typeof createHubServer)'
  ```
- 独自のカスタムサーバーを構築する場合はランタイムアセットを別途準備してライブラリ群と合成する必要があります。既製のリファレンスサーバーをそのまま利用する場合は、ソースリポジトリのチェックアウトを推奨します。

## HTTPルーティングとコンパイラ仕様

中核ロジックの契約および制限事項の概要は以下のとおりです（詳細な背景は [../DECISIONS.md](../DECISIONS.md) を参照）。

- **HTTP エンドポイント**: `/catalog.json`（カタログ v1、カーソル対応）、`/native-player.json`（再生方式として `revision` クエリパラメータ指定を案内するネイティブプレイヤー文書 v2）、`/api/catalog`（レガシー）、`/api/decks/:id`（GET/POST、リビジョン指定対応）、`/api/thumbnail/:id`（PUT/POST）、`/releases/...`（不変アセット配信）。デッキドキュメントの GET/HEAD 要求は `revision` クエリを保持して固定済みリビジョンではアーカイブ済み HTML、旧形式では `/index.html` を取得して返却し、外部リダイレクトは行いません。存在しない API 等への SPA フォールバックは行いません。
- **公開ジョブ API**: `GET /api/capabilities`、`POST /api/jobs`、status、deck jobs list、retry を提供します。submit は CLI からの HTTP リクエストで受け付け、直接オブジェクトストレージへのアップロードや通知 webhook は使いません。状態遷移と運用は[公開ジョブガイド](publication-jobs.md)を参照してください。
- **入力上限とリクエスト検証**: 1 回の公開に含まれるアセット数は最大 `128` 件（空コンテンツのファイルを含む）、各アセット名はディレクトリと拡張子を含む相対 ASCII パス全体で UTF-8 `240` バイト以内とし、これらを超過した場合は同期公開および公開ジョブ送信のいずれでも世代予約やストレージ書き込みを行う前にリクエストフェーズの `HTTP 400` で拒否します。既存の JSON ペイロード上限 `512 KiB`、スライド最大 `100` 枚（同期公開時はアーカイブ準備後のコンパイル時に検証）、許可拡張子（`.svg`・`.txt`・`.css`）も引き続き適用されます。
- **コンパイラの信頼境界と禁止構文**: スライド作成者は信頼された利用者であることを前提としており、悪意ある作成者の隔離ではなく Vue の式・ディレクティブ・コンポーネントの利用を許可しています。コンパイラポリシーバージョン 2 では、生の `<script>`・`<object>`・`<embed>`、大文字小文字を区別しない静的な `on*` 属性、`srcdoc`、および Markdown リンク内を含む `javascript:`・`vbscript:`・アクティブな `data:` URL を黙って除去せず、該当するスライド番号を示して拒否します。
- **配信 HTML への CSP 適用**: 固定経路およびレガシー経路から配信されるスライド HTML の `GET`・`HEAD` 応答には、Content Security Policy（CSP）として `script-src 'self' 'sha256-…'`（スライド用タグ挿入前の元の固定またはレガシーランタイム HTML から算出した固定インラインブートストラップのハッシュ）、`script-src-attr 'none'`、`object-src 'none'`、`base-uri 'self'` を設定し、インラインスタイルを許可します（ルート経路や静的経路には一律には適用されません）。詳細は[設計判断](../DECISIONS.md)の項目 30 を参照してください。
- **サムネイル生成の環境差分**: Cloudflare Workers の自動生成には Browser Rendering の `BROWSER` バインディングと Wrangler 変数 `PUBLIC_ORIGIN` の両方が必要で、どちらかがなければ生成結果は利用不可になります。Node.js リファレンス環境では `HUB_THUMBNAIL_RENDERER=playwright`、Chromium 実行ファイル、`HUB_PUBLIC_ORIGIN` を明示した場合に自動生成を利用できます。どちらも renderer がない場合、`POST /api/thumbnail/:id` は画像がキャッシュ済みなら利用できますが、未生成画像では 503 を返します。レンダラーを使わない場合も、1200×675・4 MiB 以下の有効な PNG を直接 `PUT` 登録できます。ライブラリ利用側は `renderThumbnail` を注入できます。

Slidock のカスタムサーバーは `HubServerOptions.onJobEvent` に telemetry callback を渡せます。イベントには phase、attempt、queue age、duration、status、error code が含まれ、Node.js / Cloudflare の参照アダプターは機密内容を含めず JSON として記録します。

## 検証状況とスコープ・制約事項

### 検証状況とローカルゲート

ローカル環境における各種ゲート検証（`pnpm check`、`pnpm verify:server`、`pnpm verify:packed-server`、Docker ビルド検証）は成功しています。具体的なテストケース数やアサーション結果の詳細は [platform-portability.json](../results/platform-portability.json) を参照してください。なお、ローカル検証において PostgreSQL はローカル実 DB、S3 は SDK とローカル HTTP フィクスチャ、GCS は注入フィクスチャを用いてテストされました。

### 未検証事項

- 実際の AWS、Google Cloud、Cloudflare Access 環境での受け入れ検証、およびクラウド実環境へのデプロイは未実施です。
- CI ワークフローの実行および今回の native Slive 検証は実施していません。

### 運用上の制約とスコープ外事項

- **スコープ外の機能**: npm レジストリへのパッケージ公開、汎用バイナリ配布、DynamoDB / Firestore や AWS Lambda / API Gateway 向けアダプター、オブジェクトストレージ CAS による配信ドライバー、外部メッセージブローカーとの統合は対象外です。公開ジョブとその有界再試行については[公開ジョブガイド](publication-jobs.md)を参照してください。

## ランタイムの固定と保持

ランタイム固定（Runtime Pinning）はスライド公開時の表示再現性を担保する仕組みです。ビルド時にレシピ版を含むプロファイル指紋からIDを導出し、記述子 `runtime-manifest.json.runtime`（スキーマバージョン1、ファイル一覧、SHA-256、サイズ、Content-Type）を生成してHTML、JS、CSS、フォント等を `/runtimes/<id>/` 配下に集約します。ルートカタログは現行デプロイメントのまま維持されます。公開マニフェストの任意項目 `runtimeId` はリビジョン計算に含まれ、スライドは `/runtimes/<id>/_runtime/vue.js` と `bridge.js` を読み込みます。CloudflareとNode実装は公開前にスナップショットを既存のArtifactStore（R2、S3、GCS、ローカルファイルシステム）へアーカイブします。整合性ハッシュ検証と条件付き不変書き込みを行い、準備完了記述子 `runtime-index/<id>.json` を最後に配置します。失敗時は直前の公開状態を維持し、スナップショットはスライド間で再利用されます。

準備完了マーカーが完全に一致する場合、ランタイムはマーカーに対する 1 回の `GET` リクエストで確認を完了し、成果物本体の再取得やハッシュの再計算を省略します。公開済みの成果物は不変のデータとして保持されるため、後から成果物本体が欠損していることが判明した場合、読み取り処理は `503` エラーを返し、自動フォールバックは行いません。なお、新しいバリデーターでは文字列に対する検証が追加されていますが、すでにピン留めされている既存の公開物の扱いに変更はありません。

スライドのGET/HEAD要求には現行の静的HTMLではなく指定リリースのアーカイブ済みHTMLを返します。初回フェッチ時に選択リビジョンをサーバーが埋め込むため、並行公開時でもHTML取得と起動の間でマニフェストが入れ替わる競合は生じません。ネイティブのリビジョン照会規約は維持されます。アーカイブ欠損時は明示的エラーを返し、現行ランタイムへのフォールバックは決して行いません。なお本方式は保管アーカイブの維持が前提であり、将来のサーバーやプロトコル変更に対する永続的な互換性までは保証しません。

`runtimeId` のない過去ビルドや旧マニフェストは従来の挙動を維持し、遡及して保護されません。欠損した過去のランタイムは事後復元できないため、過去に未固定で公開されたURLが保護されたとはみなせません。保護を適用するには共有ランタイムを再ビルドしてスライドソースを再公開し、ランタイムが固定された新規リビジョンを作成する必要があります。

全スナップショットは自動TTLなしで無期限保持され、自動GCや削除エンドポイントは提供されません。保持状況の監査には `@slidock/server` の `auditRuntimeRetention({artifacts})` を使用します。孤立版を含む全保存済みリリースを対象に、ランタイムごとの参照状態（`referenced` または `unreferenced`）、参照一覧、旧形式リリース、欠損ランタイムを返します。メタデータ異常や一覧取得失敗時は監査を中断します。`unreferenced` は参照関係の観測結果に過ぎず、稼働環境や進行中の公開処理が必要とする可能性もあるため安全な削除許可ではありません。手動削除は公開を停止し、稼働環境を考慮して過去参照が一切存在しないオフライン保守時のみ実施可能です。検証結果の集約状況は [../results/runtime-pinning.json](../results/runtime-pinning.json) を参照してください。
