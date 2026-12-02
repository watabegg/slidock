# 今後の課題

現在の構成と判断理由は [設計判断](docs/DECISIONS.md)、開発手順は [開発ガイド](docs/DEVELOPMENT.md) を参照。

- [ ] Slive 配布用ビルド・インストーラー（`.github/workflows/slive-installers.yml` 整備および Linux ローカルバンドル・ホーム起動確認済み；CI 実行と Windows 実機受け入れ検証が残件）
- [ ] Windows（WebView2）および macOS（WKWebView）の GUI 検証（入力、リプレイ、subframe IPC、ネイティブロックバインディングの読み込み、Node と Rust 間のロックおよび強制終了からの復旧を含む）
- [ ] 物理 2 画面環境でのウィンドウ移動・フルスクリーン動作、および Slive の拡大描画変更後における遅延リプレイの表示やちらつき・スライド切り替え時の一瞬のぼけ解消の実環境での目視確認
- [ ] Wayland 実環境での OS キーボード・マウス入力の検証（QA トークンによる合成入力では代替できない）
- [ ] 実 Cloudflare / Access ホストでの受入検証および本番 PostgreSQL での移行リハーサル（マイグレーション `005` / `006`、DO v2 / schema 5、ドレインとスクリプトの件数・ダイジェスト照合、確定証明のない古いピン留め URL が `404` を返す挙動、ロールバック境界の確認。ローカルテストは実施済み）
- [ ] Tauri コマンドごとのガード呼び出しと拒否時に副作用がないことの検証（`registered_command_roles` のロールテーブルテストでは実動作を証明できていない）
- [ ] 既存の `verify-native-rendering.mjs` における `Math.abs(geometry.zoom - scale) < 0.001` 失敗への対応（同一のビルド済みフィクスチャ上で `main` コミットから抽出したスクリプトとブリッジを用いても失敗する既存の検証スクリプト側の不具合であり、検証スクリプトを修正して再実行するまで全回帰を PASS としない）
- [ ] オブジェクトストレージへの直接配置を公開ジョブへ接続するイベントアダプターを検討
- [ ] Slidock の標準 Web コンポーネントと Slive の UI・UX を改善
- [ ] AWS（ECS、S3、PostgreSQL）および GCP（Cloud Run、GCS、PostgreSQL）の実環境における受け入れ検証
- [ ] npm スコープの権限を確認し、準備済みのフレームワーク alpha パッケージを公開
- [ ] フレームワークの macOS / Windows 受け入れ検証
- [ ] Slive のサブパス配信対応（Web は対応済み、ネイティブは `/` のみ）
- [ ] npm パッケージおよびサーバー成果物の正式な配布への対応

実装済み機能の検証範囲は [検証記録](docs/results/README.md)、完了済み計画は [アーカイブ](docs/archive/README.md) を参照。
