import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs/promises';
import { encodeDeckPath, isCanonicalBasePath } from '@slidock/protocol/contracts';
import { inspectDeckSource } from '@slidock/slidev-adapter/inspect-deck';
import { loadSlidevParser as loadAdapterSlidevParser } from '@slidock/slidev-adapter/runtime';

const packageRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function isSafeDeckId(id: unknown): id is string {
  if (typeof id !== 'string' || id.length === 0) return false;
  const segments = id.split('/');
  // The current Rust viewer cannot route percent-encoded path segments.
  return segments.every(
    (segment) =>
      segment.length > 0 &&
      segment !== '.' &&
      segment !== '..' &&
      /^[A-Za-z0-9._~-]+$/.test(segment),
  );
}

export function canonicalEntryForId(id: string): string {
  if (!isSafeDeckId(id))
    throw new Error(
      `unsafe native deck id ${JSON.stringify(id)}; use nested ASCII letters, numbers, dot, underscore, tilde, or hyphen segments`,
    );
  return `/${encodeDeckPath(id)}/1`;
}

export function validateManifest(manifest: Record<string, unknown>): Record<string, unknown> {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest))
    throw new Error('public manifest must be an object');
  if (manifest.schemaVersion !== 1) throw new Error('public manifest schemaVersion must be 1');
  if (!Array.isArray(manifest.decks) || manifest.decks.length === 0)
    throw new Error('public manifest must contain a non-empty decks array');
  const decks = manifest.decks as Array<Record<string, unknown>>;
  const isStatic = Object.hasOwn(manifest, 'staticRoutes');
  if (isStatic) {
    const routes = manifest.staticRoutes as Record<string, unknown> | undefined;
    if (!isPlainObject(routes) || routes.kind !== 'directory-index' || routes.version !== 1)
      throw new Error('unsupported public manifest staticRoutes');
    if (!isCanonicalBasePath(manifest.basePath as string))
      throw new Error('static public manifest basePath must be canonical');
  } else if (Object.hasOwn(manifest, 'basePath') && manifest.basePath !== '/') {
    throw new Error('a subpath site must be rebuilt with static playback');
  }

  const seenIds = new Set<unknown>();
  for (const [index, deck] of decks.entries()) {
    const label = `public manifest deck ${index + 1}`;
    if (!deck || typeof deck !== 'object' || Array.isArray(deck))
      throw new Error(`${label} must be an object`);
    if (isStatic) {
      if (!isSafeStaticDeckId(deck.id as string))
        throw new Error(`${label} has an unsafe static path ${JSON.stringify(deck.id)}`);
    } else if (!isSafeDeckId(deck.id)) {
      throw new Error(
        `${label} has an unsupported native id ${JSON.stringify(deck.id)}; use nested ASCII letters, numbers, dot, underscore, tilde, or hyphen segments`,
      );
    }
    if (seenIds.has(deck.id))
      throw new Error(`public manifest contains duplicate deck id ${JSON.stringify(deck.id)}`);
    seenIds.add(deck.id);
    if (
      typeof deck.sourcePath !== 'string' ||
      deck.sourcePath.length === 0 ||
      (deck.sourcePath as string).includes('\0')
    )
      throw new Error(`${label} must have a non-empty sourcePath`);
    if (!Number.isSafeInteger(deck.pages) || (deck.pages as number) <= 0)
      throw new Error(`${label} pages must be a positive integer`);
    if (typeof deck.revision !== 'string' || !/^[a-f\d]{64}$/i.test(deck.revision))
      throw new Error(`${label} revision must be a SHA-256 hex string`);
    const expectedEntry = isStatic
      ? `${manifest.basePath as string}${encodeDeckPath(deck.id as string)}/1/`
      : canonicalEntryForId(deck.id as string);
    if (deck.entry !== expectedEntry)
      throw new Error(`${label} entry must be the canonical route ${expectedEntry}`);
  }

  return manifest;
}

function isSafeStaticDeckId(id: unknown): id is string {
  return (
    typeof id === 'string' &&
    id.split('/').every(
      (segment) =>
        segment.length > 0 &&
        // oxlint-disable-next-line no-control-regex -- Static IDs will be used as disk paths.
        !/[\\%?#:<>|"*\u0000-\u001f\u007f]|[. ]$|^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(
          segment,
        ),
    )
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isAbsolutePath(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && !value.includes('\0') && path.isAbsolute(value)
  );
}

async function readSourceReceipt(site: string, receiptPath: string): Promise<unknown> {
  let bytes;
  try {
    bytes = await fs.readFile(receiptPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      throw new Error(`private source receipt is required but missing: ${receiptPath}`, {
        cause: error,
      });
    throw new Error(
      `cannot read private source receipt ${receiptPath}: ${(error as Error).message}`,
      {
        cause: error,
      },
    );
  }

  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch (error) {
    throw new Error(
      `invalid private source receipt JSON at ${receiptPath}: ${(error as Error).message}`,
      {
        cause: error,
      },
    );
  }
}

function mergeReceiptSources(
  manifest: Record<string, unknown>,
  receipt: unknown,
  site: string,
): Record<string, unknown> {
  if (!isPlainObject(receipt)) throw new Error('private source receipt must be an object');
  const rec = receipt;
  if (rec.schemaVersion !== 1) throw new Error('private source receipt schemaVersion must be 1');
  if (!isAbsolutePath(rec.output) || rec.output !== site)
    throw new Error('private source receipt output must match the resolved site path');
  if (!isAbsolutePath(rec.sourceRoot))
    throw new Error('private source receipt sourceRoot must be an absolute path');
  if (!Array.isArray(rec.decks)) throw new Error('private source receipt decks must be an array');

  const receiptDecks = new Map<string, Record<string, unknown>>();
  for (const [index, deck] of (rec.decks as unknown[]).entries()) {
    const label = `private source receipt deck ${index + 1}`;
    if (!isPlainObject(deck)) throw new Error(`${label} must be an object`);
    if (typeof deck.id !== 'string' || deck.id.length === 0)
      throw new Error(`${label} id must be a non-empty string`);
    if (receiptDecks.has(deck.id))
      throw new Error(
        `private source receipt contains duplicate deck id ${JSON.stringify(deck.id)}`,
      );
    if (typeof deck.revision !== 'string' || !/^[a-f\d]{64}$/i.test(deck.revision))
      throw new Error(`${label} revision must be a SHA-256 hex string`);
    if (!isAbsolutePath(deck.sourcePath))
      throw new Error(`${label} sourcePath must be a non-empty absolute path`);
    if (typeof deck.sourceRevision !== 'string' || !/^[a-f\d]{64}$/i.test(deck.sourceRevision))
      throw new Error(`${label} sourceRevision must be a SHA-256 hex string`);
    receiptDecks.set(deck.id, deck);
  }

  const matchedIds = new Set<string>();
  const decks = (manifest.decks as Array<Record<string, unknown>>).map((deck) => {
    if (typeof deck.id !== 'string' || deck.id.length === 0)
      throw new Error('public manifest deck id must be a non-empty string');
    if (matchedIds.has(deck.id))
      throw new Error(`public manifest contains duplicate deck id ${JSON.stringify(deck.id)}`);
    matchedIds.add(deck.id);

    const source = receiptDecks.get(deck.id);
    if (!source) throw new Error(`private source receipt is missing public deck ${deck.id}`);
    if (source.revision !== deck.revision)
      throw new Error(`private source receipt revision is stale for deck ${deck.id}`);
    return { ...deck, sourcePath: source.sourcePath as string };
  });

  if (matchedIds.size !== receiptDecks.size)
    throw new Error('private source receipt deck list does not match the public manifest');
  return { ...manifest, decks };
}

export async function readManifestSnapshot(
  site: string,
  receiptPath: string = `${path.resolve(site)}.receipt.json`,
): Promise<{ bytes: Buffer | null; manifest: Record<string, unknown> | null }> {
  const resolvedSite = path.resolve(site);
  const manifestPath = path.join(resolvedSite, 'manifest.json');
  let bytes;
  try {
    bytes = await fs.readFile(manifestPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { bytes: null, manifest: null };
    throw new Error(`cannot read public manifest ${manifestPath}: ${(error as Error).message}`, {
      cause: error,
    });
  }

  let manifest: unknown;
  try {
    manifest = JSON.parse(bytes.toString('utf8'));
  } catch (error) {
    throw new Error(
      `invalid public manifest JSON at ${manifestPath}: ${(error as Error).message}`,
      {
        cause: error,
      },
    );
  }

  if (
    !isPlainObject(manifest) ||
    manifest.schemaVersion !== 1 ||
    !Array.isArray(manifest.decks) ||
    manifest.decks.length === 0 ||
    (manifest.decks as unknown[]).some((deck) => !isPlainObject(deck))
  )
    return { bytes, manifest: validateManifest(manifest as Record<string, unknown>) };

  const manifestDecks = manifest.decks as Array<Record<string, unknown>>;
  if (Object.hasOwn(manifest, 'staticRoutes')) {
    if (manifestDecks.some((deck) => Object.hasOwn(deck, 'sourcePath')))
      throw new Error('static public manifest must keep sourcePath in its private receipt');
  } else if (manifestDecks.every((deck) => Object.hasOwn(deck, 'sourcePath'))) {
    return { bytes, manifest: validateManifest(manifest) };
  }

  if (
    typeof receiptPath !== 'string' ||
    !path.isAbsolute(receiptPath) ||
    receiptPath.includes('\0')
  )
    throw new Error('receiptPath must be an absolute path');
  const resolvedReceiptPath = path.resolve(receiptPath);
  const receipt = await readSourceReceipt(resolvedSite, resolvedReceiptPath);
  return {
    bytes,
    manifest: validateManifest(mergeReceiptSources(manifest, receipt, resolvedSite)),
  };
}

export async function readManifestIfPresent(
  site: string,
  receiptPath: string = `${path.resolve(site)}.receipt.json`,
): Promise<Record<string, unknown> | null> {
  return (await readManifestSnapshot(site, receiptPath)).manifest;
}

function isInside(parent: string, child: string): boolean {
  const relativePath = path.relative(parent, child);
  return (
    relativePath === '' ||
    (relativePath !== '..' &&
      !relativePath.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relativePath))
  );
}

export async function resolveManifestSources(
  decks: Array<{ id: string; sourcePath: string; [key: string]: unknown }>,
  legacySourceRoot: string | undefined,
  fixturesRootPath: string,
): Promise<{
  approvedRoot: string;
  sources: Array<{ id: string; sourcePath: string; source: string; [key: string]: unknown }>;
}> {
  const approvedRoot = await fs.realpath(fixturesRootPath);
  const rootInfo = await fs.stat(approvedRoot);
  if (!rootInfo.isDirectory())
    throw new Error(`approved fixtures root is not a directory: ${approvedRoot}`);

  const sources = [];
  for (const deck of decks) {
    if (typeof deck.sourcePath !== 'string' || deck.sourcePath.length === 0)
      throw new Error(`source for ${deck.id} must have a non-empty sourcePath`);
    if (!path.isAbsolute(deck.sourcePath) && !legacySourceRoot)
      throw new Error(
        `legacySourceRoot is required to resolve relative manifest sourcePath for ${deck.id}`,
      );
    const declaredSource = path.isAbsolute(deck.sourcePath)
      ? path.resolve(deck.sourcePath)
      : path.resolve(legacySourceRoot!, deck.sourcePath);
    let source;
    try {
      source = await fs.realpath(declaredSource);
    } catch (error) {
      throw new Error(
        `cannot resolve source for ${deck.id} (${declaredSource}): ${(error as Error).message}`,
        { cause: error },
      );
    }
    if (!isInside(approvedRoot, source))
      throw new Error(
        `source for ${deck.id} resolves outside the approved fixtures root: ${source}`,
      );
    const sourceInfo = await fs.stat(source);
    if (!sourceInfo.isFile()) throw new Error(`source for ${deck.id} is not a file: ${source}`);
    sources.push({ ...deck, source });
  }
  return { approvedRoot, sources };
}

export async function loadSlidevParser(dependencyRoot: string = packageRoot) {
  if (!path.isAbsolute(dependencyRoot) || dependencyRoot.includes('\0'))
    throw new Error('dependencyRoot must be an absolute path');
  return loadAdapterSlidevParser(dependencyRoot);
}

export { inspectDeckSource };

export async function assertDeckEntryExists(site: string, id: string): Promise<void> {
  try {
    await fs.access(path.join(site, ...id.split('/'), 'index.html'));
  } catch {
    await fs.access(path.join(site, 'index.html'));
  }
}

export async function assertStaticPagesExist(
  site: string,
  { id, pages }: { id: string; pages: number },
): Promise<void> {
  for (let page = 1; page <= pages; page++) {
    const entry = path.join(site, ...id.split('/'), String(page), 'index.html');
    try {
      if ((await fs.realpath(entry)) === entry && (await fs.stat(entry)).isFile()) continue;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error;
    }
    throw new Error(`missing physical index.html for ${id}/${page}/`);
  }
}

export async function checkTreeForPrivateSentinels(directory: string): Promise<void> {
  for (const item of await fs.readdir(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, item.name);
    if (item.isDirectory()) await checkTreeForPrivateSentinels(fullPath);
    else if (item.isFile()) {
      const bytes = await fs.readFile(fullPath);
      if (bytes.includes(Buffer.from('PRIVATE_NOTE_')))
        throw new Error(`private note in public artifact: ${fullPath}`);
    }
  }
}
