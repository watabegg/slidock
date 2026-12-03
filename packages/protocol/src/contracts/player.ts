import { encodeDeckPath, isCanonicalBasePath } from './site.js';

export interface NativeDeck {
  id: string;
  revision: string;
  entry: string;
  clickTotals: number[];
  playback?: NativeDeckPlayback;
}

export interface NativeDeckPlayback {
  kind: 'revision-query';
  parameter: 'revision';
}

export type NativeDeckRouting = { kind: 'legacy-history' } | { kind: 'directory-index' };

export interface NativeDeckV3 extends NativeDeck {
  routing: { kind: 'directory-index' };
  playback?: never;
}

export interface PlayerDocumentV1 {
  schemaVersion: 1;
  protocolVersion: 1;
  decks: NativeDeck[];
  unsupportedDecks: Array<{ id: string; reason: string }>;
}

export interface PlayerDocumentV2 {
  schemaVersion: 2;
  protocolVersion: 1;
  decks: Array<NativeDeck & { playback: NativeDeckPlayback }>;
  unsupportedDecks: Array<{ id: string; reason: string }>;
}

export interface PlayerDocumentV3 {
  schemaVersion: 3;
  protocolVersion: 1;
  basePath: string;
  decks: NativeDeckV3[];
  unsupportedDecks: Array<{ id: string; reason: string }>;
}

export type PlayerDocument = PlayerDocumentV1 | PlayerDocumentV2 | PlayerDocumentV3;
export type ValidatedNativeDeck = NativeDeck & { routing: NativeDeckRouting };
export type ValidatedPlayerDocument = {
  schemaVersion: PlayerDocument['schemaVersion'];
  protocolVersion: 1;
  basePath: string;
  decks: ValidatedNativeDeck[];
  unsupportedDecks: Array<{ id: string; reason: string }>;
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNativeDeckId(id: unknown): id is string {
  return typeof id === 'string' && /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(id);
}

function validateDeckId(id: unknown, label: string, seenIds: Set<string>): asserts id is string {
  if (!isNativeDeckId(id))
    throw new Error(
      `${label} id must use non-empty ASCII letters, numbers, underscores, or hyphens in slash-separated segments`,
    );
  if (seenIds.has(id))
    throw new Error(`duplicate deck id ${JSON.stringify(id)} in native-player.json`);
  seenIds.add(id);
}

/** Validate the wire document and normalize routing for consumers. */
export function validatePlayerDocument(
  document: unknown,
  { expectedBasePath }: { expectedBasePath?: string } = {},
): ValidatedPlayerDocument {
  if (!isPlainObject(document)) throw new Error('native-player.json must contain a JSON object');
  const { schemaVersion } = document;
  if (schemaVersion !== 1 && schemaVersion !== 2 && schemaVersion !== 3)
    throw new Error('native-player.json schemaVersion must be 1, 2, or 3');
  if (document.protocolVersion !== 1)
    throw new Error('native-player.json protocolVersion must be 1');
  if (!Array.isArray(document.decks)) throw new Error('native-player.json decks must be an array');
  if (!Array.isArray(document.unsupportedDecks))
    throw new Error('native-player.json unsupportedDecks must be an array');

  const isStatic = schemaVersion === 3;
  if (!isStatic && ('basePath' in document || 'routing' in document))
    throw new Error('native-player.json v1 and v2 must not include basePath or routing');
  if (isStatic && ('playback' in document || 'revision-query' in document))
    throw new Error('native-player.json v3 must not include revision-query playback');
  const basePath = isStatic ? document.basePath : '/';
  if (!isCanonicalBasePath(basePath))
    throw new Error('native-player.json basePath must be canonical');
  if (expectedBasePath !== undefined) {
    if (!isCanonicalBasePath(expectedBasePath))
      throw new Error('expectedBasePath must be canonical');
    if (expectedBasePath !== basePath)
      throw new Error('native-player.json basePath does not match the selected site');
  }

  const seenIds = new Set<string>();
  const decks: ValidatedNativeDeck[] = [];
  for (const [index, deck] of document.decks.entries()) {
    const label = `deck ${index + 1}`;
    if (!isPlainObject(deck)) throw new Error(`${label} must be an object`);
    validateDeckId(deck.id, label, seenIds);
    if (typeof deck.revision !== 'string' || deck.revision.trim().length === 0)
      throw new Error(`${label} ${deck.id} revision must be a non-empty string`);
    const expectedEntry = isStatic ? `${basePath}${encodeDeckPath(deck.id)}/1/` : `/${deck.id}/1`;
    if (deck.entry !== expectedEntry)
      throw new Error(`${label} ${deck.id} entry must be exactly ${expectedEntry}`);
    if (!Array.isArray(deck.clickTotals) || deck.clickTotals.length === 0)
      throw new Error(`${label} ${deck.id} clickTotals must be a non-empty array`);
    for (const [pageIndex, total] of deck.clickTotals.entries()) {
      if (!Number.isSafeInteger(total) || (total as number) < 0 || (total as number) > 0xffff_ffff)
        throw new Error(
          `${label} ${deck.id} clickTotals[${pageIndex}] must be a safe non-negative u32 integer`,
        );
    }
    let routing: NativeDeckRouting = { kind: 'legacy-history' };
    if (isStatic) {
      if ('playback' in deck || 'revision-query' in deck)
        throw new Error(`${label} ${deck.id} v3 must not include revision-query playback`);
      if (
        !isPlainObject(deck.routing) ||
        deck.routing.kind !== 'directory-index' ||
        Object.keys(deck.routing).length !== 1
      )
        throw new Error(`${label} ${deck.id} routing must be { kind: 'directory-index' }`);
      routing = { kind: 'directory-index' };
    } else if ('routing' in deck || 'basePath' in deck) {
      throw new Error(`${label} ${deck.id} v1 and v2 must not include routing or basePath`);
    }
    const validated: ValidatedNativeDeck = {
      id: deck.id,
      revision: deck.revision,
      entry: deck.entry,
      clickTotals: [...deck.clickTotals] as number[],
      routing,
    };
    if (schemaVersion === 2) {
      if (!isPlainObject(deck.playback))
        throw new Error(`${label} ${deck.id} playback must be an object`);
      if (deck.playback.kind !== 'revision-query')
        throw new Error(`${label} ${deck.id} playback kind must be revision-query`);
      if (deck.playback.parameter !== 'revision')
        throw new Error(`${label} ${deck.id} playback parameter must be revision`);
      validated.playback = { kind: 'revision-query', parameter: 'revision' };
    }
    decks.push(validated);
  }
  if (decks.length === 0) throw new Error('native-player.json has no supported decks');

  const unsupportedDecks: ValidatedPlayerDocument['unsupportedDecks'] = [];
  for (const [index, deck] of document.unsupportedDecks.entries()) {
    const label = `unsupportedDecks[${index}]`;
    if (!isPlainObject(deck)) throw new Error(`${label} must be an object`);
    if (typeof deck.id !== 'string' || deck.id.length === 0)
      throw new Error(`${label} id must be a non-empty string`);
    if (seenIds.has(deck.id))
      throw new Error(`duplicate deck id ${JSON.stringify(deck.id)} in native-player.json`);
    seenIds.add(deck.id);
    if (typeof deck.reason !== 'string')
      throw new Error(`${label} ${deck.id} reason must be a string`);
    unsupportedDecks.push({ id: deck.id, reason: deck.reason });
  }

  return { schemaVersion, protocolVersion: 1, basePath, decks, unsupportedDecks };
}
