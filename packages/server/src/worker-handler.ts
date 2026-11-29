import { handlePublicationJobRequest } from './jobs/service.js';
import {
  readCatalogPage,
  readLegacyCatalogPage,
  backfillCatalogPage,
  isDeckId,
  parsePageOptions,
} from './catalog.js';
import { deckDocumentCsp } from './csp.js';
import { errorResponse, WorkerError } from './errors.js';
import { isReleaseManifest, type ReleaseManifest } from './manifest.js';
import { readNativePlayerDocument } from './native-player.js';
import { publishDeck } from './publish.js';
import {
  MAX_PUBLISH_BODY_BYTES,
  MAX_THUMBNAIL_BODY_BYTES,
  readBoundedBody,
  readJson,
} from './storage.js';
import { ThumbnailError, validatePng, captureAndStoreThumbnail } from './thumbnail.js';
import type { ArtifactObject, HubServerOptions } from './ports.js';
import { readRuntimeFile } from './runtime.js';
import { isCommitted, isRevision } from './publication-access.js';

const RELEASE_FILE =
  /^(?:manifest\.json|thumbnail\.png|[1-9][0-9]*\.(?:js|css)|assets\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*\.(?:svg|txt|css))$/u;
const encoder = new TextEncoder();
const THUMBNAIL_PLACEHOLDER =
  '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="675" viewBox="0 0 1200 675"><rect width="1200" height="675" fill="#20242b"/><path d="M475 390h250l-125-155z" fill="#727b88"/><circle cx="525" cy="280" r="25" fill="#727b88"/><text x="600" y="455" fill="#c7cbd2" font-family="sans-serif" font-size="24" text-anchor="middle">Thumbnail unavailable</text></svg>';

function json(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { 'cache-control': 'no-store' } });
}

export async function handleRequest(request: Request, env: HubServerOptions): Promise<Response> {
  try {
    return await routeRequest(request, env);
  } catch (error) {
    return errorResponse(error);
  }
}

async function routeRequest(request: Request, env: HubServerOptions): Promise<Response> {
  const url = new URL(request.url);
  const jobResponse = await handlePublicationJobRequest(request, env, () =>
    verifyMutationAuthorization(request, env),
  );
  if (jobResponse) return jobResponse;
  if (url.pathname === '/_hub/jobs') {
    if (request.method !== 'GET' && request.method !== 'HEAD') return methodNotAllowed('GET, HEAD');
    const entry = new URL(request.url);
    entry.pathname = '/jobs.html';
    entry.search = '';
    const response = await fetchStaticContent(new Request(entry, request), env);
    const headers = new Headers(response.headers);
    headers.set('cache-control', 'no-store');
    headers.set('referrer-policy', 'no-referrer');
    headers.set('x-content-type-options', 'nosniff');
    if (request.method === 'HEAD') await response.body?.cancel();
    return new Response(request.method === 'HEAD' ? null : response.body, {
      status: response.status,
      headers,
    });
  }

  if (url.pathname === '/catalog.json') {
    if (request.method !== 'GET') return methodNotAllowed('GET');
    return json(await readCatalogPage(env, url));
  }
  if (url.pathname === '/native-player.json') {
    if (request.method !== 'GET') return methodNotAllowed('GET');
    return json(await readNativePlayerDocument(env));
  }
  if (url.pathname === '/api/catalog') {
    if (request.method !== 'GET') return methodNotAllowed('GET');
    return json(await readLegacyCatalogPage(env, url));
  }
  if (url.pathname === '/thumbnail-placeholder.svg') {
    if (request.method !== 'GET' && request.method !== 'HEAD') return methodNotAllowed('GET, HEAD');
    return new Response(request.method === 'HEAD' ? null : THUMBNAIL_PLACEHOLDER, {
      headers: {
        'cache-control': 'public, max-age=3600',
        'content-type': 'image/svg+xml; charset=utf-8',
        'x-content-type-options': 'nosniff',
      },
    });
  }

  const deckRoute = url.pathname.match(/^\/api\/decks\/(.+)$/u);
  if (deckRoute) return handleDeckRoute(request, url, env, deckRoute[1]);

  const thumbnailPrefix = '/api/thumbnail/';
  if (url.pathname.startsWith(thumbnailPrefix)) {
    return handleThumbnailRoute(request, url, env, url.pathname.slice(thumbnailPrefix.length));
  }

  if (url.pathname === '/api/publication-index') {
    if (request.method !== 'POST') return methodNotAllowed('POST');
    await verifyMutationAuthorization(request, env);
    const { cursor } = parsePageOptions(url);
    return json(await backfillCatalogPage(env, cursor));
  }

  if (url.pathname.startsWith('/releases/') && request.method === 'GET') {
    const key = url.pathname.slice(1);
    const target = releaseTarget(key);
    if (target) return readRelease(env, key, target.deckId, target.revision);
  }

  const documentRoute = url.pathname.match(/^\/(.+)\/([1-9][0-9]*)\/?$/u);
  if (documentRoute && (request.method === 'GET' || request.method === 'HEAD')) {
    const id = decodeId(documentRoute[1]);
    const page = Number(documentRoute[2]);
    if (isDeckId(id) && Number.isSafeInteger(page)) {
      const manifest = await fetchManifest(env, id, url.searchParams.get('revision') ?? undefined);
      if (!manifest || !manifest.slides.some((slide) => slide.no === page)) {
        return new Response(request.method === 'HEAD' ? null : 'Not found', {
          status: 404,
          headers: { 'cache-control': 'no-store' },
        });
      }
      if (manifest.runtimeId !== undefined) {
        const object = await readRuntimeFile(env.artifacts, manifest.runtimeId, 'index.html');
        if (!object) throw new WorkerError(503, 'storage', 'Pinned runtime is unavailable');
        const html = await new Response(object.body).text();
        if (!/<head(?:\s[^>]*)?>/iu.test(html))
          throw new WorkerError(503, 'storage', 'Pinned runtime is unavailable');
        const body = html.replace(
          /(<head(?:\s[^>]*)?>)/iu,
          `$1<meta name="hub-revision" content="${manifest.revision}">`,
        );
        const headers = new Headers({
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        });
        await setDeckDocumentCsp(headers, html);
        return new Response(request.method === 'HEAD' ? null : body, { headers });
      }
      // Deck category names may match provider-reserved directories. Serve the
      // verified document through its public entrypoint while retaining the URL
      // and revision query that the browser's runtime uses to select the deck.
      const entryUrl = new URL(request.url);
      entryUrl.pathname = '/index.html';
      const documentRequest =
        request.method === 'HEAD'
          ? new Request(entryUrl, { headers: request.headers })
          : new Request(entryUrl, request);
      let response = await fetchStaticContent(documentRequest, env);
      if (
        response.ok &&
        response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() === 'text/html'
      ) {
        const headers = new Headers(response.headers);
        headers.set('cache-control', 'no-store');
        headers.delete('content-length');
        headers.delete('etag');
        const html = await response.text();
        await setDeckDocumentCsp(headers, html);
        const base = /<base(?:\s|>)/iu.test(html) ? '' : '<base href="/">';
        const body = html.replace(
          /(<head(?:\s[^>]*)?>)/iu,
          `$1${base}<meta name="hub-revision" content="${manifest.revision}">`,
        );
        response = new Response(request.method === 'HEAD' ? null : body, {
          status: response.status,
          statusText: response.statusText,
          headers,
        });
      }
      if (request.method === 'HEAD') {
        await response.body?.cancel();
        return new Response(null, response);
      }
      return response;
    }
  }

  if (url.pathname === '/runtimes' || url.pathname.startsWith('/runtimes/')) {
    if (request.method !== 'GET' && request.method !== 'HEAD') return methodNotAllowed('GET, HEAD');
    const match = /^\/runtimes\/([a-f0-9]{64})\/(.+)$/u.exec(url.pathname);
    const object = match ? await readRuntimeFile(env.artifacts, match[1], match[2]) : null;
    if (!object)
      return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });
    const headers = new Headers({
      'cache-control': 'public, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
    });
    if (object.contentType) headers.set('content-type', object.contentType);
    if (object.etag) headers.set('etag', object.etag);
    if (request.method === 'HEAD') await object.body.cancel();
    return new Response(request.method === 'HEAD' ? null : object.body, { headers });
  }

  if (
    ['/api', '/releases', '/private', '/index'].some(
      (prefix) => url.pathname === prefix || url.pathname.startsWith(`${prefix}/`),
    )
  ) {
    return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });
  }

  return fetchStaticContent(request, env);
}

async function setDeckDocumentCsp(headers: Headers, runtimeHtml: string): Promise<void> {
  const scripts = [
    ...runtimeHtml.matchAll(/<script\b((?:"[^"]*"|'[^']*'|[^'">])*)>([\s\S]*?)<\/script\s*>/giu),
  ];
  const hashes = await Promise.all(
    scripts.flatMap(([, attributes, body]) => {
      const names = [...attributes.matchAll(/([^\s=]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s]+))?/gu)];
      if (names.some(([, name]) => name.toLowerCase() === 'src')) return [];
      const source = body.replace(/\r\n?/gu, '\n');
      return [
        crypto.subtle
          .digest('SHA-256', encoder.encode(source))
          .then((digest) => btoa(String.fromCharCode(...new Uint8Array(digest)))),
      ];
    }),
  );
  const csp = deckDocumentCsp(hashes);
  if (csp !== null) headers.set('content-security-policy', csp);
}

function releaseTarget(key: string): { deckId: string; revision: string } | undefined {
  const parts = key.split('/');
  let target: { deckId: string; revision: string } | undefined;
  for (let i = 2; i < parts.length - 1; i++) {
    const revision = parts[i];
    if (!isRevision(revision) || !RELEASE_FILE.test(parts.slice(i + 1).join('/'))) continue;
    const deckId = parts.slice(1, i).join('/');
    if (!isDeckId(deckId)) continue;
    // An asset path can contain a hash-shaped segment. Ambiguity cannot prove ownership.
    if (target) return undefined;
    target = { deckId, revision };
  }
  return target;
}

async function fetchStaticContent(request: Request, env: HubServerOptions): Promise<Response> {
  const url = new URL(request.url);
  try {
    const response = await env.staticAssets.fetch(request);
    if (
      /\.(?:[cm]?js|css|json|map|wasm|png|jpe?g|svg|webp|ico|woff2?|ttf)$/iu.test(url.pathname) &&
      response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() === 'text/html'
    ) {
      await response.body?.cancel();
      return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });
    }
    return response;
  } catch {
    throw new WorkerError(502, 'worker', 'Static content is unavailable');
  }
}

async function handleDeckRoute(
  request: Request,
  url: URL,
  env: HubServerOptions,
  encodedId: string,
): Promise<Response> {
  const id = decodeId(encodedId);
  if (!isDeckId(id)) throw new WorkerError(400, 'request', 'Invalid deck id');

  if (request.method === 'GET') {
    const manifest = await fetchManifest(env, id, url.searchParams.get('revision') ?? undefined);
    return manifest ? json(manifest) : json({ error: 'Deck not found' }, 404);
  }
  if (request.method !== 'POST') return methodNotAllowed('GET, POST');

  await verifyMutationAuthorization(request, env);
  const input = await readJsonRequest(request, MAX_PUBLISH_BODY_BYTES);
  const result = await publishDeck(env, id, input);
  return json(
    { ...result.manifest, published: result.published, cached: result.cached },
    result.published ? 200 : 409,
  );
}

async function handleThumbnailRoute(
  request: Request,
  url: URL,
  env: HubServerOptions,
  encodedId: string,
) {
  if (request.method !== 'POST' && request.method !== 'PUT') {
    return methodNotAllowed('POST, PUT');
  }
  await verifyMutationAuthorization(request, env);
  const id = decodeId(encodedId);
  if (!isDeckId(id)) throw new WorkerError(400, 'request', 'Invalid deck id');

  const manifest = await fetchManifest(env, id, url.searchParams.get('revision') ?? undefined);
  if (!manifest) return json({ error: 'Deck not found' }, 404);
  const key = `releases/${id}/${manifest.revision}/thumbnail.png`;
  let existing;
  try {
    existing = await env.artifacts.head(key);
  } catch {
    throw new WorkerError(500, 'storage', 'Could not read thumbnail metadata');
  }

  if (existing) {
    await env.publications.markThumbnailReady?.(id, manifest.revision);
    return json({ status: 'cached', src: `/${key}` });
  }

  if (request.method === 'PUT') {
    const bytes = await readBoundedBody(request, MAX_THUMBNAIL_BODY_BYTES);
    try {
      validatePng(bytes);
    } catch (error) {
      if (error instanceof ThumbnailError) {
        throw new WorkerError(400, 'thumbnail', 'Uploaded thumbnail is not a valid 1200×675 PNG');
      }
      throw error;
    }
    try {
      await env.artifacts.put(key, bytes, {
        contentType: 'image/png',
        ifAbsent: true,
      });
    } catch {
      throw new WorkerError(500, 'storage', 'Could not store the thumbnail');
    }
    await env.publications.markThumbnailReady?.(id, manifest.revision);
    return json({ status: 'uploaded', src: `/${key}` });
  }

  if (!env.renderThumbnail) {
    return json(
      {
        status: 'unavailable',
        reason: 'Browser Run is not bound; use the local thumbnail uploader.',
      },
      503,
    );
  }
  try {
    const thumbnail = await captureAndStoreThumbnail(
      env,
      id,
      manifest.revision,
      new URL(request.url).origin,
    );
    return json({ status: thumbnail.status, src: thumbnail.src, usedMs: thumbnail.usedMs });
  } catch (error) {
    if (error instanceof ThumbnailError) {
      const status = error.code === 'BROWSER_FAILED' ? 502 : 503;
      throw new WorkerError(
        status,
        'thumbnail',
        error.code === 'BROWSER_LIMIT'
          ? 'Browser Run rate limit was reached'
          : error.code === 'BROWSER_UNAVAILABLE'
            ? 'Browser Run is unavailable'
            : 'Browser Run screenshot failed',
      );
    }
    throw new WorkerError(500, 'storage', 'Could not store the thumbnail');
  }
}

async function fetchManifest(
  env: HubServerOptions,
  id: string,
  revision: string | undefined,
): Promise<ReleaseManifest | null> {
  if (revision !== undefined) {
    if (!isRevision(revision) || !(await isCommitted(env.publications, id, revision))) return null;
    const value = await readJson(env.artifacts, `releases/${id}/${revision}/manifest.json`);
    if (value === null) return null;
    return requireManifest(value, id, revision, 'storage');
  }

  let current: unknown | null;
  try {
    current = await env.publications.current(id);
  } catch {
    throw new WorkerError(500, 'commit', 'Could not read the current publication');
  }
  if (current === null) return null;
  const manifest = requireManifest(current, id, undefined, 'commit');
  return (await isCommitted(env.publications, id, manifest.revision)) ? manifest : null;
}

function requireManifest(
  value: unknown,
  id: string,
  revision: string | undefined,
  phase: 'storage' | 'commit',
): ReleaseManifest {
  if (
    !isReleaseManifest(value) ||
    value.id !== id ||
    (revision !== undefined && value.revision !== revision) ||
    !isRevision(value.revision)
  ) {
    throw new WorkerError(500, phase, 'Publication metadata is invalid');
  }
  return value;
}

async function readRelease(
  env: HubServerOptions,
  key: string,
  deckId: string,
  revision: string,
): Promise<Response> {
  if (!(await isCommitted(env.publications, deckId, revision))) {
    return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });
  }
  let object: ArtifactObject | null;
  try {
    object = await env.artifacts.get(key);
  } catch {
    throw new WorkerError(500, 'storage', 'Could not read release data');
  }
  if (!object) {
    return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });
  }
  const headers = new Headers({
    'cache-control': 'public, max-age=31536000, immutable',
    'x-content-type-options': 'nosniff',
  });
  if (object.contentType) headers.set('content-type', object.contentType);
  if (object.etag) headers.set('etag', object.etag);
  return new Response(object.body, { headers });
}

async function verifyMutationAuthorization(request: Request, env: HubServerOptions): Promise<void> {
  if (!env.publishToken) {
    const hostname = new URL(request.url).hostname;
    if (
      env.allowLocalMutations === true &&
      ['localhost', '127.0.0.1', '[::1]'].includes(hostname)
    ) {
      return;
    }
    throw new WorkerError(403, 'auth', 'Publishing API disabled');
  }

  const supplied = request.headers.get('authorization')?.match(/^Bearer (.+)$/iu)?.[1];
  if (!supplied || supplied.length > 512) {
    throw new WorkerError(401, 'auth', 'Authentication required');
  }
  const [actual, expected] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(supplied)),
    crypto.subtle.digest('SHA-256', encoder.encode(env.publishToken)),
  ]);
  if (!constantTimeEqual(new Uint8Array(actual), new Uint8Array(expected))) {
    throw new WorkerError(401, 'auth', 'Authentication required');
  }
}

function constantTimeEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= (left[index] ?? 0) ^ (right[index] ?? 0);
  }
  return difference === 0;
}

async function readJsonRequest(request: Request, limit: number): Promise<unknown> {
  const bytes = await readBoundedBody(request, limit);
  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  } catch {
    throw new WorkerError(400, 'request', 'Request body must be valid JSON');
  }
}

function decodeId(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new WorkerError(400, 'request', 'Invalid deck id');
  }
}

function methodNotAllowed(allow: string): Response {
  return Response.json(
    { error: 'Method not allowed', phase: 'request' },
    { status: 405, headers: { allow, 'cache-control': 'no-store' } },
  );
}
