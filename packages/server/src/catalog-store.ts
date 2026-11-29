import { WorkerError } from './errors.js';
import type { CatalogPageResult, CatalogProjection } from './ports.js';

export const CATALOG_STORE_BYTE_LIMIT = 4 * 1024 * 1024;
const CURSOR_PREFIX = 'catalog-v1.';
const DECK_ID_PATTERN = /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/u;
const encoder = new TextEncoder();

export function isDeckId(value: string): boolean {
  return DECK_ID_PATTERN.test(value);
}

export function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function catalogCursor(deckId: string): string {
  const cursor =
    CURSOR_PREFIX + btoa(deckId).replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '');
  if (cursor.length > 4096) throw new Error('Catalog cursor exceeds its size limit');
  return cursor;
}

export function catalogPageStart(options: { limit: number; cursor?: string }): string {
  if (!Number.isSafeInteger(options.limit) || options.limit < 1 || options.limit > 1000)
    throw new WorkerError(400, 'request', 'limit must be an integer from 1 to 1000');
  if (options.cursor === undefined) return '';
  try {
    const cursor = options.cursor;
    if (
      encoder.encode(cursor).length > 4096 ||
      !cursor.startsWith(CURSOR_PREFIX) ||
      !/^[A-Za-z0-9_-]+$/u.test(cursor.slice(CURSOR_PREFIX.length))
    )
      throw new Error('Invalid cursor');
    const id = atob(cursor.slice(CURSOR_PREFIX.length).replace(/-/gu, '+').replace(/_/gu, '/'));
    if (!isDeckId(id) || catalogCursor(id) !== cursor) throw new Error('Invalid cursor');
    return id;
  } catch {
    throw new WorkerError(400, 'request', 'cursor is invalid');
  }
}

export function catalogPageFromRows<Projection extends { deckId: string }>(
  rows: Projection[],
  limit: number,
  truncated = false,
): CatalogPageResult<Projection> {
  const projections = rows.slice(0, limit);
  return {
    projections,
    ...(truncated || rows.length > limit
      ? { cursor: catalogCursor(projections.at(-1)!.deckId) }
      : {}),
  };
}

export function boundedCatalogPage<Row>(
  rows: Iterable<Row>,
  limit: number,
  size: (row: Row) => number,
  project: (row: Row) => CatalogProjection,
): CatalogPageResult<CatalogProjection> {
  let bytes = 0;
  const projections: CatalogProjection[] = [];
  for (const row of rows) {
    bytes += size(row);
    if (
      projections.length === limit ||
      (projections.length > 0 && bytes > CATALOG_STORE_BYTE_LIMIT)
    )
      return catalogPageFromRows(projections, limit, true);
    projections.push(project(row));
  }
  return { projections };
}

/** Compare decimal generation strings without narrowing provider bigint values to Number. */
export function mergeCatalogProjection(
  previous: CatalogProjection | undefined,
  next: CatalogProjection,
): CatalogProjection {
  if (!previous) return next;
  const previousGeneration = BigInt(previous.generation);
  const nextGeneration = BigInt(next.generation);
  if (nextGeneration < previousGeneration) return previous;
  if (nextGeneration > previousGeneration) return next;
  if (next.revision !== previous.revision) return previous;
  return previous.thumbnailReady && !next.thumbnailReady ? { ...next, thumbnailReady: true } : next;
}
