import type {
  CatalogListOptions,
  CatalogProjection,
  CatalogStore,
  PublicationStore,
} from '@slidock/server';
import {
  boundedCatalogPage,
  catalogPageFromRows,
  catalogPageStart,
  catalogProjectionForManifest,
  compareStrings,
  mergeCatalogProjection,
} from '@slidock/server/catalog';

type MemoryPublicationDeckState = {
  generation: bigint;
  current: unknown | null;
  revisions: Map<string, boolean>;
};

type MemoryPublicationState = {
  decks: Map<string, MemoryPublicationDeckState>;
  projections: Map<string, CatalogProjection>;
};

export function newMemoryPublicationDeck(): MemoryPublicationDeckState {
  return { generation: 0n, current: null, revisions: new Map() };
}

function upsertProjection(
  projections: Map<string, CatalogProjection>,
  projection: CatalogProjection,
) {
  projections.set(
    projection.deckId,
    mergeCatalogProjection(projections.get(projection.deckId), projection),
  );
}

/** Called inside the same synchronous operation that changes the job result. */
export function commitMemoryPublication(
  state: MemoryPublicationState,
  deck: MemoryPublicationDeckState,
  deckId: string,
  token: string,
  manifest: unknown,
): boolean {
  const current = structuredClone(manifest);
  const projection = catalogProjectionForManifest(current, deckId, token);
  const previous = state.projections.get(deckId);
  if (projection && previous?.generation === token && previous.revision !== projection.revision)
    return false;

  if (projection) {
    projection.thumbnailReady = deck.revisions.get(projection.revision) ?? false;
    deck.revisions.set(projection.revision, projection.thumbnailReady);
    upsertProjection(state.projections, projection);
  } else {
    state.projections.delete(deckId);
  }
  deck.current = current;
  return true;
}

/** Shared implementation for the standalone and paired in-memory publication stores. */
export function createMemoryPublicationStoreWithState(
  state: MemoryPublicationState,
  onBegin?: (deckId: string, generation: bigint, now: string) => void,
): PublicationStore {
  return {
    catalog: createMemoryCatalogStore(state.projections),
    async begin(deckId) {
      const deck = state.decks.get(deckId) ?? newMemoryPublicationDeck();
      deck.generation += 1n;
      state.decks.set(deckId, deck);
      onBegin?.(deckId, deck.generation, new Date().toISOString());
      return deck.generation.toString();
    },
    async current(deckId) {
      const value = state.decks.get(deckId)?.current ?? null;
      return value === null ? null : structuredClone(value);
    },
    async hasCommittedRevision(deckId, revision) {
      return state.decks.get(deckId)?.revisions.has(revision) ?? false;
    },
    async commit(deckId, token, manifest) {
      const deck = state.decks.get(deckId);
      if (!deck || token !== String(deck.generation)) return false;
      return commitMemoryPublication(state, deck, deckId, token, manifest);
    },
    async markThumbnailReady(deckId, revision) {
      const deck = state.decks.get(deckId);
      if (!deck?.revisions.has(revision)) return;
      deck.revisions.set(revision, true);
      const current = state.projections.get(deckId);
      if (current?.revision === revision && !current.thumbnailReady)
        upsertProjection(state.projections, { ...current, thumbnailReady: true });
    },
    async backfillCatalog(draft) {
      const deck = state.decks.get(draft.deckId);
      const current = state.projections.get(draft.deckId);
      if (!deck || current?.revision !== draft.revision) return false;
      const thumbnailReady = draft.thumbnailReady || current.thumbnailReady;
      deck.revisions.set(draft.revision, thumbnailReady);
      upsertProjection(state.projections, {
        ...structuredClone(draft),
        generation: current.generation,
        thumbnailReady,
      });
      return true;
    },
  };
}

export function createMemoryPublicationStore(): PublicationStore {
  return createMemoryPublicationStoreWithState({ decks: new Map(), projections: new Map() });
}

export function createMemoryCatalogStore(
  projections = new Map<string, CatalogProjection>(),
): CatalogStore {
  const encoder = new TextEncoder();
  function nextRows(options: CatalogListOptions) {
    const start = catalogPageStart(options);
    return [...projections.values()]
      .filter(({ deckId }) => deckId > start)
      .sort((left, right) => compareStrings(left.deckId, right.deckId))
      .slice(0, options.limit + 1);
  }

  return {
    async upsert(projection) {
      upsertProjection(projections, structuredClone(projection));
    },
    async listPage(options) {
      return boundedCatalogPage(
        nextRows(options),
        options.limit,
        (row) => encoder.encode(JSON.stringify(row)).length,
        (row) => structuredClone(row),
      );
    },
    async listNativePage(options) {
      return catalogPageFromRows(
        nextRows(options).map(({ deckId, revision, native }) => ({
          deckId,
          revision,
          native: structuredClone(native),
        })),
        options.limit,
      );
    },
  };
}
