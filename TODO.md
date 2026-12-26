# 今後の課題

現在の構成と判断理由は [設計判断](docs/DECISIONS.md)、開発手順は [開発ガイド](docs/DEVELOPMENT.md) を参照。

- [ ] Slive 0.2.1 の Linux 用 deb / AppImage を実機で検証し、下書きの GitHub リリースを公開する。Linux 用と Windows 用（NSIS）のインストーラーは GitHub Actions で作成済み。
- [ ] Windows で署名なしの NSIS インストーラーに対する SmartScreen の挙動、表示倍率 125% などでの表示、ノート編集、ダークテーマ、「この PC の資料」モードを確認する。Windows 11 の仮想マシン（1 画面）ではインストール、初回接続、資料を開く操作、スライドショー、フルスクリーン、アンインストールまで確認済み。
- [ ] Windows（WebView2）と未検証の macOS（WKWebView）で、入力、リプレイ、subframe IPC、ネイティブロックバインディングの読み込み、Node と Rust 間のロック、強制終了からの復旧を確認する。
- [ ] Windows の物理 2 画面でウィンドウ移動とフルスクリーン動作を確認する。Slive の拡大描画変更後の遅延リプレイ、ちらつき、スライド切り替え時の一瞬のぼけも実環境で目視確認する。
- [ ] Wayland 実環境での OS キーボード・マウス入力の検証（QA トークンによる合成入力では代替できない）
- [ ] 実 GitHub Pages デプロイの検証
- [ ] 実 Cloudflare / Access ホストでの受入検証および本番 PostgreSQL での移行リハーサル（マイグレーション `005` / `006`、DO v2 / schema 5、ドレインとスクリプトの件数・ダイジェスト照合、確定証明のない古いピン留め URL が `404` を返す挙動、ロールバック境界の確認。ローカルテストは実施済み）
- [ ] Tauri コマンドごとのガード呼び出しと拒否時に副作用がないことの検証（`registered_command_roles` のロールテーブルテストでは実動作を証明できていない）
- [ ] 既存の `verify-native-rendering.mjs` における `Math.abs(geometry.zoom - scale) < 0.001` 事象の再現条件整理（現行 v3 と `main` 抽出版では exit 0 を確認したが、恒久解決とはせず条件整理を残す）
- [ ] オブジェクトストレージへの直接配置を公開ジョブへ接続するイベントアダプターを検討
- [ ] Slidock の標準 Web コンポーネントと Slive の UI・UX を改善
- [ ] AWS（ECS、S3、PostgreSQL）および GCP（Cloud Run、GCS、PostgreSQL）の実環境における受け入れ検証
- [ ] Windows 実機で入力と出力を別ドライブにして `slidock build` とブラウザ表示を確認する。Windows での検証は CI の `framework-static-windows` と仮想マシンでの `slidock create` / `build` / `preview` まで。
- [ ] macOS でフレームワークの受け入れ検証を行う。
- [ ] サーバー成果物の正式な配布に対応する。

実装済み機能の検証範囲は [検証記録](docs/results/README.md)、完了済みの公開ジョブ計画は [Git 履歴](https://github.com/watabegg/slidock/blob/92779fd/docs/archive/README.md) を参照。
