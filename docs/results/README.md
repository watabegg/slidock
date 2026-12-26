# 検証記録

各JSONは実施時点の検証範囲・結果・制限事項を保存したものです。日付が新しい記録も、その対象外の機能や現在の作業ツリー全体の成功を保証しません。実行手順は [開発ガイド](../DEVELOPMENT.md) を参照してください。

`baseCommit` は検証対象の基点です。未コミット差分まで特定する識別子ではありません。記載のない対象コミットは推定せず、各記録のコマンド・証跡・制限事項を確認してください。

| 日付 | 対象と記録 | 記録内のコミット情報 |
| --- | --- | --- |
| 2026-12-03 | [Slive インストーラーの最小ビルドと Windows パス処理の Linux 検証](installer-ci-fix.json) | 基点 `f6b6fb9` |
| 2026-11-25 | [サムネイルの四辺と出力寸法](thumbnail-edges.json) | 記載なし |
| 2026-11-24 | [CI framework の開発監視の起動時競合](ci-framework-dev-scan.json) | 基点 `123254b`＋未コミット差分 |
| 2026-10-20 | [自動 Vue ホーム・サブパス配信](pages-subpath.json) | 基点 `d685290`＋未コミット差分 |
| 2026-10-19 | [Slidock フレームワーク・配布と利用側検証](framework-v01.json) | 基点 `d685290`＋未コミット差分 |
| 2026-10-16 | [Sliveの拡大描画](slive-sharpness.json) | 記載なし |
| 2026-10-10 | [リビジョンごとのランタイム固定](runtime-pinning.json) | 記載なし |
| 2026-10-10 | [非同期公開ジョブ・CLI・進捗画面](publication-jobs.json) | 基点 `2d96e53` |
| 2026-10-10 | [公開ジョブ履歴の自動整理](publication-jobs-auto-retention.json) | 記載なし |
| 2026-10-10 | [当時のNode・Rust・ネイティブ全量回帰](final-regression.json) | 基点 `0104954` |
| 2026-10-10 | [公開ジョブ修正・手動整理・コンテナ検証](publication-jobs-followup.json) | 基点 `ae0448c` |
| 2026-10-10 | [共通サーバー・各プロバイダーのローカル検証](platform-portability.json) | 記載なし |

- `final-regression.json` は2026-10-10の履歴です。後続の Vue API・ホット更新・Slive の変更は含みません。
- Sliveの一瞬のぼけは利用環境での確認が残ります。
- クラウド実環境・Windows・物理2画面の未検証事項は [TODO.md](../../TODO.md) に残しています。ローカル実測とCIの成功は区別します。
- 過去の名称・パスは当時の証跡として保持します。生ログ・スクリーンショットはGit管理外の `artifacts/` にあります。
