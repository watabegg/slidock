import type {
  CatalogCategory,
  CatalogDeck,
  JsonValue,
  PublicFrontmatter,
} from '@slidock/protocol/contracts';
import { WorkerError, type ErrorPhase } from './errors.js';
import { isRecord, isReleaseManifest, type ReleaseManifest } from './manifest.js';
import type {
  ArtifactStore,
  CatalogDraft,
  CatalogProjection,
  CatalogStore,
  HubServerOptions,
  RuntimeProfile,
} from './ports.js';
import { catalogCursor, catalogPageStart, compareStrings, isDeckId } from './catalog-store.js';
import { isCommitted, isRevision } from './publication-access.js';
import type { NativeClickMetadata } from './compiler.js';

export {
  CATALOG_STORE_BYTE_LIMIT,
  boundedCatalogPage,
  catalogPageFromRows,
  catalogPageStart,
  compareStrings,
  isDeckId,
  mergeCatalogProjection,
} from './catalog-store.js';

export const NATIVE_UNSUPPORTED_REASON = 'This deck uses features the native player cannot render.';
const MAX_PAGE_SIZE = 1000;
const CATALOG_BYTE_LIMIT = 3 * 1024 * 1024;
const encoder = new TextEncoder();
const PUBLIC_FRONTMATTER_FIELDS = [
  'title',
  'subtitle',
  'author',
  'date',
  'description',
  'tags',
] as const;
const PRIVATE_FRONTMATTER_KEY = /^(?:(?:speaker|presenter|private)[_-]?)?notes?$/i;

export interface IndexPage {
  objects: { key: string }[];
  truncated: boolean;
  cursor?: string;
}

export interface PageOptions {
  limit: number;
  cursor?: string;
}

export interface CatalogPage {
  schemaVersion: 1;
  categories: CatalogCategory[];
  decks: CatalogDeck[];
  cursor?: string;
}

export function parsePageOptions(url: URL): PageOptions {
  const rawLimit = url.searchParams.get('limit');
  const limit = rawLimit === null ? MAX_PAGE_SIZE : Number(rawLimit);
  if (
    (rawLimit !== null && !/^\d+$/u.test(rawLimit)) ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > MAX_PAGE_SIZE
  ) {
    throw new WorkerError(400, 'request', 'limit must be an integer from 1 to 1000');
  }

  const cursor = url.searchParams.get('cursor') ?? undefined;
  if (cursor !== undefined && (cursor.length === 0 || encoder.encode(cursor).length > 4096)) {
    throw new WorkerError(400, 'request', 'cursor is invalid');
  }
  return { limit, ...(cursor === undefined ? {} : { cursor }) };
}

export async function readIndexPage(
  bucket: ArtifactStore,
  options: PageOptions,
  phase: 'catalog' | 'discovery',
): Promise<IndexPage> {
  let listed: { keys: string[]; cursor?: string };
  try {
    listed = await bucket.list({
      prefix: 'index/',
      limit: options.limit,
      ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
    });
  } catch {
    throw new WorkerError(500, phase, phaseFailureMessage(phase));
  }
  if (listed.cursor === '') {
    throw new WorkerError(500, phase, phaseFailureMessage(phase));
  }
  return {
    objects: listed.keys.map((key) => ({ key })),
    truncated: listed.cursor !== undefined,
    ...(listed.cursor !== undefined ? { cursor: listed.cursor } : {}),
  };
}

export async function loadCurrentManifests(
  env: HubServerOptions,
  objects: readonly { key: string }[],
  phase: 'catalog' | 'discovery',
): Promise<ReleaseManifest[]> {
  const manifests: ReleaseManifest[] = [];
  for (let offset = 0; offset < objects.length; offset += 6) {
    const batch = await Promise.allSettled(
      objects.slice(offset, offset + 6).map(async (object) => {
        const id = idFromIndexKey(object.key);
        if (!id) return null;
        const candidate: unknown = await env.publications.current(id);
        if (candidate === null) return null;
        if (!isReleaseManifest(candidate)) {
          throw new WorkerError(500, phase, phaseFailureMessage(phase));
        }
        if (candidate.id !== id || !isRevision(candidate.revision)) {
          throw new WorkerError(500, phase, phaseFailureMessage(phase));
        }
        return (await isCommitted(env.publications, id, candidate.revision)) ? candidate : null;
      }),
    );
    for (const result of batch) {
      if (result.status === 'rejected') {
        if (result.reason instanceof WorkerError) throw result.reason;
        throw new WorkerError(500, phase, phaseFailureMessage(phase));
      }
      if (result.value) manifests.push(result.value);
    }
  }
  return manifests;
}

export async function readLegacyCatalogPage(
  env: HubServerOptions,
  url: URL,
): Promise<{ decks: ReleaseManifest[]; truncated: boolean; cursor?: string }> {
  const options = parsePageOptions(url);
  const page = await readIndexPage(env.artifacts, options, 'catalog');
  const decks = await loadCurrentManifests(env, page.objects, 'catalog');
  return {
    decks,
    truncated: page.truncated,
    ...(page.cursor === undefined ? {} : { cursor: page.cursor }),
  };
}

export async function readFromCatalog<Page>(
  env: HubServerOptions,
  phase: 'catalog' | 'discovery',
  read: (store: CatalogStore) => Promise<Page>,
): Promise<Page> {
  try {
    const store = env.catalog ?? env.publications.catalog;
    if (!store) throw new Error('Catalog store is unavailable');
    return await read(store);
  } catch {
    throw new WorkerError(500, phase, phaseFailureMessage(phase));
  }
}

export async function readCatalogPage(env: HubServerOptions, url: URL): Promise<CatalogPage> {
  const options = parsePageOptions(url);
  // Validate before crossing a provider boundary, where custom errors may lose their type.
  catalogPageStart(options);
  const page = await readFromCatalog(env, 'catalog', (store) => store.listPage(options));
  const decks: CatalogDeck[] = [];
  const categories = new Map<string, CatalogCategory>();
  // Reserve room for the response envelope and the longest continuation cursor.
  let size = 4200;
  let cursor = page.cursor;
  for (const projection of page.projections) {
    const deck = projection.thumbnailReady
      ? {
          ...projection.deck,
          thumbnail: { ...projection.deck.thumbnail, src: thumbnailSource(projection) },
        }
      : projection.deck;
    const newCategories = categoriesForDecks([deck]).filter(({ id }) => !categories.has(id));
    const extraSize = [deck, ...newCategories].reduce(
      (sum, entry) => sum + encoder.encode(JSON.stringify(entry)).length + 1,
      0,
    );
    if (size + extraSize > CATALOG_BYTE_LIMIT) {
      if (decks.length === 0)
        throw new WorkerError(500, 'catalog', 'A catalog entry exceeds the page size limit');
      cursor = catalogCursor(decks.at(-1)!.id);
      break;
    }
    size += extraSize;
    decks.push(deck);
    for (const category of newCategories) categories.set(category.id, category);
  }
  return {
    schemaVersion: 1,
    categories: [...categories.values()].sort((left, right) => compareStrings(left.id, right.id)),
    decks,
    ...(cursor === undefined ? {} : { cursor }),
  };
}

export function thumbnailSource(
  projection: Pick<CatalogProjection, 'deckId' | 'revision'>,
): string {
  return `/releases/${projection.deckId}/${projection.revision}/thumbnail.png`;
}

export function catalogProjectionForManifest(
  manifest: unknown,
  deckId: string,
  generation: string,
  profile?: RuntimeProfile,
): CatalogProjection | undefined {
  if (!isReleaseManifest(manifest) || manifest.id !== deckId || !isRevision(manifest.revision))
    return undefined;
  return {
    deckId,
    generation,
    revision: manifest.revision,
    deck: toCatalogDeck(manifest, profile),
    thumbnailReady: false,
    native: nativeCatalogMetadata(manifest.native, manifest.slides.length),
  };
}

export async function backfillCatalogPage(env: HubServerOptions, cursor?: string) {
  const store = env.publications;
  if (!store.backfillCatalog)
    throw new WorkerError(503, 'catalog', 'Catalog migration is unavailable');
  // Each row may read object storage and cross a per-deck state boundary.
  const page = await readIndexPage(env.artifacts, { limit: 10, cursor }, 'catalog');
  const indexed: { deckId: string; revision: string; thumbnailReady: boolean }[] = [];
  for (const manifest of await loadCurrentManifests(env, page.objects, 'catalog')) {
    const projection = catalogProjectionForManifest(manifest, manifest.id, '0', env.profile)!;
    const draft: CatalogDraft = {
      deckId: projection.deckId,
      revision: projection.revision,
      deck: projection.deck,
      native: projection.native,
      thumbnailReady: (await env.artifacts.head(thumbnailSource(projection).slice(1))) !== null,
    };
    if (await store.backfillCatalog(draft)) {
      indexed.push({
        deckId: draft.deckId,
        revision: draft.revision,
        thumbnailReady: draft.thumbnailReady,
      });
    }
  }
  return {
    indexed,
    scanned: page.objects.length,
    skipped: page.objects.length - indexed.length,
    cursor: page.cursor,
  };
}

export function categoriesForDecks(
  decks: readonly Pick<CatalogDeck, 'categoryPath'>[],
): CatalogCategory[] {
  const categories = new Map<string, CatalogCategory>();
  for (const deck of decks) {
    for (let count = 1; count <= deck.categoryPath.length; count += 1) {
      const path = deck.categoryPath.slice(0, count);
      const id = path.join('/');
      const name = path.at(-1);
      if (name === undefined) continue;
      categories.set(id, {
        id,
        name,
        path,
        parentId: count === 1 ? null : path.slice(0, -1).join('/'),
      });
    }
  }
  return [...categories.values()].sort((left, right) => compareStrings(left.id, right.id));
}

function toCatalogDeck(manifest: ReleaseManifest, profile?: RuntimeProfile): CatalogDeck {
  const frontmatter: PublicFrontmatter = {};
  for (const field of PUBLIC_FRONTMATTER_FIELDS) {
    const value = toPublicJson(manifest.frontmatter[field]);
    if (value !== undefined) frontmatter[field] = value;
  }

  const categoryPath = manifest.id.split('/').slice(0, -1);
  return {
    id: manifest.id,
    title: manifest.title,
    entry: `/${manifest.id}/1?revision=${manifest.revision}`,
    pages: manifest.slides.length,
    revision: manifest.revision,
    categoryPath,
    frontmatter,
    thumbnail: {
      src: '/thumbnail-placeholder.svg',
      width: 1200,
      height: 675,
    },
    runtimeVersion: nonEmpty(manifest.runtimeVersion) ?? '53.0.0',
    theme: nonEmpty(manifest.theme) ?? nonEmpty(profile?.theme) ?? '@slidev/theme-default',
    profile: nonEmpty(manifest.profileDigest) ?? nonEmpty(profile?.digest) ?? 'legacy',
  };
}

function idFromIndexKey(key: string): string | null {
  if (!key.startsWith('index/') || !key.endsWith('.json')) return null;
  const id = key.slice('index/'.length, -'.json'.length);
  return isDeckId(id) ? id : null;
}

function nonEmpty(value: string | undefined): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function phaseFailureMessage(phase: ErrorPhase): string {
  return phase === 'discovery' ? 'Deck discovery failed' : 'Catalog could not be read';
}

function toPublicJson(value: unknown, ancestors = new Set<object>()): JsonValue | undefined {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value !== 'object' || ancestors.has(value)) return undefined;
  const prototype = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null)
    return undefined;

  const branch = new Set(ancestors).add(value);
  if (Array.isArray(value)) {
    const output: JsonValue[] = [];
    for (const entry of value as unknown[]) {
      const clean = toPublicJson(entry, branch);
      if (clean !== undefined) output.push(clean);
    }
    return output;
  }

  const output: Record<string, JsonValue> = Object.create(null) as Record<string, JsonValue>;
  for (const [key, entry] of Object.entries(value)) {
    if (PRIVATE_FRONTMATTER_KEY.test(key)) continue;
    const clean = toPublicJson(entry, branch);
    if (clean !== undefined) output[key] = clean;
  }
  return output;
}

function nativeCatalogMetadata(native: unknown, pageCount: number): NativeClickMetadata {
  const clickTotals = readClickTotals(native, pageCount);
  return clickTotals === null ? { unsupportedReason: NATIVE_UNSUPPORTED_REASON } : { clickTotals };
}

function readClickTotals(native: unknown, pageCount: number): number[] | null {
  if (!isRecord(native) || 'unsupportedReason' in native || !Array.isArray(native.clickTotals)) {
    return null;
  }
  if (native.clickTotals.length !== pageCount || pageCount === 0) return null;
  const clickTotals: number[] = [];
  for (const total of native.clickTotals as unknown[]) {
    if (
      typeof total !== 'number' ||
      !Number.isSafeInteger(total) ||
      total < 0 ||
      total > 0xffff_ffff
    ) {
      return null;
    }
    clickTotals.push(total);
  }
  return clickTotals;
}
