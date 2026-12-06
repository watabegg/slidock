English | [日本語](README.ja.md)

# @slidock/protocol

A package that provides shared data contracts (Catalog, Discovery / native-player v1/v2/v3, site URL normalization, publication job types, and iframe bridge contracts) and runtime validators between Slidock and Slive.

Because `@slidock/protocol` (and `@slidock/protocol/contracts`) has no Node.js or Slidev runtime dependencies, it can also be used in browser and edge environments. When used with Node.js, it requires Node.js `>= 24.22.1`.

## Installation

```bash
npm install @slidock/protocol
```

## Example

```ts
import {
  parseRemoteSiteUrl,
  validateCatalog,
  validatePlayerDocument,
} from '@slidock/protocol';

const site = parseRemoteSiteUrl('https://example.com/slides/');
const catalog = validateCatalog(
  await fetch(`${site.siteUrl}catalog.json`).then((res) => res.json()),
);
const player = validatePlayerDocument(
  await fetch(`${site.siteUrl}native-player.json`).then((res) => res.json()),
  { expectedBasePath: site.basePath },
);
```

## Entry Points

| Import Path | Purpose |
| --- | --- |
| `@slidock/protocol` (`/contracts` alias) | Types and validators for Catalog, Discovery v1/v2/v3, site URLs, publication jobs, and the iframe bridge (no runtime dependencies) |
| `@slidock/protocol/bridge` | Browser iframe bridge script (`dist/deck-bridge.js`, IIFE format) |
| `@slidock/protocol/build` | In-repository build script (Node.js only) |

## Related Packages and Documentation

- [`@slidock/slidock`](https://www.npmjs.com/package/@slidock/slidock) — Core Slidock framework
- [`@slidock/slidev-adapter`](https://www.npmjs.com/package/@slidock/slidev-adapter) — Slidev analysis and runtime adapter
- [Slidock Repository](https://github.com/watabegg/slidock)
- [Development Guide (Japanese)](https://github.com/watabegg/slidock/blob/main/docs/DEVELOPMENT.md)

## License

[MIT License](https://github.com/watabegg/slidock/blob/main/packages/protocol/LICENSE)
