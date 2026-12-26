import {
  createServer as createHttpServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { createReadStream } from 'node:fs';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { normalizeBasePath, stripBasePath } from './base-path.js';
import { staticRoutes } from './static-entries.js';

const DEFAULT_DECK_IDS = ['aaa/aaa1', 'aaa/aaa2', 'bbb/bbb1', 'bbb/bbb2'];
const MIME_TYPES = new Map([
  ['.avif', 'image/avif'],
  ['.bmp', 'image/bmp'],
  ['.css', 'text/css; charset=utf-8'],
  ['.gif', 'image/gif'],
  ['.html', 'text/html; charset=utf-8'],
  ['.ico', 'image/x-icon'],
  ['.jpeg', 'image/jpeg'],
  ['.jpg', 'image/jpeg'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.map', 'application/json; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.mp4', 'video/mp4'],
  ['.otf', 'font/otf'],
  ['.pdf', 'application/pdf'],
  ['.png', 'image/png'],
  ['.svg', 'image/svg+xml'],
  ['.ttf', 'font/ttf'],
  ['.txt', 'text/plain; charset=utf-8'],
  ['.wasm', 'application/wasm'],
  ['.webm', 'video/webm'],
  ['.webp', 'image/webp'],
  ['.woff', 'font/woff'],
  ['.woff2', 'font/woff2'],
  ['.xml', 'application/xml; charset=utf-8'],
]);

function isInside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}

function validDeckId(id: unknown): id is string {
  return (
    typeof id === 'string' &&
    id.split('/').every(
      (segment) =>
        segment &&
        segment !== '.' &&
        segment !== '..' &&
        // oxlint-disable-next-line no-control-regex -- Reject control characters at the URL/path boundary.
        !/[\u0000-\u001f\u007f\\:?#[\]@!$&'()*+,;=%]/u.test(segment),
    )
  );
}

interface SiteManifest {
  basePath?: string;
  staticRoutes?: { kind: string; version: number };
  decks?: unknown[];
  [key: string]: unknown;
}

function readManifest(root: string): SiteManifest | null {
  const manifestPath = resolve(root, 'manifest.json');
  if (!existsSync(manifestPath)) return null;
  try {
    return JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    throw new Error(`invalid manifest.json: ${(error as Error).message}`);
  }
}

function readDeckIds(manifest: SiteManifest | null): Set<string> {
  if (!manifest) return new Set(DEFAULT_DECK_IDS);
  const decks: unknown[] = Array.isArray(manifest.decks) ? manifest.decks : [];
  return new Set(
    decks
      .filter((deck): deck is { id: string } =>
        validDeckId((deck as Record<string, unknown> | null)?.id),
      )
      .map((deck) => deck.id),
  );
}

function parsePath(rawUrl: string): string[] | null {
  const rawPath = (rawUrl || '/').split('?', 1)[0];
  if (!rawPath.startsWith('/')) return null;
  const rawSegments = rawPath.slice(1).split('/');
  if (rawSegments.at(-1) === '') rawSegments.pop();
  const segments = [];
  for (const rawSegment of rawSegments) {
    if (rawSegment === '') return null;
    let segment;
    try {
      segment = decodeURIComponent(rawSegment);
    } catch {
      return null;
    }
    if (!segment || segment === '.' || segment === '..' || /[\\/\0]/.test(segment)) return null;
    segments.push(segment);
  }
  return segments;
}

function isDeckRouteSuffix(segments: string[]): boolean {
  if (segments.length === 0) return true;
  if (segments.length === 2) return segments[0] === 'presenter' && /^\d+$/.test(segments[1]);
  if (segments.length !== 1) return false;
  return (
    /^\d+$/.test(segments[0]) ||
    ['presenter', 'overview', 'notes', 'draw', 'record'].includes(segments[0])
  );
}

function resolveFile(
  root: string,
  segments: string[],
): { filePath: string; directory: boolean } | null {
  let candidate = resolve(root, ...segments);
  if (!isInside(root, candidate)) return null;
  try {
    const directory = statSync(candidate).isDirectory();
    if (directory) candidate = resolve(candidate, 'index.html');
    const realPath = realpathSync(candidate);
    if (!isInside(root, realPath) || !statSync(realPath).isFile()) return null;
    return { filePath: realPath, directory };
  } catch {
    return null;
  }
}

function routeEntry(
  root: string,
  segments: string[],
  deckIds: Set<string>,
): { filePath: string; directory: boolean } | null {
  if (segments.length === 0) return resolveFile(root, ['index.html']);
  for (const deckId of deckIds) {
    const idSegments = deckId.split('/');
    if (
      idSegments.length > segments.length ||
      !idSegments.every((segment, index) => segment === segments[index])
    )
      continue;
    const suffix = segments.slice(idSegments.length);
    if (!isDeckRouteSuffix(suffix)) continue;
    const deckIndex = resolveFile(root, [...idSegments, 'index.html']);
    return deckIndex ?? resolveFile(root, ['index.html']);
  }
  return null;
}

function cacheControlFor(filePath: string): string {
  if (extname(filePath).toLowerCase() === '.html') return 'no-cache, max-age=0, must-revalidate';
  if (filePath.endsWith('/manifest.json')) return 'no-cache, max-age=0, must-revalidate';
  const filename = filePath.split(sep).at(-1);
  if (/[.-][A-Za-z0-9_-]{8,}(?=\.)/.test(filename!)) return 'public, max-age=31536000, immutable';
  return 'public, max-age=0, must-revalidate';
}

function sendNotFound(
  response: ServerResponse,
  request: IncomingMessage,
  notFound: string | undefined,
): void {
  response.writeHead(404, {
    'content-type': notFound ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
  });
  response.end(request.method === 'HEAD' ? undefined : (notFound ?? 'Not Found\n'));
}

export function readSiteBasePath(siteRoot: string): string {
  return normalizeBasePath(readManifest(siteRoot)?.basePath);
}

export function createServer(siteRoot: string, options: { basePath?: string } = {}) {
  if (!isAbsolute(siteRoot)) throw new Error('site root must be an absolute path');
  const root = realpathSync(resolve(siteRoot));
  const manifest = readManifest(root);
  const usesStaticRoutes =
    manifest?.staticRoutes?.kind === staticRoutes.kind &&
    manifest.staticRoutes.version === staticRoutes.version;
  const deckIds = usesStaticRoutes ? null : readDeckIds(manifest);
  const basePath = normalizeBasePath(options.basePath ?? manifest?.basePath);
  const notFoundFile = usesStaticRoutes && resolveFile(root, ['404.html']);
  const notFound = notFoundFile ? readFileSync(notFoundFile.filePath, 'utf8') : undefined;

  return createHttpServer((request, response) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { allow: 'GET, HEAD', 'content-type': 'text/plain; charset=utf-8' });
      response.end('Method Not Allowed\n');
      return;
    }

    const rawPath = (request.url || '/').split('?', 1)[0];
    const queryIndex = (request.url || '').indexOf('?');
    const query = queryIndex < 0 ? '' : request.url!.slice(queryIndex);
    if (basePath !== '/' && rawPath === basePath.slice(0, -1)) {
      response.writeHead(usesStaticRoutes ? 301 : 308, {
        location: `${basePath}${query}`,
        'cache-control': 'no-store',
      });
      response.end();
      return;
    }
    const localPath = stripBasePath(rawPath, basePath);
    const segments = localPath === null ? null : parsePath(localPath);
    if (!segments) {
      sendNotFound(response, request, notFound);
      return;
    }

    const file = resolveFile(root, segments) ?? (deckIds && routeEntry(root, segments, deckIds));
    if (!file || (usesStaticRoutes && !file.directory && localPath!.endsWith('/'))) {
      sendNotFound(response, request, notFound);
      return;
    }
    if (usesStaticRoutes && file.directory && !rawPath.endsWith('/')) {
      response.writeHead(301, { location: `${rawPath}/${query}`, 'cache-control': 'no-store' });
      response.end();
      return;
    }

    const { filePath } = file;
    try {
      const info = statSync(filePath);
      response.writeHead(200, {
        'content-type':
          MIME_TYPES.get(extname(filePath).toLowerCase()) || 'application/octet-stream',
        'content-length': info.size,
        'last-modified': info.mtime.toUTCString(),
        'cache-control': cacheControlFor(filePath),
        'x-content-type-options': 'nosniff',
      });
      if (request.method === 'HEAD') response.end();
      else createReadStream(filePath).pipe(response);
    } catch {
      sendNotFound(response, request, notFound);
    }
  });
}
