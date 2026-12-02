# Slive 初回接続の検証（2026-12-03）

npm registry の公開パッケージ `@slidock/slidock@0.1.0` を独立した consumer ディレクトリへインストールし、静的ビルドと配信挙動を実測した。

- **構築とビルド**:
  - `npm install --prefix artifacts/installers/consumer --no-audit --no-fund --save-exact @slidock/slidock@0.1.0`（exit `0`、[consumer-install.log](/home/watabegg/slidock-release/artifacts/installers/consumer-install.log)）。`node_modules/@slidock/slidock` の realpath は `/home/watabegg/slidock-release/artifacts/installers/consumer/node_modules/@slidock/slidock` であり workspace symlink はない。公開依存の protocol / slidev-adapter も `0.1.0`。
  - 利用側 `config` / `pages/index.vue` / `slides/welcome/slides.md` を作成し、`defineConfig({ basePath: '/slides/', thumbnails: 'none' })` および公式 `pages-subpath` ガイドの Vue ホーム（`useCatalog` + `SlidockHome`）を使用。
  - consumer をカレントディレクトリとして `./node_modules/.bin/slidock build` を実行し、subpath ビルド出力を `artifacts/installers/consumer-subpath-dist` に保存（exit `0`、[consumer-build-subpath.log](/home/watabegg/slidock-release/artifacts/installers/consumer-build-subpath.log)）。その後 `basePath: '/'` に変更して同コマンドで root ビルドを `consumer/dist` へ出力（exit `0`、[consumer-build-root.log](/home/watabegg/slidock-release/artifacts/installers/consumer-build-root.log)）。なお、最初の足場作成時に cwd 誤指定による書込失敗があったため、有効な fixture 作成後の最終ビルドのみを証跡としている。
- **静的配信の実測 (`python3 artifacts/installers/static-evidence.py`, exit `0`, [static-evidence.json](/home/watabegg/slidock-release/artifacts/installers/static-evidence.json))**:
  - 素の read-only `SimpleHTTPRequestHandler` で root と `/slides/` をマウントして応答を確認した。
  - **subpath (`/slides/`)**: `/slides/native-player.json` は `200`（`schema: 1`, `protocol: 1`, `decks: []`, `unsupportedDecks: [{ id: 'welcome', reason: 'Native playback requires a root deployment path.' }]`）。`/slides/catalog.json` は `200`（entry `/slides/welcome/1`）。`/slides/welcome/index.html` は `200`（`nativeProtocol` 条件付き bridge あり）。`/slides/welcome/1` は `404`。Slive の UI 入力でも subpath 拒否画面が表示され、URL を切り落として誤接続することはない。
  - **root (`/`)**: `/native-player.json` は `200`（`welcome` 1件、entry `/welcome/1`、`clickTotals: [0, 0]`）。`/catalog.json` は `200`。`/welcome/index.html` は `200` + bridge あり。ただし、root でも素のファイル配信では `/welcome/1` が `404` となる。
- **結論**:
  - 配信時に Node / Slidock API サーバーは不要であり、静的ビルド成果物に metadata / catalog / bridge は含まれる。
  - **root 配信 + deck deep-link rewrite がある static host** であれば remote 表示が可能であることを実測した。
  - 一方、GitHub Pages への実デプロイは未実施であり、**rewrite なしの任意 static host（例: GitHub Pages へそのまま配置）で動作するとは言えない**（`pages-subpath` ガイドが述べる HTML fallback が必須）。
  - subpath 配信は現公開版 `0.1.0` および現 Slive / CLI が明示的に非対応である。
- **最小修正案（未実装・ユーザー判断事項）**:
  - (a) 非 root マウントを origin とは別の厳格な site `basePath` として扱い、本来の scheme + authority の origin security と切り離す。CLI / Rust config / fetch、catalog URL、deck entry / ページ URL 解決、ブリッジの親 origin 照合、認証 proxy の扱いを揃え、framework native metadata が subpath でも `decks` を出す明示契約を追加し、shared schema との互換を検証して新パッケージを公開する（単に origin 検証を緩めたり `unsupported` フラグを消すだけでは足りない）。
  - (b) rewrite 不可のホストへは、ビルド時に各ページの entry（例: `welcome/1/index.html`）を生成するか、hash-route 等の契約調整が必要（共通 bundle は再利用可能だが別途仕様決定が必要）。今回は大きな変更を加えず、既存 TODO の subpath 課題として残した。

## 検証結果

単体テスト、型・境界チェック、Linux 向け `.deb` / `AppImage` ビルド、および Xvfb + XTest による実入力 E2E スモークテストをすべて実施し、合格を確認した。

- **ビルド・テスト・静的チェック**:
  - `pnpm build:slive-ui` → exit `0`（[build-ui2-final.log](/home/watabegg/slidock-release/artifacts/installers/build-ui2-final.log)）
  - `CARGO_BUILD_JOBS=2 cargo test --locked --manifest-path apps/slive/Cargo.toml -p slive-core -p slive` → exit `0`（[cargo-test2-final.log](/home/watabegg/slidock-release/artifacts/installers/cargo-test2-final.log)、`host` 48 / `config-lock` 1 / `core` 14 / `wire` 1 = 64 passed、既存 `config-lock` 1 ignored）
  - `source apps/slive/scripts/desktop-env.sh && CARGO_BUILD_JOBS=2 cargo test --locked --manifest-path apps/slive/Cargo.toml -p slive-core -p slive` → exit `0`（[cargo-test2-complete.log](/home/watabegg/slidock-release/artifacts/installers/cargo-test2-complete.log)、同 64 passed + 1 ignored。共通キャッシュを使用）
  - `pnpm --filter @slidock/slive test` → exit `0`（[slive-test2-final.log](/home/watabegg/slidock-release/artifacts/installers/slive-test2-final.log)、84 passed）
  - `pnpm check` → exit `0`（[check2-final.log](/home/watabegg/slidock-release/artifacts/installers/check2-final.log)、lint / format:check / typecheck / test / check:boundaries 全成功、boundaries 0 violations / 0 exceptions）
  - `cargo fmt --manifest-path apps/slive/Cargo.toml --all --check` → exit `0`（[fmt2.log](/home/watabegg/slidock-release/artifacts/installers/fmt2.log)）
  - `git diff --check` → exit `0`（[diff-check2.log](/home/watabegg/slidock-release/artifacts/installers/diff-check2.log)）
  - ※ 中間失敗として、[cargo-desktop-check2.log](/home/watabegg/slidock-release/artifacts/installers/cargo-desktop-check2.log)（exit `101`: 一時的な `write_new_config` 未定義）と [check2.log](/home/watabegg/slidock-release/artifacts/installers/check2.log)（exit `1`: 一時的な `startup.ts` 欠損）があったがいずれも修正済み。
- **Linux バンドルビルド**:
  - `APPIMAGE_EXTRACT_AND_RUN=1 CARGO_BUILD_JOBS=2 npm exec --yes --package=@tauri-apps/cli@2.13.0 -- tauri build --ci --features desktop --bundles deb,appimage -- --locked`（`source desktop-env.sh`, cwd `apps/slive`）→ exit `0`（[bundle2-final.log](/home/watabegg/slidock-release/artifacts/installers/bundle2-final.log)）。
  - 生成物: `apps/slive/target/release/bundle/deb/Slive_0.1.0_amd64.deb`（5,842,980 bytes）、`apps/slive/target/release/bundle/appimage/Slive_0.1.0_amd64.AppImage`（91,109,880 bytes）。
  - 最終 `.deb` を `deb-extracted-final` に展開（exit `0`）し、スモークに使用した `deb-extracted2/usr/bin/slive` と SHA-256 が完全一致（`7b8c0b1a1292f885efd002e8b331bd75795e98f5dd533c03d3bb3911eae809a0`）することを確認。
  - ※ 最初の [bundle2.log](/home/watabegg/slidock-release/artifacts/installers/bundle2.log) は `APPIMAGE_EXTRACT_AND_RUN` 省略により `.deb` 生成後 AppImage 段階で待機し停止（exit `143`）。
- **`.deb` 初回接続 E2E スモーク (`deb2`)**:
  - `xvfb-run -a -s '-screen 0 1280x900x24' dbus-run-session -- python3 artifacts/installers/first-run-smoke.py deb2` → exit `0`。空の `HOME`/XDG/cwd、`--config` なし、QA 環境変数除去、ソフトウェア描画、read-only Python static server（`/welcome/1`, `/welcome/2` のみ HTML rewrite）で実施。
  - 初回画面 → HTTP 拒否 → subpath 拒否 → 到達不能 → 404 → schema 99 拒否 → 有効な root URL 入力 → config 保存 → 自動再起動 → catalog 取得 → 一覧表示 → デッキを開き `native loaded: true` 到達、テキスト「接続テストSlive でスライドショーを開く」の描画を確認（[deb2-first-run-runtime.log](/home/watabegg/slidock-release/artifacts/installers/deb2-first-run-runtime.log), [deb2-first-run-evidence.json](/home/watabegg/slidock-release/artifacts/installers/deb2-first-run-evidence.json)）。bridge から `screen-wake-lock` の Feature-Policy diagnostic が出ているが `loaded: true` で描画は成功。
  - 採用スクリーンショット（`/home/watabegg/slidock-release/artifacts/installers/` 配下、目視確認済み）: [deb2-setup.png](/home/watabegg/slidock-release/artifacts/installers/deb2-setup.png), [deb2-http-rejected.png](/home/watabegg/slidock-release/artifacts/installers/deb2-http-rejected.png), [deb2-subpath-rejected.png](/home/watabegg/slidock-release/artifacts/installers/deb2-subpath-rejected.png), [deb2-unreachable.png](/home/watabegg/slidock-release/artifacts/installers/deb2-unreachable.png), [deb2-not-slidock.png](/home/watabegg/slidock-release/artifacts/installers/deb2-not-slidock.png), [deb2-incompatible.png](/home/watabegg/slidock-release/artifacts/installers/deb2-incompatible.png), [deb2-library.png](/home/watabegg/slidock-release/artifacts/installers/deb2-library.png), [deb2-deck.png](/home/watabegg/slidock-release/artifacts/installers/deb2-deck.png)。
  - ※ 最初の `deb` スモークは XTest の句読点キー変換不具合で URL から `:/ .` が欠落し exit `1` となったが、スクリプト修正後の `deb2` で成功した。
- **`AppImage` E2E スモーク (`appimage2`)**:
  - `xvfb-run -a -s '-screen 0 1280x900x24' dbus-run-session -- python3 artifacts/installers/first-run-smoke.py appimage2` → exit `0`（`APPIMAGE_EXTRACT_AND_RUN=1`）。
  - 初回 UI → root URL 入力 → 保存 → 実 AppImage の自動再起動 → 一覧 → デッキ `loaded: true`、main/next preview 描画、および設定 UI に保存済み URL が表示されることまで目視確認（[appimage2-first-run-check.log](/home/watabegg/slidock-release/artifacts/installers/appimage2-first-run-check.log), [appimage2-first-run-runtime.log](/home/watabegg/slidock-release/artifacts/installers/appimage2-first-run-runtime.log), [appimage2-first-run-evidence.json](/home/watabegg/slidock-release/artifacts/installers/appimage2-first-run-evidence.json)、[appimage2-setup.png](/home/watabegg/slidock-release/artifacts/installers/appimage2-setup.png), [appimage2-library.png](/home/watabegg/slidock-release/artifacts/installers/appimage2-library.png), [appimage2-deck.png](/home/watabegg/slidock-release/artifacts/installers/appimage2-deck.png), [appimage2-settings.png](/home/watabegg/slidock-release/artifacts/installers/appimage2-settings.png)）。runtime に GStreamer `appsink not found` が 2 件ある（動画音声は未検証）。
- **Linux remote iframe IPC 確認 (`security2`)**:
  - `xvfb-run -a -s '-screen 0 1280x900x24' dbus-run-session -- python3 artifacts/installers/first-run-smoke.py security2` → exit `0`。試験スクリプトを注入した HTTP 応答の 3 frame すべてで `__TAURI_INTERNALS__.invoke` / `__TAURI__.core.invoke` による `setup_connect` 呼び出しが `no-ipc-api` となり、config 不変、`native-player.json` 取得も初回 1 回のみであることを確認（[security2-first-run-evidence.json](/home/watabegg/slidock-release/artifacts/installers/security2-first-run-evidence.json), [security2-first-run-check.log](/home/watabegg/slidock-release/artifacts/installers/security2-first-run-check.log)）。

## 未実施事項

- Windows NSIS ビルド、Windows GUI / WebView2 実機動作、Windows 環境での remote subframe IPC / Tauri ACL 実機測定
- macOS ビルドおよび実機動作
- 設定画面からの URL 変更実行による 2 回目の再起動フロー
- スライドショー開始・物理 2 画面・ノート編集の E2E
- 動画・音声再生（AppImage で GStreamer `appsink not found` 出力あり）
- 本番 HTTPS / Cloudflare Access / 認証付きサイトでの接続
- GitHub Pages への実デプロイ
- `portable` / `packed-cli` / `workers-slive` / `slive` 全体の全量回帰テスト
