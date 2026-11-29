import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

function usage() {
  console.error(
    'Usage: node scripts/migrate-publication-index.mjs <hub-origin>\n' +
      'Set PUBLISH_TOKEN for authenticated requests. Pause new publications and drain in-flight jobs before migration.',
  );
}

function digest(rows) {
  const ordered = [...rows].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  return createHash('sha256')
    .update(JSON.stringify(ordered.map(([deckId, { revision }]) => [deckId, revision])))
    .digest('hex');
}

async function collect(origin, path, init, record) {
  const cursors = new Set();
  let cursor;
  do {
    const url = new URL(path, origin);
    if (cursor !== undefined) url.searchParams.set('cursor', cursor);
    const response = await fetch(url, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`${path} returned HTTP ${response.status}`);
    const page = await response.json();
    record(page);
    cursor = page.cursor;
    if (cursor !== undefined) {
      if (typeof cursor !== 'string' || cursor.length === 0 || cursors.has(cursor))
        throw new Error(`${path} returned an invalid continuation cursor`);
      cursors.add(cursor);
    }
  } while (cursor !== undefined);
}

async function migrate(origin) {
  const headers = new Headers();
  if (process.env.PUBLISH_TOKEN)
    headers.set('authorization', `Bearer ${process.env.PUBLISH_TOKEN}`);
  const expected = new Map();
  let scanned = 0;
  let skipped = 0;
  await collect(origin, '/api/publication-index', { method: 'POST', headers }, (page) => {
    scanned += page.scanned;
    skipped += page.skipped;
    for (const row of page.indexed) {
      if (expected.has(row.deckId)) throw new Error(`Duplicate migration entry: ${row.deckId}`);
      expected.set(row.deckId, row);
    }
  });

  const expectedDigest = digest(expected);
  const deadline = Date.now() + 60_000;
  while (true) {
    const observed = new Map();
    await collect(origin, '/catalog.json', {}, (page) => {
      if (page.schemaVersion !== 1) throw new Error('Unexpected catalog schema');
      for (const deck of page.decks) {
        if (observed.has(deck.id)) throw new Error(`Duplicate catalog entry: ${deck.id}`);
        observed.set(deck.id, {
          revision: deck.revision,
          thumbnailReady:
            deck.thumbnail.src === `/releases/${deck.id}/${deck.revision}/thumbnail.png`,
        });
      }
    });
    const observedDigest = digest(observed);
    const missingThumbnails = [...expected].filter(
      ([id, row]) => row.thumbnailReady && !observed.get(id)?.thumbnailReady,
    ).length;
    if (observedDigest === expectedDigest && missingThumbnails === 0) {
      console.log(
        JSON.stringify({ scanned, skipped, indexed: observed.size, digest: observedDigest }),
      );
      return;
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `Catalog verification failed: expected ${expected.size} decks (${expectedDigest}), observed ${observed.size} (${observedDigest}), ${missingThumbnails} thumbnails missing`,
      );
    }
    await delay(1000);
  }
}

const [argument, ...extra] = process.argv.slice(2);
if (argument === '--help' && extra.length === 0) {
  usage();
} else {
  try {
    if (!argument || extra.length) throw new Error('Specify one Hub origin');
    const url = new URL(argument);
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (
      (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
      url.username ||
      url.password ||
      url.href !== `${url.origin}/`
    )
      throw new Error('Use an HTTPS origin or a local HTTP origin');
    await migrate(url.origin);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
