English | [日本語](README.ja.md)

# @slidock/slidock

A framework that generates a shared bundle from multiple Slidev decks, builds them as a static site, and provides a home page listing the decks along with a Web frontend API. It shares modules across compatible decks and builds decks with different themes or settings separately.

Because the default `static` mode emits an HTML file for each page (`ID/index.html`, `ID/N/index.html`), the output can be deployed to GitHub Pages or a subpath (such as `/slides/`) without SPA fallbacks or rewrites.

Requires Node.js `>= 24.22.1`. Supported Slidev versions are `52.15.2` and `53.0.0`.

## Installation and Minimal Example

Create and start a new project.

```bash
npm exec --package=@slidock/slidock -- slidock create my-slides
cd my-slides
npm install
npm run dev
```

Add it to an existing directory.

```bash
npm install -D @slidock/slidock
npx slidock create .
npx slidock dev
```

Build the static site to `dist/` and preview it at `http://127.0.0.1:4174`.

```bash
npx slidock build
npx slidock preview
```

### Configuration File (`slidock.config.ts`)

```ts
import { defineConfig } from '@slidock/slidock';

export default defineConfig({
  basePath: '/slides/',
  home: {
    title: '資料一覧',
  },
});
```

### Customizing the Home Screen (`pages/index.vue`)

When you add `pages/index.vue`, Slidock loads it as a custom home page without requiring `main.ts` or `createApp`.

```vue
<script setup lang="ts">
import { SlidockHome, useCatalog } from '@slidock/slidock/frontend';

const { catalog, pending, error, reload } = useCatalog();
</script>

<template>
  <SlidockHome :catalog="catalog" :pending="pending" :error="error" @retry="reload" />
</template>
```

## Entry Points

| Import Path | Purpose |
| --- | --- |
| `@slidock/slidock` (`/node` alias) | `defineConfig`, `loadProject`, `buildHub`, `devHub`, `normalizeHubConfig`, `HubBuildError`, `generateThumbnails` |
| `@slidock/slidock/cli` | Project CLI runner `runProjectCli` (also bundles the `slidock` command) |
| `@slidock/slidock/serve` | Local serving of static artifacts (`createServer` and related utilities) |
| `@slidock/slidock/client` | Catalog fetching (`getCatalog`, `createCatalogClient`, `createHttpCatalogSource`, `createPaginatedCatalogSource`, `selectCatalogDecks`, `getSiteBasePath`) and publication job client |
| `@slidock/slidock/frontend` | Vue components (`SlidockHome`, `SlideCard`, `CategoryNav`), `useCatalog`, and mount APIs (`mountHub`, `mountNavigation`, `mountJobStatus`) |
| `@slidock/slidock/frontend/style.css` | Component styles (explicit import) |
| `@slidock/slidock/frontend/site.css` | Page-wide reset styles (optional import) |
| `@slidock/slidock/frontend/job-status.css` | Styles for the publication job screen |
| `@slidock/slidock/icon.svg` | Slidock icon |

## Documentation

- [Framework Usage Guide (Japanese)](https://github.com/watabegg/slidock/blob/main/docs/guides/framework.md)
- [Automatic Vue Home and Subpath Serving (Japanese)](https://github.com/watabegg/slidock/blob/main/docs/guides/pages-subpath.md)
- [Web Frontend Customization (Japanese)](https://github.com/watabegg/slidock/blob/main/docs/guides/web-customization.md)
- [Node API Guide (Japanese)](https://github.com/watabegg/slidock/blob/main/docs/guides/slidock-service.md)
- [Publication Jobs Guide (Japanese)](https://github.com/watabegg/slidock/blob/main/docs/guides/publication-jobs.md)
- [0.2.0 Release Notes (Japanese)](https://github.com/watabegg/slidock/blob/main/docs/releases/0.2.0.md)

## Related Packages

- [`@slidock/protocol`](https://www.npmjs.com/package/@slidock/protocol) — Shared data contracts, validators, and iframe bridge
- [`@slidock/slidev-adapter`](https://www.npmjs.com/package/@slidock/slidev-adapter) — Slidev analysis and runtime adapter
- [Slidock Repository / Slive Desktop App](https://github.com/watabegg/slidock)

## License

[MIT License](https://github.com/watabegg/slidock/blob/main/packages/slidock/LICENSE)
