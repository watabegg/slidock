# Slive インストーラー対応 検証結果

関連ワークフロー・主要コード:

- [slive-installers.yml](../../.github/workflows/slive-installers.yml)
- [tauri.conf.json](../../apps/slive/src-tauri/tauri.conf.json)
- [main.rs](../../apps/slive/src-tauri/src/main.rs)
- [paths.rs](../../apps/slive/src-tauri/src/paths.rs)
- [startup.html](../../apps/slive/src/startup.html)

## 観測されたローカル検証結果（Ubuntu 26.04.1 LTS / `x86_64-unknown-linux-gnu`）

- **JS/TS 全体チェック (`pnpm check`)**: 終了コード `0`（lint, format, typecheck, boundaries 違反 0）。
- **Slive スクリプトテスト (`pnpm --filter @slidock/slive test`)**: 終了コード `0`（`node --test scripts/*.test.mjs` による 84 件パス。ブラウザ UI 操作テストではない）。
- **Rust テスト (`CARGO_BUILD_JOBS=2 cargo test --locked --manifest-path apps/slive/Cargo.toml -p slive-core -p slive`)**: 終了コード `0`（60 件パス、1 件 ignored）。
- **Tauri バンドルビルド (`tauri build --ci --features desktop --bundles deb,appimage -- --locked`)**: 終了コード `0`（`Slive_0.1.0_amd64.deb` および `Slive_0.1.0_amd64.AppImage` を生成）。
- **隔離環境スモークテスト (`xvfb-run` + `dbus-run-session` + ソフトウェア描画)**:
  - 設定未配置での起動（展開済み `.deb` バイナリ）: スモークハーネス終了コード `0`（テスト用アプリ自体は `SIGTERM`（`-15`）で終了、通常クローズ時の終了コード `1` は未測定）。案内画面（`startup.html`）の表示を目視確認。
  - OS 標準パスへ設定配置後の起動（展開済み `.deb` バイナリおよび AppImage）: 両スモークハーネス終了コード `0`（テスト用アプリプロセス群は `SIGTERM`（`-15`）で終了）。ホーム画面と 4 件のフィクスチャデッキ表示を目視確認。

## 制限事項・未検証範囲

- **CI および Windows**: GitHub Actions 上での実行、Windows 向けのコンパイル・NSIS インストーラー・WebView2・ACL・ロック相互運用はすべて未検証です。
- **Linux ランタイム**: ローカル環境（Ubuntu 26.04.1 LTS）と CI 環境（`ubuntu-24.04`）では glibc/WebKit バージョンが異なります。AppImage 実行時には GStreamer `appsink` 警告が 2 件発生しており、動画・音声再生、デッキを開いてのプレゼン再生、ノート保存の E2E 動作は未検証です。


## レビュー F1/F2 修正後の検証（2026-12-03）

- **単体テスト・全体チェック**:
  - Rust テスト（`cargo test --locked -p slive-core -p slive`）: 68 pass, 1 ignored（終了コード `0`、`setup.rs` に 4 テスト追加）。
  - Node テスト（`pnpm --filter @slidock/slive test`）: 84 pass（終了コード `0`）。
  - 全体チェック（`pnpm check`）: `lint`, `format:check`, `typecheck`, `test`, `check:boundaries` すべて通過（終了コード `0`、境界違反 0 / 例外 0）。
  - Rust フォーマット（`cargo fmt --manifest-path apps/slive/Cargo.toml --all --check`）: 終了コード `0`。
- **sidecar ハーネス検証**:
  - 複製ハーネス（`fix-evidence/sidecar-harness`）にて、旧不具合を期待する元アサーションでは終了コード `101` で失敗し、末尾 2 アサーションを修正後仕様に合わせて反転した実行では終了コード `0`（入力・保存・再起動選択とも `http://127.0.0.1:43531`）を確認。
- **Linux パッケージビルド・構造検査**:
  - Tauri ビルド（`tauri build --ci --features desktop --bundles deb,appimage -- --locked`）: 終了コード `0`。
  - `inspect-packages.py` による展開検査（`dpkg-deb -x` / `--appimage-extract`）: 終了コード `0`。deb / AppImage ともに `usr/share/applications/io.github.watabegg.slive.desktop` が単独で配置され、`Name=Slive`、`Exec=slive`、`Icon=slive`、`StartupWMClass=slive`、`Type=Application`、実行バイナリおよびアイコンの存在を確認。
- **未検証事項**:
  - GUI 再起動の実測、Wayland 上での実ウィンドウグループ化目視、旧 deb からのアップグレード移行、AppImage での動画/音声再生、Windows / NSIS / GitHub Actions 実行は未実施。
