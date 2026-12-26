English | [日本語](README.ja.md)

# Slive

A desktop app built with Rust and Tauri for presenting Slidev decks across two views, a presenter view and a slideshow view. The Rust core holds the source of truth for state and synchronizes both views.

## Key Features

- **Two-view presentation.** On launch, only the presenter home screen is shown. Opening a deck and applying the display settings opens the slideshow view. To prevent accidental navigation, clicking slide content does not advance slides.
- **Connecting to remote sites.** You can connect using a site URL such as `https://example.com/slides/` from the URL input form on first launch. You can also open Settings from the bottom left of Home or the gear icon at the top right while viewing a deck, then go to Connection and Slidock URL. Node.js, the CLI, and the repository are not required. If a connection fails, the existing configuration is preserved.
- **Deck list and appearance.** Supports a categorized home screen with thumbnails and frontmatter details to help you choose decks, along with search and appearance switching (light, dark, or system).
- **Presenter notes.**
  - Local decks update comments in the source Markdown with hash verification.
  - Remote decks save notes locally on the device (Linux `~/.local/share/local.slidev.lab/remote-notes`, Windows `%APPDATA%\local.slidev.lab\remote-notes`) scoped by origin, `basePath`, deck ID, and page, without sending them over the network.
- **Supported protocols.** Supports native-player Discovery v1, v2, and static v3 (with subpath hosting support). Slive 0.2.0 is required to connect to a `static` site, which is the default in Slidock 0.2.0.

## Installation

Installers are available from [GitHub Releases](https://github.com/watabegg/slidock/releases) (`slive-v0.2.1`).

- **Linux** — `.deb` / `AppImage` (built for Ubuntu 24.04)
- **Windows** — NSIS installer (`.exe`). The WebView2 runtime is installed automatically. Because code signing is not configured, a SmartScreen warning may appear.
- **macOS** — No macOS build is available

The configuration file is written to the standard OS location.

- Linux `~/.config/io.github.watabegg.slive/local-config.json` (supports `$XDG_CONFIG_HOME`)
- Windows `%APPDATA%\io.github.watabegg.slive\local-config.json`

On Windows, Slive has been verified on a Windows 11 virtual machine with a single display. Physical dual-monitor setups have not been verified yet, and click steps only support simple `v-click` syntax. See the [0.2.0 Release Notes (Japanese)](../../docs/releases/0.2.0.md) and [TODO.md (Japanese)](../../TODO.md) for compatibility and limitation details.

## Building and Running from Source

### Prerequisites

- Node.js `>= 24.22.1` and pnpm `12.3.4`
- Rust toolchain
- On Linux, development libraries such as GTK and WebKitGTK, plus a display environment

A helper script is provided to unpack the SDK on Linux (it does not install OS packages themselves).

```bash
python3 apps/slive/scripts/prepare-sdk.py
```

### Launching

Run from the repository root directory.

```bash
pnpm build:slidock:fixtures
pnpm slive:prepare
pnpm slive
```

If you need to avoid startup issues caused by AT-SPI on Linux, launch with `NO_AT_BRIDGE=1`.

After building the desktop version, running `node apps/slive/scripts/install-desktop.mjs` from the repository root registers a launcher for the development binary in the current user's application list (pass a path as the first argument to use a different configuration file).

You can inspect the in-repository Node CLI tool with `pnpm slive:cli --help`.

## Testing and Verification

```bash
# TypeScript の型チェック・テスト
pnpm --filter @slidock/slive typecheck
pnpm --filter @slidock/slive test

# Rust コア・ホストのテスト
CARGO_BUILD_JOBS=2 cargo test --locked --manifest-path apps/slive/Cargo.toml -p slive-core -p slive
```

Run native verification when an SDK and display environment are available.

```bash
pnpm verify:workers-slive && pnpm verify:slive
```

## Related Documentation

- [Slidock Repository Root](../../README.md)
- [0.2.0 Release Notes (Japanese)](../../docs/releases/0.2.0.md)
- [Slive Tools Guide (Japanese)](../../docs/guides/slive-tools.md)
- [CLI Guide (Japanese)](../../docs/guides/cli.md)
- [Architecture Decision Records (Japanese)](../../docs/DECISIONS.md)

## License

[MIT License](../../LICENSE)
