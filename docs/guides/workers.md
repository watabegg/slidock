# Workers 版 Slidock ガイド

## 構成とローカル開発環境

Cloudflare Workers 向け実装（`apps/slidock-worker/src`）は、Worker と Durable Objects を組み合わせる合成層として再編されました。HTTP ルーティングや公開処理といった中核ロジックは共通パッケージ `packages/server`（`createHubServer`）および `packages/adapter-cloudflare` へ移譲され、アダプターは R2（`FILES`）、Durable Objects（`VERSIONS`、`CATALOG`）、静的アセット（`STATIC`）、プロファイル環境変数のマッピングと任意のブラウザキャプチャ機能のみを担当します。Durable Objects の `DeckVersions`（内部スキーマ v5）は `apps/slidock-worker/src/versions.ts`、`CatalogIndex` は `apps/slidock-worker/src/catalog-index.ts`、マイグレーション v1/v2 設定は `apps/slidock-worker/wrangler.jsonc` に配置され、ブラウザランタイムのビルド（`apps/slidock-worker/scripts/build-runtime.mjs`）も変更ありません。

なお、カタログ取得クライアントは中立な `createPaginatedCatalogSource` を `@slidock/slidock/client` から公開しており、従来の `createWorkersCatalogSource` は同等のエイリアス（非推奨）として後方互換性を保っています。Node.js 環境での起動や S3、GCS、PostgreSQL を用いた構成手順については [プラットフォーム導入ガイド](platforms.md) を参照してください。

ローカル環境の構築と起動は以下のコマンドで行います。クラウドへの自動デプロイは行われません。

```bash
pnpm install --frozen-lockfile
pnpm build:workers
pnpm --filter @slidock/workers dev
```

起動後は既定で `http://127.0.0.1:4180` で待機し、ローカルの R2 と Durable Objects に成果物や状態を永続化します。テーマには Slidev 公式のデフォルトテーマを使用します。

## スライドの発行とリビジョン管理

スライドの発行には CLI を使用します。`pnpm build:workers` の実行後、以下の発行コマンドを実行します。

```bash
node packages/cli/dist/bin/hub.js publish --origin http://127.0.0.1:4180 --id demo/intro --source examples/workers/slides.md
```

保存先は自動推測されないため、明示的な引数指定が必要です。接続先オリジンは HTTP ループバックまたは HTTPS に限られます。リクエスト本文は 512KiB の JSON、スライド数は最大 100 枚、アセットは最大 128 件、各相対パス全体は拡張子・ディレクトリを含めて最大 240 バイトであり、任意のバイナリ送信には対応していません。オプションとして `--assets path/to/assets.json`、`--headers-file path/to/auth.json`、`--json` を指定できます。アセット JSON はファイル名からテキストへのオブジェクトであり、キーには ASCII のスラッシュ区切りパス（拡張子は `.svg`、`.txt`、`.css` 限定）、値には文字列を指定します。認証は任意であり、指定する場合は Slive のオリジン紐付けに対応したファイル権限 0600 のヘッダーファイルを使用します。

ジョブ API が有効な Workers サーバーでは、この CLI コマンドは HTTP 経由で `POST /api/jobs` に公開要求を送り、Durable Object の `DeckVersions` が公開状態とジョブを同じ SQLite transaction で更新します。Durable Object alarm が実行を起こすため、R2 直接アップロード通知や webhook は使いません。`HUB_JOBS_ENABLED` は新規受付の切替です。自動サムネイル生成には、Cloudflare Browser Rendering の `BROWSER` binding と Wrangler 変数 `PUBLIC_ORIGIN` の両方が必要です。CLI のジョブ状態、確認リンク、制約は[公開ジョブガイド](publication-jobs.md)を参照してください。

公開成果物からはソースノートが除去され、プライベートストレージが HTTP 経由で公開されることはありません。テーマ、レイアウト、コンポーネントは事前ビルド済みランタイムに含まれる必要があります。未対応の数式やコード描画に関する警告は残り、Slidev の完全な互換性は保証されません。

ソース、アセット、コンパイラ、ランタイムプロファイルの変更により、不変なリビジョンが生成されます。保存処理は書き込み、インデックスマーカー配置、Durable Objects コミットの順序で実行され、最新の開始処理が優先されます。従来の同期公開 API（`POST /api/decks/:id`）では競合時に HTTP 409（`superseded`）が返され、書き込み失敗時に既存リビジョンが置き換わることはありません。一方、非同期ジョブ受付 API（`POST /api/jobs`）は受付時に HTTP 202 を返し、その後の処理ステータスが `superseded` になる場合があります。ストレージでは R2 の `FILES`、Durable Objects の `VERSIONS` および `DeckVersions` を扱い、migration v1 の履歴を維持しつつ、内部スキーマを v5 へ移行します。

- **コンパイラの信頼境界と禁止構文**: スライド作成者は信頼された利用者であることを前提としており、悪意ある作成者の隔離ではなく Vue の式・ディレクティブ・コンポーネントの利用を許可しています。コンパイラポリシーバージョン 2 では、生の `<script>`・`<object>`・`<embed>`、大文字小文字を区別しない静的な `on*` 属性、`srcdoc`、および Markdown リンク内を含む `javascript:`・`vbscript:`・アクティブな `data:` URL を黙って除去せず、該当するスライド番号を示して拒否します。
- **配信 HTML への CSP 適用**: 固定経路およびレガシー経路から配信されるスライド HTML の `GET`・`HEAD` 応答には、Content Security Policy（CSP）として `script-src 'self' 'sha256-…'`（スライド用タグ挿入前の元の固定またはレガシーランタイム HTML から算出した固定インラインブートストラップのハッシュ）、`script-src-attr 'none'`、`object-src 'none'`、`base-uri 'self'` を設定し、インラインスタイルを許可します（ルート経路や静的経路には一律には適用されません）。詳細は[設計判断](../DECISIONS.md)の項目 30 を参照してください。

## 既存環境の移行

公開台帳およびカタログインデックスを導入するバージョンへ既存環境を移行する場合、Wrangler の構成では `v1` の `DeckVersions` を維持したまま、`v2` で `CatalogIndex` と `CATALOG` バインディングを追加します。`DeckVersions` は各インスタンスの初期化時にスキーマバージョン `5` へ初期化・アップグレードされるため、スキーマバージョン `5` へ更新されたインスタンスをスキーマバージョン `4` 以下のみに対応する旧コードへロールバックすることはできません。また、`DeckVersions` が公開コミット後に永続アウトボックスから `CatalogIndex` へ配信する仕組みであるため、移行時だけでなく通常の新規公開後も含めてカタログの反映には結果整合性による遅延が生じます。

移行作業では、非同期ジョブだけでなく同期公開（`POST /api/decks/:id`）を含めた新規公開の受付を停止し、進行中の処理がすべて完了するまで待機してください。その後、認証付きマイグレーションスクリプトを実行し、出力 JSON に含まれる `scanned`・`skipped`・`indexed`・`digest` の各フィールドを確認して、期待される現行公開の一覧と一致することを検証したうえで公開受付を再開します。なお、証明記録のない古いピン留め公開へのアクセスは `404` 応答となります。PostgreSQL マイグレーションの適用、変更前のバックアップ保護、スクリプトの具体的な実行手順、および障害発生時の復旧方針の詳細は、[platforms.md の「既存環境の移行（公開台帳・カタログ）」](platforms.md#既存環境の移行公開台帳カタログ)を参照してください。

## カタログ提供と Slive 連携

レガシーな `/api/catalog` は維持され、`/catalog.json` ではカーソル（任意）付きの protocolCatalog v1 を提供します。`@slidock/slidock/client` の `createWorkersCatalogSource()` は全ページを取得して共通の `mountHub` に渡します。最大ページ数は既定で 100 であり、上限超過、ループ検知、応答異常の発生時は失敗し、不完全な結果を暗黙に返すことはありません。サムネイル欠落時は代替表示を行います。`/native-player.json` v2 では再生リビジョン照会が追加されました。メタデータのない過去のバンドルもブラウザでは閲覧可能ですが、Slive 向けには汎用的な理由で非対応として一覧されます。

Slive は discovery v1 および v2 に対応し、保存設定スキーマは 1 を維持します。v2 はセッションを通じて URL リビジョンを固定するため、新規リビジョン B が発行されても開いているリビジョン A のセッションは更新されず、再接続時に B が選択されます。リモートノートの識別子は `origin/id/page` のまま保たれるため内容は維持され、変更時は `sourceChanged` 警告が通知されます。ネイティブブリッジのプロトコルはバージョン 1 のままです。

## 検証ゲートと未検証事項

品質検証のために以下のゲートが用意されています。これらは意図された検証対象を示すものであり、現時点でテスト通過を断定するものではありません。

```bash
pnpm verify:workers
pnpm verify:workers-slive
pnpm check
```

`verify:workers` はローカルの workerd およびブラウザ環境での動作を対象とし、`verify:workers-slive` は実デスクトップ（Tauri および WebKit、Linux ディスプレイ環境が必要）の検証を目的としています。

なお、以下の項目は現時点で未検証のままです。
- クラウド環境への実際のデプロイ
- Cloudflare Access 実ホスト環境での動作
- Windows 環境での動作
- 物理 2 画面環境（物理 Linux モニターを含む）での動作

リポジトリ内の `wrangler` 設定は名称とストレージ移行設定を保持していますが、クラウド公開の準備が整った設定ではありません（`PROFILE_DIGEST` やリソース、認証の明示的なセットアップが必要です）。自動デプロイは行われません。
