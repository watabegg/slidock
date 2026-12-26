import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  encodeDeckPath,
  isSlidockStaticEntry,
  type SlidockStaticEntry,
} from '@slidock/protocol/contracts';
import { staticEntryPaths } from '@slidock/slidev-adapter/static-runtime';

export const staticRoutes = { kind: 'directory-index', version: 1 };
const reserved = new Set([
  '_profiles',
  'assets',
  '_slidock',
  'thumbnails',
  '_fonts',
  'catalog.json',
  'native-player.json',
  'manifest.json',
  'index.html',
  '404.html',
  'favicon.svg',
]);
const foldSegment = (segment: string): string => segment.normalize('NFC').toLowerCase();

export function normalizeNativePlayback(
  value: string | undefined,
  basePath: string,
): 'static' | 'legacy' {
  if (value !== undefined && value !== 'static' && value !== 'legacy')
    throw new Error("nativePlayback must be 'static' or 'legacy'");
  if (value === 'legacy' && basePath !== '/')
    throw new Error("nativePlayback: 'legacy' requires basePath '/'");
  return value ?? 'static';
}

export function validateStaticDeckId(id: string): void {
  const segments = id.split('/');
  for (const segment of segments) {
    if (
      !segment ||
      !segment.isWellFormed() ||
      /[\\/]/.test(segment) ||
      /[. ]$/.test(segment) ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(segment)
    ) {
      throw new Error(`Deck "${id}" has an invalid static path segment "${segment}"`);
    }
  }
  if (reserved.has(foldSegment(segments[0])))
    throw new Error(`Deck "${id}" conflicts with reserved output path "${segments[0]}"`);
}

export function deckEntry(basePath: string, id: string, nativePlayback: string): string {
  return `${basePath}${encodeDeckPath(id)}/1${nativePlayback === 'static' ? '/' : ''}`;
}

export function publicRouting(nativePlayback: string, basePath: string) {
  return nativePlayback === 'static' ? { basePath, staticRoutes } : {};
}

export function nativePlayerDocument(
  nativePlayback: string,
  basePath: string,
  {
    decks = [],
    unsupportedDecks = [],
  }: {
    decks?: Record<string, unknown>[];
    unsupportedDecks?: Record<string, unknown>[];
  } = {},
) {
  if (nativePlayback === 'static') {
    return {
      schemaVersion: 3,
      protocolVersion: 1,
      basePath,
      decks: decks.map((deck) => ({ ...deck, routing: { kind: 'directory-index' } })),
      unsupportedDecks,
    };
  }
  return { schemaVersion: 1, protocolVersion: 1, decks, unsupportedDecks };
}

export function staticNotFound(basePath: string): string {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>Not Found</title><h1>Not Found</h1><a href="${basePath}">Slidock</a></html>\n`;
}

interface OutputNode {
  segment: string;
  file: boolean;
  path: string;
  owner: string;
  children: Map<string, OutputNode>;
}

export function checkOutputPaths(entries: { path: string; owner: string }[]): void {
  const root = new Map<string, OutputNode>();
  for (const { path, owner } of entries) {
    const segments = path.split('/');
    let directory = root;
    for (const [index, segment] of segments.entries()) {
      const key = foldSegment(segment);
      const file = index === segments.length - 1;
      let node = directory.get(key);
      if (node && (node.segment !== segment || file || node.file)) {
        throw new Error(
          `Static output collision: ${owner} at "${path}" conflicts with ${node.owner} at "${node.path}"`,
        );
      }
      if (!node) {
        node = { segment, file, path, owner, children: new Map() };
        directory.set(key, node);
      }
      directory = node.children;
    }
  }
}

function normalizeStaticEntry() {
  const context = window.__slidockStaticEntry;
  const deckBase =
    context.basePath + context.deckId.split('/').map(encodeURIComponent).join('/') + '/';
  const original = location.pathname;
  let path = original.replace(/\/index\.html$/, '/');
  if (path === deckBase) path += '1/';
  else if (context.features.presenter && path === deckBase + 'presenter/') path += '1/';
  if (path !== original) {
    const suffix = location.href.slice(location.origin.length + original.length);
    history.replaceState(history.state, '', path + suffix);
  }
}

export function staticEntryHtml(
  html: string,
  context: SlidockStaticEntry,
  bootstrapPath: string,
): string {
  if (!isSlidockStaticEntry(context))
    throw new Error(
      `Invalid static entry context for deck "${(context as { deckId?: string }).deckId}"`,
    );
  if (!html.includes('<head>')) throw new Error('Generated HTML has no opening head element');
  const json = JSON.stringify(context)
    .replaceAll('<', '\\u003c')
    .replaceAll('\u2028', '\\u2028')
    .replaceAll('\u2029', '\\u2029');
  // Keep the encoding declaration ahead of the JSON even for long Unicode IDs.
  const document = html.replace(/<meta\s+charset=["'][^"']+["']\s*\/?>/i, '');
  return document.replace(
    '<head>',
    () =>
      `<head><meta charset="utf-8"><script>window.__slidockStaticEntry=${json};</script><script src="${bootstrapPath}"></script>`,
  );
}

export async function writeStaticEntries({
  site,
  entries,
  basePath,
  thumbnails,
}: {
  site: string;
  entries: { context: SlidockStaticEntry; html: string; cover?: string }[];
  basePath: string;
  thumbnails: string;
}): Promise<void> {
  const outputPaths = [];
  async function scan(prefix: string = ''): Promise<void> {
    for (const file of await readdir(join(site, prefix), { withFileTypes: true })) {
      const path = prefix + file.name;
      if (file.isDirectory()) await scan(path + '/');
      else outputPaths.push({ path, owner: 'generated site' });
    }
  }
  await scan();

  const nativeBridge = await readFile(
    fileURLToPath(import.meta.resolve('@slidock/protocol/bridge')),
    'utf8',
  );
  // Both classic scripts run before Vite modules and theme listeners.
  const bootstrap = `(${normalizeStaticEntry.toString()})();\nif(window.parent!==window && new URLSearchParams(location.search).get('nativeProtocol')==='1'){\n${nativeBridge}\n}\n`;
  const hash = createHash('sha256').update(bootstrap).digest('hex').slice(0, 12);
  const bootstrapFile = `_slidock/assets/entry-bootstrap.${hash}.js`;
  if (entries.length) outputPaths.push({ path: bootstrapFile, owner: 'Slidock bootstrap' });
  outputPaths.push({ path: 'favicon.svg', owner: 'Slidock favicon' });

  const stubs = [];
  for (const { context, html, cover } of entries) {
    const owner = `deck "${context.deckId}"`;
    validateStaticDeckId(context.deckId);
    const content = staticEntryHtml(html, context, basePath + bootstrapFile);
    for (const path of staticEntryPaths(context)) stubs.push({ path, owner, content });
    const thumbnail = cover
      ? `covers/${context.deckId}${extname(cover).toLowerCase()}`
      : `thumbnails/${context.deckId}.${thumbnails === 'none' ? 'svg' : 'png'}`;
    outputPaths.push({ path: thumbnail, owner });
  }

  // Preflight the whole output before any deck aliases, pages or feature routes are written.
  checkOutputPaths([...outputPaths, ...stubs]);
  if (entries.length) {
    await mkdir(dirname(join(site, bootstrapFile)), { recursive: true });
    await writeFile(join(site, bootstrapFile), bootstrap);
  }
  await copyFile(
    fileURLToPath(import.meta.resolve('@slidock/slidock/icon.svg')),
    join(site, 'favicon.svg'),
  );
  for (const { path, content } of stubs) {
    const destination = join(site, path);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, content, { flag: 'wx' });
  }
}

export function staticFavicon(html: string, basePath: string): string {
  return html.replace(
    '<head>',
    `<head><link rel="icon" type="image/svg+xml" href="${basePath}favicon.svg">`,
  );
}
