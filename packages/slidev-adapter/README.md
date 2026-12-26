English | [日本語](README.ja.md)

# @slidock/slidev-adapter

An internal adapter package that isolates the Slidev dependency boundary within Slidock. It provides Slidev deck analysis, manifest generation for the native player, runtime integration for static builds and the dev server, and click syntax checking. It is normally used through [`@slidock/slidock`](https://www.npmjs.com/package/@slidock/slidock).

Requires Node.js `>= 24.22.1`. Supported Slidev versions are `52.15.2` and `53.0.0` for matching `@slidev/cli` and `@slidev/client` version pairs.

## Installation

```bash
npm install @slidock/slidev-adapter
```

## Example

```ts
import { inspectNativeClicks } from '@slidock/slidev-adapter/clicks';

const clickTotals = inspectNativeClicks(
  [{ content: '# Title' }, { content: '<div v-click>Item</div>' }],
  'welcome',
);
// => [0, 1]
```

## Entry Points

All entry points other than `@slidock/slidev-adapter/clicks` are Node.js only. Do not use them from browser or Worker runtimes.

| Import Path | Runtime | Purpose |
| --- | --- | --- |
| `@slidock/slidev-adapter/clicks` | Environment-agnostic | Click syntax checking for slide content (`inspectNativeClicks`) |
| `@slidock/slidev-adapter/inspect-deck` | Node.js only | Deck analysis, note positions, and click count extraction using the Slidev parser |
| `@slidock/slidev-adapter/native-manifest` | Node.js only | Manifest generation for `native-player.json` |
| `@slidock/slidev-adapter/runtime` | Node.js only | Resolution and version validation for Slidev CLI and parser |
| `@slidock/slidev-adapter/static-runtime` | Node.js only | Transforms, patches, and custom route (`setup/routes.*`) inspection for static builds |
| `@slidock/slidev-adapter/dev-runtime` | Node.js only | Starting the Slidev runtime and reading decks for the dev server |

## Related Packages and Documentation

- [`@slidock/slidock`](https://www.npmjs.com/package/@slidock/slidock) — Core Slidock framework
- [`@slidock/protocol`](https://www.npmjs.com/package/@slidock/protocol) — Shared data contracts, validators, and iframe bridge
- [Slidock Repository](https://github.com/watabegg/slidock)
- [Development Guide (Japanese)](https://github.com/watabegg/slidock/blob/main/docs/DEVELOPMENT.md)

## License

[MIT License](https://github.com/watabegg/slidock/blob/main/packages/slidev-adapter/LICENSE)
