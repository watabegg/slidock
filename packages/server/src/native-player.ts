import type { NativeDeckPlayback, PlayerDocumentV2 } from '@slidock/protocol/contracts';
import { WorkerError } from './errors.js';
import { NATIVE_UNSUPPORTED_REASON, readFromCatalog } from './catalog.js';
import type { HubServerOptions } from './ports.js';

const MAX_DISCOVERY_OBJECTS = 1000;
const REVISION_QUERY_PLAYBACK: NativeDeckPlayback = {
  kind: 'revision-query',
  parameter: 'revision',
};

export async function readNativePlayerDocument(env: HubServerOptions): Promise<PlayerDocumentV2> {
  const options = { limit: MAX_DISCOVERY_OBJECTS };
  const page = await readFromCatalog(
    env,
    'discovery',
    (store) => store.listNativePage?.(options) ?? store.listPage(options),
  );
  if (page.cursor !== undefined) {
    throw new WorkerError(503, 'discovery', 'Deck discovery exceeded the 1000 item limit');
  }
  const decks: PlayerDocumentV2['decks'] = [];
  const unsupportedDecks: PlayerDocumentV2['unsupportedDecks'] = [];
  for (const { deckId, revision, native } of page.projections) {
    if (!native || !('clickTotals' in native)) {
      unsupportedDecks.push({ id: deckId, reason: NATIVE_UNSUPPORTED_REASON });
      continue;
    }
    decks.push({
      id: deckId,
      revision,
      entry: `/${deckId}/1`,
      playback: REVISION_QUERY_PLAYBACK,
      clickTotals: native.clickTotals,
    });
  }

  return { schemaVersion: 2, protocolVersion: 1, decks, unsupportedDecks };
}
