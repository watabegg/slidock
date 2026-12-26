English | [日本語](README.ja.md)

# Slidock

[![npm version](https://img.shields.io/npm/v/%40slidock%2Fslidock)](https://www.npmjs.com/package/@slidock/slidock)
[![Checks](https://github.com/watabegg/slidock/actions/workflows/checks.yml/badge.svg)](https://github.com/watabegg/slidock/actions/workflows/checks.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Slidock is a framework that generates a shared bundle from multiple [Slidev](https://sli.dev/) decks, builds them as a static site, and provides a home page listing the decks along with a Web frontend API.

In addition to the framework itself, this repository includes **Slive** (Rust / Tauri), a desktop app for presenting from built and published Slidock sites or local decks using a presenter view and a slideshow view. Slidock can generate and serve static sites on its own, and neither Slive nor a long-running server is required.

## Key Features

- **Shared bundle.** Shares static modules across decks that match in Slidev version (`52.15.2` / `53.0.0`), theme, `setup`, and compile settings. Decks where any of those differ are built separately.
- **Static serving and subpath hosting.** The default `static` mode emits an HTML file for each page (`ID/index.html`, `ID/N/index.html`). The output can be deployed directly to GitHub Pages or a subpath (such as `/slides/`) without SPA fallbacks or rewrites.
- **Customizable Web frontend.** Automatically provides a home page when you add `pages/index.vue`, along with Vue APIs such as `SlidockHome`, `SlideCard`, `CategoryNav`, and `useCatalog`, and a framework-agnostic catalog client (`@slidock/slidock/client`).
- **Slive desktop app.** Includes a two-view layout with a presenter view and a slideshow view, a deck list with search and categories, and presenter notes (notes for remote decks are saved locally on the device).
- **Publishing and serving server (optional).** Alongside static serving, includes a shared server configuration for Node.js (S3 / GCS / PostgreSQL) and Cloudflare Workers.

## Quick Start

### Slidock (npm package)

Requires Node.js `>= 24.22.1` (Rust and Slive are not required).

Create a new directory and try it out.

```bash
npm exec --package=@slidock/slidock -- slidock create my-slides
cd my-slides
npm install
npm run dev
```

Add it to an existing empty directory.

```bash
npm install -D @slidock/slidock
npx slidock create .
npx slidock dev
```

Build the static site and preview it locally.

```bash
npm run build
npm run preview
```

`dev` and `preview` start at `http://127.0.0.1:4174` by default, and `build` outputs static files to `dist/`. For deployment to a subpath (such as `/slides/`) or GitHub Pages, specify `basePath` in `slidock.config.ts`. See the [Framework Usage Guide (Japanese)](docs/guides/framework.md) and [Automatic Vue Home and Subpath Serving (Japanese)](docs/guides/pages-subpath.md) for configuration options and customization details.

### Slive (Desktop App)

Installers are available from [GitHub Releases](https://github.com/watabegg/slidock/releases) (`slive-v0.2.0`).

- **Linux** — `.deb` / `AppImage`
- **Windows** — NSIS installer (`.exe`)
- **macOS** — No macOS build is available

Entering the URL of a Slidock site (such as `https://example.com/slides/`) on first launch connects to the remote site without Node.js or the CLI. See [apps/slive/README.md](apps/slive/README.md) for usage and instructions on building from source.

## Documentation

- [Framework Usage Guide (Japanese)](docs/guides/framework.md) — Project creation, CLI commands, and `slidock.config.ts`
- [Automatic Vue Home and Subpath Serving (Japanese)](docs/guides/pages-subpath.md) — `pages/index.vue`, `basePath`, and deploying to GitHub Pages
- [Web Frontend Customization (Japanese)](docs/guides/web-customization.md) — Catalog client, Vue components, and CSS variables
- [Node API Guide (Japanese)](docs/guides/slidock-service.md) — Programmatic use of `buildHub` and `devHub`
- [Slive Desktop App](apps/slive/README.md) — Installation, connection methods, and building from source
- [CLI Guide (Japanese)](docs/guides/cli.md) / [Publication Jobs Guide (Japanese)](docs/guides/publication-jobs.md) — In-repository CLI and asynchronous publication jobs
- [Platform Deployment Guide (Japanese)](docs/guides/platforms.md) / [Workers Guide (Japanese)](docs/guides/workers.md) — Server configurations for Node.js, S3, GCS, PostgreSQL, and Cloudflare Workers
- [0.2.0 Release Notes (Japanese)](docs/releases/0.2.0.md) — Changes, upgrade steps, compatibility, and known limitations
- [Development Guide (Japanese)](docs/DEVELOPMENT.md) / [Architecture Decision Records (Japanese)](docs/DECISIONS.md) / [TODO (Japanese)](TODO.md) / [Verification Records (Japanese)](docs/results/README.md)

## Repository Structure

- `packages/slidock` — Core framework (CLI, build, dev server, client, and Vue frontend), npm package [`@slidock/slidock`](packages/slidock/README.md)
- `packages/protocol` — Shared data contracts, validators, and iframe bridge (npm package [`@slidock/protocol`](packages/protocol/README.md))
- `packages/slidev-adapter` — Analysis and runtime adapter for Slidev `52.15.2` / `53.0.0` (npm package [`@slidock/slidev-adapter`](packages/slidev-adapter/README.md))
- `apps/slive` — Desktop app providing a presenter view and a slideshow view (Rust / Tauri)
- `examples/` — Official theme demo (`examples/official-themes`) and frontend customization example (`examples/custom-frontend`)
- `packages/cli` and `packages/slive-tools` — In-repository CLI and Slive preparation tools (private packages)
- `apps/slidock-server`, `apps/slidock-worker`, `packages/server`, `packages/adapter-*`, `packages/storage-*`, and `packages/state-postgres` — Publishing and serving servers along with runtime and persistence adapters

## Development

Prerequisites are Node.js `>= 24.22.1` and pnpm `12.3.4`. Rust, the Linux SDK, and a display environment are required only when building Slive from source.

```bash
pnpm install --frozen-lockfile
pnpm browser:install
pnpm build:packages
pnpm check
```

`pnpm check` runs `lint`, `format:check`, `typecheck`, `test`, and `check:boundaries` in order.

Start the in-repository official theme demo (`http://localhost:4174`).

```bash
pnpm dev:slidock
```

To check the static build output, run `pnpm build:slidock` followed by `pnpm preview:slidock`. See [docs/DEVELOPMENT.md (Japanese)](docs/DEVELOPMENT.md) for regression verification and development procedures for the server and Slive.

## License

Slidock and Slive are released under the [MIT License](LICENSE). Dependencies and sample decks ([examples/official-themes/README.md](examples/official-themes/README.md)) are subject to their respective license terms.
