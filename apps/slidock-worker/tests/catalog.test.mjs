import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryPublicationStore } from '@slidock/adapter-node';
import { readCatalogPage, readLegacyCatalogPage } from '@slidock/server/catalog';
import { readNativePlayerDocument } from '@slidock/server/native-player';
import { createMemoryBucket, createMemoryEnv, releaseManifest } from './support/memory-r2.mjs';

function options(bucket) {
  const env = createMemoryEnv({ bucket });
  const publications = createMemoryPublicationStore();
  return { ...env, publications, catalog: publications.catalog };
}

async function commit(env, manifest) {
  assert.equal(
    await env.publications.commit(manifest.id, await env.publications.begin(manifest.id), manifest),
    true,
  );
}

function indexDeck(bucket, manifest) {
  bucket.values.set(`index/${manifest.id}.json`, JSON.stringify({ id: manifest.id }));
}

test('catalog pagination returns public fields, current revisions, and a placeholder thumbnail', async () => {
  const bucket = createMemoryBucket({ pageSize: 1 });
  const env = options(bucket);
  const first = releaseManifest({
    id: 'group/alpha',
    frontmatter: {
      title: 'Alpha',
      description: 'Public description',
      author: { name: 'A', notes: 'private nested note' },
      notes: 'private note',
      hidden: 'not allowlisted',
    },
  });
  const second = releaseManifest({ id: 'group/beta', revision: 'b'.repeat(64) });
  await commit(env, first);
  await commit(env, second);
  indexDeck(bucket, first);
  indexDeck(bucket, second);

  const page1 = await readCatalogPage(env, new URL('https://hub.test/catalog.json?limit=1'));
  assert.equal(page1.schemaVersion, 1);
  assert.equal(page1.decks.length, 1);
  assert.equal(page1.decks[0].id, first.id);
  assert.equal(page1.decks[0].entry, `/${first.id}/1?revision=${first.revision}`);
  assert.deepEqual(page1.decks[0].categoryPath, ['group']);
  assert.deepEqual(page1.categories, [
    { id: 'group', name: 'group', path: ['group'], parentId: null },
  ]);
  assert.equal(page1.decks[0].thumbnail.src, '/thumbnail-placeholder.svg');
  assert.deepEqual(page1.decks[0].frontmatter, {
    title: 'Alpha',
    description: 'Public description',
    author: { name: 'A' },
  });
  assert.match(page1.cursor, /^catalog-v1\./u);
  assert.ok(Buffer.byteLength(page1.cursor) <= 4096);

  const page2 = await readCatalogPage(
    env,
    new URL(`https://hub.test/catalog.json?limit=1&cursor=${page1.cursor}`),
  );
  assert.equal(page2.decks[0].id, second.id);
  assert.equal(page2.cursor, undefined);

  const legacy = await readLegacyCatalogPage(env, new URL('https://hub.test/api/catalog?limit=1'));
  assert.equal(legacy.decks.length, 1);
  assert.equal(legacy.truncated, true);
  assert.equal(legacy.cursor, '1');
});

test('native player reads playback metadata from the catalog projection', async () => {
  const bucket = createMemoryBucket({ pageSize: 1 });
  const env = options(bucket);
  const supported = releaseManifest({
    id: 'group/native',
    revision: 'c'.repeat(64),
    native: { clickTotals: [2] },
  });
  const unsupported = releaseManifest({
    id: 'legacy/deck',
    revision: 'd'.repeat(64),
    native: undefined,
  });
  const explicitlyUnsupported = releaseManifest({
    id: 'other/dynamic',
    revision: 'e'.repeat(64),
    native: { unsupportedReason: 'PRIVATE source and notes must not be copied' },
  });
  for (const manifest of [supported, unsupported, explicitlyUnsupported]) {
    await commit(env, manifest);
    indexDeck(bucket, manifest);
  }

  const document = await readNativePlayerDocument(env);
  assert.deepEqual(document, {
    schemaVersion: 2,
    protocolVersion: 1,
    decks: [
      {
        id: supported.id,
        revision: supported.revision,
        entry: `/${supported.id}/1`,
        playback: { kind: 'revision-query', parameter: 'revision' },
        clickTotals: [2],
      },
    ],
    unsupportedDecks: [
      { id: unsupported.id, reason: 'This deck uses features the native player cannot render.' },
      {
        id: explicitlyUnsupported.id,
        reason: 'This deck uses features the native player cannot render.',
      },
    ],
  });
});

test('1000 rows use one projection read and no artifact or per-deck state reads', async () => {
  const env = options(createMemoryBucket());
  for (let i = 0; i < 1000; i++) {
    await commit(env, releaseManifest({ id: `category/deck-${String(i).padStart(4, '0')}` }));
  }
  const noRead = async () => assert.fail('A catalog read reached per-deck state or artifacts');
  env.artifacts = { get: noRead, head: noRead, list: noRead };
  env.publications.current = noRead;
  env.publications.hasCommittedRevision = noRead;
  let reads = 0;
  let nativeReads = 0;
  const { listPage, listNativePage } = env.catalog;
  env.catalog = {
    async listPage(args) {
      reads++;
      return listPage(args);
    },
    async listNativePage(args) {
      nativeReads++;
      return listNativePage(args);
    },
  };
  const page = await readCatalogPage(env, new URL('https://hub.test/catalog.json'));
  assert.equal(page.decks.length, 1000);
  assert.equal(page.cursor, undefined);
  assert.equal(reads, 1);
  assert.equal((await readNativePlayerDocument(env)).decks.length, 1000);
  assert.equal(reads, 1);
  assert.equal(nativeReads, 1);

  await commit(env, releaseManifest({ id: 'category/one-more' }));
  await assert.rejects(
    readNativePlayerDocument(env),
    (error) => error.status === 503 && error.phase === 'discovery',
  );
});

test('UTF-8 page budget uses the last returned id and keeps native metadata independently pageable', async () => {
  const env = options(createMemoryBucket());
  const expected = [];
  for (let i = 0; i < 20; i++) {
    const id = `Unicode/deck-${String(i).padStart(2, '0')}`;
    await commit(env, releaseManifest({ id, frontmatter: { description: 'あ'.repeat(140_000) } }));
    expected.push(id);
  }
  const observed = [];
  const url = new URL('https://hub.test/catalog.json');
  let cursor;
  do {
    const page = await readCatalogPage(env, url);
    assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 3 * 1024 * 1024);
    observed.push(...page.decks.map(({ id }) => id));
    cursor = page.cursor;
    if (cursor !== undefined) {
      assert.ok(Buffer.byteLength(cursor) <= 4096);
      url.searchParams.set('cursor', cursor);
    }
  } while (cursor !== undefined);
  assert.deepEqual(observed, expected);
  assert.equal((await readNativePlayerDocument(env)).decks.length, 20);

  const oversize = options(createMemoryBucket());
  await commit(
    oversize,
    releaseManifest({ id: 'oversize', frontmatter: { description: '😺'.repeat(800_000) } }),
  );
  await assert.rejects(
    readCatalogPage(oversize, new URL('https://hub.test/catalog.json')),
    (error) => error.status === 500 && error.phase === 'catalog',
  );
});

test('catalog rejects stale formats, oversized cursors and out-of-bounds limits before storage', async () => {
  const env = options(createMemoryBucket());
  env.catalog.listPage = async () => assert.fail('Invalid query reached catalog storage');
  for (const query of [
    'limit=0',
    'limit=1001',
    'limit=1.0',
    'cursor=',
    'cursor=1',
    'cursor=' + 'あ'.repeat(1400),
  ]) {
    const url = new URL('https://hub.test/catalog.json?' + query);
    await assert.rejects(
      readCatalogPage(env, url),
      (error) => error.status === 400 && error.phase === 'request',
    );
  }
});

test('legacy catalog keeps provider pagination and refuses a missing continuation cursor', async () => {
  const env = options({
    async list() {
      return { objects: [], truncated: true };
    },
  });
  await assert.rejects(
    readLegacyCatalogPage(env, new URL('https://hub.test/api/catalog')),
    (error) => error.status === 500 && error.phase === 'catalog',
  );
});
