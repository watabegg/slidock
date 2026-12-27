import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, extname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Duplex } from 'node:stream';
import { startSlidevDev, readDevDeck } from '@slidock/slidev-adapter/dev-runtime';
import { resolveRuntime } from '@slidock/slidev-adapter/runtime';
import type { NormalizedHubConfig, HubDeck, HubProfile } from '../config.js';
import { categoriesForDecks, encodeDeckPath, publicFrontmatter } from './catalog.js';
import { normalizeBasePath, stripBasePath, withBasePath } from './base-path.js';
import { deckEntry } from './static-entries.js';
import {
  createFrontendEntryPlugin,
  frontendEntryId,
  frontendEntryResolvedId,
  resolveFrontendVue,
} from './frontend-entry.js';
import { injectHomeConfig, injectSiteBase } from './home-config.js';
import { injectSlideNavigationConfig } from './slide-navigation-config.js';
import { waitForRenderedSlide } from './thumbnails.js';

type DevDeckSnapshot = Awaited<ReturnType<typeof readDevDeck>>;
type SlidevServer = Awaited<ReturnType<typeof startSlidevDev>>;

interface DevBackend extends HubDeck {
  categoryPath: string[];
  order: number;
  base: string;
  options: { entry: string; theme: string; dependencyRoot: string };
  snapshot: DevDeckSnapshot;
  server: SlidevServer;
  theme: string;
  version: number;
  runtimeKey: string;
}

type ViteDevServer = {
  ws: { send(payload: unknown): void };
  config: { logger: { error(msg: string): void } };
  moduleGraph: { getModuleById(id: string): unknown; invalidateModule(mod: unknown): void };
  watcher: {
    add(paths: string | string[]): void;
    on(event: string, fn: (file: string) => void): void;
  };
  close(): Promise<void>;
  listen(): Promise<void>;
  resolvedUrls: { local: string[] };
  httpServer?: import('node:http').Server | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  middlewares: { use(fn: (...args: any[]) => any): void };
  transformIndexHtml(url: string, html: string): Promise<string>;
};

const prefix = '/__slidock_dev/';
const asFsUrl = (path: string) => `/@fs/${path.split('/').map(encodeURIComponent).join('/')}`;
const placeholder = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="#e9edf5"/><stop offset="1" stop-color="#cbd6e8"/></linearGradient></defs><rect width="640" height="360" fill="url(#g)"/><path d="M0 290 170 145l106 98 93-72 271 189H0Z" fill="#8b9bb7" opacity=".35"/></svg>',
);
const mimeTypes: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
};

function decodePath(pathname: string): string[] | null {
  try {
    return pathname
      .split('/')
      .slice(1)
      .map((segment: string) => decodeURIComponent(segment));
  } catch {
    return null;
  }
}

/** Match encoded deck routes by path segment, preferring the deepest matching ID. */
export function resolveDeckRoute(pathname: string, decks: DevBackend[]) {
  const segments = decodePath(pathname);
  if (!segments) return null;
  const ordered = [...decks].sort((left, right) => {
    const leftParts = left.id.split('/');
    const rightParts = right.id.split('/');
    return (
      rightParts.length - leftParts.length ||
      right.id.length - left.id.length ||
      (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
    );
  });
  return (
    ordered.find((deck) => {
      const id = deck.id.split('/');
      return (
        segments.length > id.length &&
        id.every((segment: string, index: number) => segments[index] === segment)
      );
    }) ?? null
  );
}

function isUnknownSlidePage(pathname: string) {
  const segments = decodePath(pathname);
  return Boolean(segments && segments.length > 1 && /^\d+$/u.test(segments.at(-1)!));
}

function configForDeck(config: NormalizedHubConfig, deck: HubDeck): HubProfile {
  return (deck.profile ? config.profiles?.[deck.profile] : undefined) ?? config;
}

function runtimeKey(config: NormalizedHubConfig, deck: HubDeck) {
  const profile = configForDeck(config, deck);
  return JSON.stringify([
    deck.id,
    deck.entry,
    profile.theme,
    profile.dependencyRoot,
    config.frontendRoot,
  ]);
}

function catalogInput(deck: DevBackend) {
  return JSON.stringify([
    deck.id,
    deck.title,
    deck.order,
    deck.categoryPath,
    deck.cover,
    deck.profile,
  ]);
}

async function readThemeLabel(profile: HubProfile) {
  const theme = JSON.parse(await readFile(join(profile.theme, 'package.json'), 'utf8'));
  return `${theme.name}@${theme.version}`;
}

async function createBackend(
  config: NormalizedHubConfig,
  deck: HubDeck & { categoryPath: string[]; order: number },
): Promise<DevBackend> {
  const profile = configForDeck(config, deck);
  const options = {
    entry: deck.entry,
    theme: profile.theme,
    dependencyRoot: profile.dependencyRoot,
  };
  const [snapshot, theme] = await Promise.all([readDevDeck(options), readThemeLabel(profile)]);
  const base = withBasePath(config.basePath, `/${deck.id}/`);
  const server = await startSlidevDev({
    ...options,
    base,
    homeLink: join(config.frontendRoot, 'SlideHomeLink.vue'),
  });
  return {
    ...deck,
    base,
    options,
    snapshot,
    server,
    theme,
    version: 0,
    runtimeKey: runtimeKey(config, deck),
  };
}

function coversPath(deck: DevBackend) {
  return deck.cover ? resolve(deck.cover) : undefined;
}

function changedDeckFiles(deck: DevBackend, files: string[]) {
  const cover = coversPath(deck);
  return files.some(
    (file: string) =>
      deck.snapshot.watchFiles.includes(file) ||
      file === deck.entry ||
      file.startsWith(`${dirname(deck.entry)}/`) ||
      (cover !== undefined && file === cover),
  );
}

function thumbnailSource(deck: DevBackend, config: NormalizedHubConfig, revision: string) {
  const id = encodeDeckPath(deck.id);
  const query = `?revision=${revision}`;
  if (deck.cover) {
    const extension = extname(deck.cover).toLowerCase();
    return withBasePath(config.basePath, `/covers/${id}${extension}${query}`);
  }
  return config.thumbnails === 'none'
    ? withBasePath(config.basePath, `/thumbnails/${id}.svg${query}`)
    : withBasePath(config.basePath, `/thumbnails/${id}.png${query}`);
}

function writeNotFound(response: ServerResponse) {
  response.statusCode = 404;
  response.setHeader('content-type', 'text/plain; charset=utf-8');
  response.end('Not found');
}

function proxyHttp(
  request: IncomingMessage,
  response: ServerResponse,
  deck: DevBackend,
  basePath: string,
  navigation: Record<string, unknown> | undefined,
) {
  const target = new URL(deck.server.origin);
  const upstream = httpRequest({
    hostname: target.hostname,
    port: target.port,
    method: request.method,
    path: request.url,
    headers: {
      ...request.headers,
      host: target.host,
      'accept-encoding': 'identity',
    },
  });
  request.pipe(upstream);
  upstream.on('response', (incoming) => {
    const headers = { ...incoming.headers, 'cache-control': 'no-store' };
    if (incoming.headers['content-type']?.includes('text/html')) {
      const chunks: Buffer[] = [];
      incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
      incoming.on('end', () => {
        let html = Buffer.concat(chunks).toString();
        if (html.includes('</head>')) {
          if (!/<meta\b(?=[^>]*\bname=["']slidock-base["'])/iu.test(html))
            html = injectSiteBase(html, basePath);
          html = injectSlideNavigationConfig(html, navigation);
        }
        delete headers['content-length'];
        delete headers['transfer-encoding'];
        delete headers['content-encoding'];
        if (!response.headersSent) response.writeHead(incoming.statusCode ?? 200, headers);
        response.end(html);
      });
    } else {
      response.writeHead(incoming.statusCode ?? 200, headers);
      incoming.pipe(response);
    }
    incoming.on('error', (error) => response.destroy(error));
  });
  upstream.on('error', () => {
    if (!response.headersSent) {
      response.statusCode = 502;
      response.setHeader('content-type', 'text/plain; charset=utf-8');
      response.end('Slidev development runtime is unavailable');
    } else response.destroy();
  });
}

function writeSocketResponse(
  socket: Duplex,
  status: number,
  statusMessage: string,
  headers: Record<string, string | string[] | undefined> = {},
) {
  const lines = [`HTTP/1.1 ${status} ${statusMessage}`];
  for (const [name, value] of Object.entries(headers)) {
    for (const item of Array.isArray(value) ? value : [value]) lines.push(`${name}: ${item}`);
  }
  lines.push('', '');
  socket.write(lines.join('\r\n'));
}

function proxyWebSocket(
  request: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  deck: DevBackend,
  sockets: Map<Duplex, Duplex | undefined>,
) {
  const target = new URL(deck.server.origin);
  const upstreamRequest = httpRequest({
    hostname: target.hostname,
    port: target.port,
    method: request.method,
    path: request.url,
    headers: { ...request.headers, host: target.host },
  });
  let upstreamSocket: Duplex | undefined;
  const cleanup = () => {
    sockets.delete(socket);
    upstreamSocket?.destroy();
  };
  sockets.set(socket, undefined);
  socket.once('close', cleanup);
  socket.once('error', cleanup);
  upstreamRequest.once('upgrade', (response, upstream, upstreamHead) => {
    upstreamSocket = upstream;
    sockets.set(socket, upstream);
    upstream.once('close', () => socket.destroy());
    writeSocketResponse(
      socket,
      response.statusCode ?? 101,
      response.statusMessage ?? 'Switching Protocols',
      response.headers,
    );
    if (head.length) socket.unshift(head);
    if (upstreamHead.length) socket.write(upstreamHead);
    socket.pipe(upstream).pipe(socket);
  });
  upstreamRequest.once('response', (response) => {
    writeSocketResponse(
      socket,
      response.statusCode ?? 502,
      response.statusMessage ?? 'Bad Gateway',
      response.headers,
    );
    socket.end();
  });
  upstreamRequest.once('error', () => {
    if (!socket.destroyed) writeSocketResponse(socket, 502, 'Bad Gateway');
    socket.destroy();
  });
  upstreamRequest.end();
}

export async function startDev(
  initialConfig: NormalizedHubConfig,
  port: number,
  resolveConfig: () => Promise<NormalizedHubConfig>,
  watchFiles: string[] = [],
) {
  let config = initialConfig;
  const basePath = normalizeBasePath(initialConfig.basePath);
  let backends: DevBackend[] = [];
  let home: ViteDevServer | undefined;
  let browserPromise: Promise<import('playwright-core').Browser> | undefined;
  let closed = false;
  let closePromise: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let refresh = Promise.resolve();
  let captures: Promise<unknown> = Promise.resolve();
  let refreshFailed = false;
  const thumbnails = new Map<string, Promise<Buffer>>();
  const pendingFiles = new Set<string>();
  const tunnelSockets = new Map<Duplex, Duplex | undefined>();

  async function close() {
    if (closePromise) return closePromise;
    closed = true;
    clearTimeout(timer);
    pendingFiles.clear();
    for (const [socket, upstream] of tunnelSockets) {
      socket.destroy();
      upstream?.destroy();
    }
    closePromise = (async () => {
      await home?.close().catch(() => {});
      await refresh.catch(() => {});
      await captures.catch(() => {});
      await browserPromise?.then((browser) => browser.close()).catch(() => {});
      await Promise.allSettled(backends.map((deck) => deck.server.close()));
    })();
    return closePromise;
  }

  try {
    const { cliRequire } = await resolveRuntime(config.dependencyRoot);
    const { createServer, searchForWorkspaceRoot } = await import(
      pathToFileURL(cliRequire.resolve('vite')).href
    );
    const { default: vue } = await import(
      pathToFileURL(cliRequire.resolve('@vitejs/plugin-vue')).href
    );
    for (const deck of config.decks) backends.push(await createBackend(config, deck));

    function catalogDeck(deck: DevBackend) {
      const revision = createHash('sha256')
        .update(JSON.stringify([deck.snapshot.sources, deck.version, deck.cover ?? null]))
        .digest('hex');
      return {
        id: deck.id,
        title: deck.title ?? (deck.snapshot.title || deck.id),
        entry: deckEntry(basePath, deck.id, config.nativePlayback),
        pages: deck.snapshot.pages,
        revision,
        categoryPath: deck.categoryPath,
        frontmatter: publicFrontmatter(deck.snapshot.headmatter),
        thumbnail: {
          src: thumbnailSource(deck, config, revision),
          width: 640,
          height: 360,
        },
        runtimeVersion: deck.snapshot.runtimeVersion,
        theme: deck.theme,
        profile: deck.profile ?? 'default',
      };
    }

    const catalog = () => ({
      schemaVersion: 1,
      categories: categoriesForDecks(backends),
      decks: backends.map(catalogDeck),
    });

    function emitCatalogUpdate() {
      try {
        home?.ws.send({ type: 'custom', event: 'slidock:catalog', data: {} });
      } catch {
        // The home server may be closing while a final filesystem event drains.
      }
    }

    function showError(error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      const stack = error instanceof Error ? error.stack || '' : '';
      home?.config.logger.error(stack || message);
      try {
        home?.ws.send({ type: 'error', err: { message, stack } });
      } catch {
        // A failed refresh must not crash the development server during shutdown.
      }
      refreshFailed = true;
    }

    async function captureThumbnail(deck: DevBackend, key: string) {
      if (!thumbnails.has(key)) {
        const capture = captures.then(async () => {
          if (closed) throw new Error('Development server closed');
          if (!browserPromise) {
            const launching = import('playwright-core').then(({ chromium }) =>
              chromium.launch({
                headless: true,
                ...(config.chromiumExecutable ? { executablePath: config.chromiumExecutable } : {}),
              }),
            );
            browserPromise = launching;
            launching.catch(() => {
              if (browserPromise === launching) browserPromise = undefined;
            });
          }
          const browser = await browserPromise;
          const page = await browser.newPage({
            viewport: { width: 1280, height: 720 },
            deviceScaleFactor: 0.5,
          });
          const diagnostics: {
            pageErrors: string[];
            consoleErrors: string[];
            failedRequests: { url: string; error: string | undefined }[];
          } = { pageErrors: [], consoleErrors: [], failedRequests: [] };
          page.on('pageerror', (error: Error) => diagnostics.pageErrors.push(error.message));
          page.on('console', (message: { type(): string; text(): string }) => {
            if (message.type() === 'error') diagnostics.consoleErrors.push(message.text());
          });
          page.on(
            'requestfailed',
            (request: { url(): string; failure(): { errorText: string } | null }) => {
              diagnostics.failedRequests.push({
                url: request.url(),
                error: request.failure()?.errorText,
              });
            },
          );
          try {
            await page.addInitScript(() => localStorage.setItem('slidev-wake-lock', 'false'));
            await page.goto(`${deck.server.origin}${deck.base}1`, {
              waitUntil: 'domcontentloaded',
              timeout: 60_000,
            });
            await waitForRenderedSlide(page, deck.id);
            // The slide box is rarely pixel-aligned (980×552 is not exactly 16:9), so clip
            // inward to keep the container background out of the thumbnail's edges.
            const box = await page
              .locator('.slidev-page[data-slidev-no="1"]')
              .boundingBox({ timeout: 15_000 });
            if (!box) throw new Error('first slide has no layout box');
            // Align to device pixels: at deviceScaleFactor 0.5 one pixel is 2 CSS px.
            const step = 2;
            const x = Math.ceil(box.x / step) * step;
            const y = Math.ceil(box.y / step) * step;
            return await page.screenshot({
              timeout: 15_000,
              clip: {
                x,
                y,
                width: Math.floor((box.x + box.width) / step) * step - x,
                height: Math.floor((box.y + box.height) / step) * step - y,
              },
            });
          } catch (error) {
            const state = await page
              .evaluate(() => ({
                url: location.href,
                title: document.title,
                slideCount: document.querySelectorAll('.slidev-page').length,
                body: document.body?.innerText.slice(0, 500),
              }))
              .catch(() => null);
            home?.config.logger.error(
              `Thumbnail capture failed for ${deck.id}: ${JSON.stringify({
                error: error instanceof Error ? error.message : String(error),
                state,
                ...diagnostics,
              })}`,
            );
            throw error;
          } finally {
            await page.close();
          }
        });
        captures = capture.catch(() => {});
        thumbnails.set(key, capture);
        capture.catch(() => thumbnails.delete(key));
      }
      return thumbnails.get(key);
    }

    async function serveThumbnail(url: URL, response: ServerResponse, localPath: string) {
      const deck = backends.find((candidate) => {
        const id = encodeDeckPath(candidate.id);
        if (candidate.cover) {
          const extension = extname(candidate.cover).toLowerCase();
          return localPath === `/covers/${id}${extension}`;
        }
        return config.thumbnails === 'none'
          ? localPath === `/thumbnails/${id}.svg`
          : localPath === `/thumbnails/${id}.png`;
      });
      if (!deck) return writeNotFound(response);
      response.setHeader('cache-control', 'no-store');
      if (deck.cover) {
        const extension = extname(deck.cover).toLowerCase();
        try {
          const bytes = await readFile(deck.cover);
          response.setHeader('content-type', mimeTypes[extension] ?? 'application/octet-stream');
          response.end(bytes);
        } catch (error) {
          if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return writeNotFound(response);
          throw error;
        }
        return;
      }
      if (config.thumbnails === 'none') {
        response.setHeader('content-type', 'image/svg+xml');
        response.end(placeholder);
        return;
      }
      const key = `${deck.id}:${url.searchParams.get('revision') ?? ''}`;
      try {
        const bytes = await captureThumbnail(deck, key);
        response.setHeader('content-type', 'image/png');
        response.end(bytes);
      } catch (error) {
        if (closed) return writeNotFound(response);
        throw error;
      }
    }

    async function refreshCollection(files: string[]) {
      if (closed) return;
      const nextConfig = await resolveConfig();
      const nextBasePath = normalizeBasePath(nextConfig.basePath);
      if (nextBasePath !== basePath)
        throw new Error(
          `basePath changed from "${basePath}" to "${nextBasePath}"; restart the dev server to apply it`,
        );
      const previous = backends;
      const previousById = new Map(previous.map((deck) => [deck.id, deck]));
      const next = [];
      const staged = [];
      let collectionChanged = false;
      const oldHome = JSON.stringify(config.home ?? {});
      const oldNavigation = JSON.stringify(config.navigation ?? {});
      const oldFrontendEntry = JSON.stringify([config.frontendEntry, config.frontendRoot]);
      const oldThumbnails = config.thumbnails;
      try {
        for (const deck of nextConfig.decks) {
          const existing = previousById.get(deck.id);
          const nextRuntimeKey = runtimeKey(nextConfig, deck);
          if (!existing || existing.runtimeKey !== nextRuntimeKey) {
            const started = await createBackend(nextConfig, deck);
            staged.push(started);
            next.push(started);
            collectionChanged = true;
            continue;
          }
          previousById.delete(deck.id);
          let snapshot = existing.snapshot;
          let version = existing.version;
          const sourceChanged = changedDeckFiles(existing, files);
          const cover = coversPath(existing);
          const coverChanged = cover !== undefined && files.includes(cover);
          if (sourceChanged && !coverChanged) {
            snapshot = await readDevDeck(existing.options);
            version++;
          }
          if (coverChanged) version++;
          const updated = {
            ...existing,
            ...deck,
            base: existing.base,
            options: existing.options,
            snapshot,
            version,
            server: existing.server,
            theme: existing.theme,
            runtimeKey: nextRuntimeKey,
          };
          if (
            catalogInput(updated) !== catalogInput(existing) ||
            snapshot !== existing.snapshot ||
            version !== existing.version
          )
            collectionChanged = true;
          next.push(updated);
        }
        if (previousById.size) collectionChanged = true;
        if (
          JSON.stringify(next.map((deck) => deck.id)) !==
          JSON.stringify(previous.map((deck) => deck.id))
        )
          collectionChanged = true;
        if (
          oldThumbnails !== nextConfig.thumbnails ||
          config.nativePlayback !== nextConfig.nativePlayback
        )
          collectionChanged = true;
        if (closed) {
          await Promise.allSettled(staged.map((deck) => deck.server.close()));
          return;
        }

        home!.watcher.add([
          nextConfig.sourceRoot,
          ...watchFiles,
          ...next.flatMap((deck) => [
            ...deck.snapshot.watchFiles,
            ...(deck.cover ? [deck.cover] : []),
          ]),
        ]);
        config = nextConfig;
        backends = next;
        const retainedServers = new Set(backends.map((deck) => deck.server));
        const stale = previous.filter((deck) => !retainedServers.has(deck.server));
        if (stale.length) {
          await captures.catch(() => {});
          await Promise.allSettled(stale.map((deck) => deck.server.close()));
          for (const key of thumbnails.keys())
            if (stale.some((deck) => key.startsWith(`${deck.id}:`))) thumbnails.delete(key);
        }
        const homeChanged = oldHome !== JSON.stringify(config.home ?? {});
        const navigationChanged = oldNavigation !== JSON.stringify(config.navigation ?? {});
        const frontendEntryChanged =
          oldFrontendEntry !== JSON.stringify([config.frontendEntry, config.frontendRoot]);
        if (frontendEntryChanged) {
          const entryModule = home!.moduleGraph.getModuleById(frontendEntryResolvedId);
          if (entryModule) home!.moduleGraph.invalidateModule(entryModule);
        }
        if (homeChanged || navigationChanged || frontendEntryChanged) {
          try {
            home!.ws.send({ type: 'full-reload', path: '*' });
          } catch {
            // A successful config update remains published if the home socket is closing.
          }
        }
        if (collectionChanged || refreshFailed) emitCatalogUpdate();
        refreshFailed = false;
      } catch (error) {
        await Promise.allSettled(staged.map((deck) => deck.server.close()));
        throw error;
      }
    }

    function changed(file: string) {
      if (closed || typeof file !== 'string') return;
      pendingFiles.add(resolve(file));
      clearTimeout(timer);
      timer = setTimeout(() => {
        const files = [...pendingFiles];
        pendingFiles.clear();
        refresh = refresh.then(async () => {
          if (closed) return;
          try {
            await refreshCollection(files);
          } catch (error) {
            showError(error);
          }
        });
      }, 250);
    }

    home = await createServer({
      configFile: false,
      root: dirname(config.frontendEntry),
      cacheDir: join(config.outDir, '.vite-home'),
      base: basePath,
      appType: 'custom',
      resolve: {
        alias: [{ find: /^vue$/u, replacement: resolveFrontendVue(config.frontendEntry) }],
      },
      plugins: [
        vue(),
        {
          name: 'slidock:home-entry-delete',
          hotUpdate({ file, type }: { file: string; type: string }) {
            if (
              resolve(file) === resolve(config.frontendEntry) &&
              (type === 'delete' || (type === 'update' && !existsSync(file)))
            )
              return [];
          },
        },
        createFrontendEntryPlugin(() => ({
          frontendEntry: config.frontendEntry,
          frontendRoot: config.frontendRoot,
        })),
        {
          name: 'slidock:dev',
          resolveId(id: string) {
            if (id === `${prefix}catalog.js`) return id;
          },
          load(id: string) {
            if (id === `${prefix}catalog.js`)
              return `if (import.meta.hot) import.meta.hot.on('slidock:catalog', () => { document.querySelector('vite-error-overlay')?.remove(); window.dispatchEvent(new Event('slidock:catalog-update')); });`;
          },
          configureServer(server: ViteDevServer) {
            server.middlewares.use(
              async (
                request: IncomingMessage,
                response: ServerResponse,
                next: (err?: unknown) => void,
              ) => {
                const url = new URL(request.url!, 'http://localhost');
                if (basePath !== '/' && url.pathname === basePath.slice(0, -1)) {
                  response.statusCode = 308;
                  response.setHeader('location', `${basePath}${url.search}`);
                  response.end();
                  return;
                }
                const localPath = stripBasePath(url.pathname, basePath);
                if (localPath === null) {
                  if (
                    /^\/@(?:vite|id|fs|react-refresh)(?:\/|$)/u.test(url.pathname) ||
                    url.pathname.startsWith('/node_modules/.vite/')
                  )
                    return next();
                  return writeNotFound(response);
                }
                try {
                  response.setHeader('cache-control', 'no-store');
                  if (localPath === '/catalog.json') {
                    response.setHeader('content-type', 'application/json');
                    response.end(JSON.stringify(catalog()));
                  } else if (
                    localPath.startsWith('/thumbnails/') ||
                    localPath.startsWith('/covers/')
                  ) {
                    await serveThumbnail(url, response, localPath);
                  } else if (localPath === '/' || localPath === '/index.html') {
                    const baseHtml = `<!doctype html><html lang="ja"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Slidock</title><link rel="icon" href="${asFsUrl(join(config.frontendRoot, 'assets/slidock.svg'))}"></head><body><div id="app"></div><script type="module" src="${frontendEntryId}"></script><script type="module" src="${prefix}catalog.js"></script></body></html>`;
                    const html = injectHomeConfig(
                      injectSiteBase(baseHtml, basePath),
                      (config.home ?? {}) as Record<string, unknown>,
                    );
                    response.setHeader('content-type', 'text/html');
                    response.end(await server.transformIndexHtml(basePath, html));
                  } else {
                    const deck = resolveDeckRoute(localPath, backends);
                    if (deck)
                      proxyHttp(
                        request,
                        response,
                        deck,
                        basePath,
                        config.navigation as Record<string, unknown> | undefined,
                      );
                    else if (isUnknownSlidePage(localPath)) writeNotFound(response);
                    else next();
                  }
                } catch (error) {
                  if (closed) writeNotFound(response);
                  else next(error);
                }
              },
            );
            server.httpServer?.on(
              'upgrade',
              (request: IncomingMessage, socket: Duplex, head: Buffer) => {
                const protocol = String(request.headers['sec-websocket-protocol'] ?? '')
                  .split(',')
                  .map((item: string) => item.trim());
                const pathname = new URL(request.url!, 'http://localhost').pathname;
                const localPath = stripBasePath(pathname, basePath);
                const deck = localPath === null ? null : resolveDeckRoute(localPath, backends);
                if (deck) proxyWebSocket(request, socket, head, deck, tunnelSockets);
                else if (protocol.includes('vite-hmr') || protocol.includes('vite-ping')) return;
                else {
                  writeSocketResponse(socket, 404, 'Not Found');
                  socket.end();
                }
              },
            );
          },
        },
      ],
      server: {
        host: '127.0.0.1',
        port,
        strictPort: true,
        watch: {
          usePolling: true,
          interval: 200,
          // Reconcile files created between the catalog snapshot and the first scan.
          ignoreInitial: false,
        },
        fs: {
          allow: [
            searchForWorkspaceRoot(config.sourceRoot),
            config.frontendRoot,
            dirname(config.frontendEntry),
            ...watchFiles.map((file) => dirname(resolve(file))),
          ],
        },
      },
    });
    home!.watcher.add([
      config.sourceRoot,
      ...watchFiles,
      ...backends.flatMap((deck) => [
        ...deck.snapshot.watchFiles,
        ...(deck.cover ? [deck.cover] : []),
      ]),
    ]);
    for (const event of ['change', 'add', 'unlink']) home!.watcher.on(event, changed);
    await home!.listen();
    return { url: home!.resolvedUrls.local[0], close };
  } catch (error) {
    await close();
    throw error;
  }
}
