import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { catalogProjectionForManifest } from '@slidock/server/catalog';
import { Pool } from 'pg';
import test from 'node:test';
import {
  createPostgresPublicationStore,
  initializePostgresPublicationStore,
  initializePostgresPublicationJobStore,
  POSTGRES_PUBLICATIONS_SCHEMA,
  POSTGRES_PUBLICATION_JOBS_SCHEMA,
} from '../dist/index.js';

const connectionString = process.env.HUB_TEST_DATABASE_URL;
const databaseTest = connectionString ? test : test.skip;

databaseTest(
  'PostgreSQL begin is latest-wins under pooled concurrency and current survives begin',
  async () => {
    const pool = new Pool({ connectionString, max: 12 });
    const otherPool = new Pool({ connectionString, max: 2 });
    const suffix = randomUUID();
    const deck = `portable-test-${suffix}`;
    const otherDeck = `${deck}-other`;
    try {
      await initializePostgresPublicationStore(pool);
      const store = createPostgresPublicationStore({ pool });
      const storeFromReconnectedPool = createPostgresPublicationStore({ pool: otherPool });
      const first = await store.begin(deck);
      const original = { revision: 'previous', fields: ['whole', 'manifest'] };
      assert.equal(await store.commit(deck, first, original), true);
      assert.deepEqual(await store.current(deck), original);

      const tokens = await Promise.all(
        Array.from({ length: 24 }, (_, index) =>
          (index % 2 ? store : storeFromReconnectedPool).begin(deck),
        ),
      );
      const latest = tokens.reduce((left, right) => (BigInt(left) > BigInt(right) ? left : right));
      assert.equal(new Set(tokens).size, tokens.length);
      assert.deepEqual(
        await store.current(deck),
        original,
        'begin leaves the previously published manifest intact',
      );
      assert.equal(await store.commit(deck, tokens[0], { revision: 'stale' }), false);
      assert.equal(
        await store.commit(deck, latest, { revision: 'latest', nested: { retained: true } }),
        true,
      );
      assert.equal(
        await store.commit(deck, latest, { revision: 'latest-repeat' }),
        true,
        'same latest token may retry',
      );
      assert.equal(await store.commit(deck, 'not-a-token', {}), false);
      assert.equal(await store.commit(deck, '-1', {}), false);
      assert.equal(await store.commit(deck, '9223372036854775808', {}), false);
      assert.deepEqual(await storeFromReconnectedPool.current(deck), { revision: 'latest-repeat' });

      const otherToken = await store.begin(otherDeck);
      assert.notEqual(await store.commit(otherDeck, otherToken, { deck: 'other' }), false);
      assert.deepEqual(await store.current(deck), { revision: 'latest-repeat' });
      assert.deepEqual(await store.current(otherDeck), { deck: 'other' });
      assert.equal(await store.current(`${deck}-missing`), null);
    } finally {
      await pool.query('DELETE FROM hub_publications WHERE deck_id = ANY($1::text[])', [
        [deck, otherDeck],
      ]);
      await Promise.all([pool.end(), otherPool.end()]);
    }
  },
  {
    skip: connectionString
      ? false
      : 'Set HUB_TEST_DATABASE_URL to run PostgreSQL concurrency and persistence checks',
    timeout: 30_000,
  },
);

function manifest(deckId, revision) {
  const prefix = `/releases/${deckId}/${revision}`;
  return {
    id: deckId,
    revision,
    title: 'Deck',
    frontmatter: {},
    warnings: [],
    slides: [{ no: 1, frontmatter: {}, module: `${prefix}/1.js`, css: `${prefix}/1.css` }],
    entry: `/${deckId}/1?revision=${revision}`,
    native: { clickTotals: [0] },
  };
}

async function withIsolatedSchema(run) {
  const admin = new Pool({ connectionString });
  const schema = `publication_index_${randomUUID().replaceAll('-', '')}`;
  const pool = new Pool({ connectionString, options: `-c search_path=${schema}` });
  try {
    await admin.query(`CREATE SCHEMA ${schema}`);
    await run(pool);
  } finally {
    await pool.end();
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  }
}

databaseTest(
  'PostgreSQL migration proves only current and surviving publication results',
  async () => {
    await withIsolatedSchema(async (pool) => {
      await pool.query(POSTGRES_PUBLICATIONS_SCHEMA);
      await pool.query(POSTGRES_PUBLICATION_JOBS_SCHEMA);
      const older = 'a'.repeat(64);
      const current = 'b'.repeat(64);
      const orphan = 'c'.repeat(64);
      const childOnly = 'd'.repeat(64);
      const deckId = 'legacy/deck';
      const markerOnly = 'legacy/orphan';
      await pool.query(
        'INSERT INTO hub_publications (deck_id, generation, current_manifest) VALUES ($1, 9, $2), ($3, 1, NULL)',
        [deckId, JSON.stringify(manifest(deckId, current)), markerOnly],
      );
      await pool.query(
        `INSERT INTO hub_publication_jobs (
        deck_id, job_id, kind, request_hash, generation, profile_digest, compiler_contract_version,
        thumbnail_mode, view_token_hash, view_expires_at, status, phase, stages, result, created_at, updated_at
      ) VALUES
        ($1, $2, 'publication', 'a', 1, 'profile', 'contract', 'auto', 'hash', NOW(), 'succeeded', 'thumbnail', '[]', $3, NOW(), NOW()),
        ($1, $4, 'thumbnail', 'b', 1, 'profile', 'contract', 'auto', 'hash', NOW(), 'succeeded', 'thumbnail', '[]', $5, NOW(), NOW())`,
        [
          deckId,
          randomUUID(),
          JSON.stringify({ revision: older, thumbnail: 'ready' }),
          randomUUID(),
          JSON.stringify({ revision: childOnly, thumbnail: 'ready' }),
        ],
      );
      for (const name of ['005-publication-revisions.sql', '006-catalog-index.sql']) {
        const sql = await readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8');
        await pool.query(sql);
        await pool.query(sql);
      }
      await initializePostgresPublicationJobStore(pool);
      const store = createPostgresPublicationStore({ pool });
      assert.deepEqual((await store.catalog.listPage({ limit: 10 })).projections, []);
      for (const [id, revision, proven] of [
        [deckId, current, true],
        [deckId, older, true],
        [deckId, childOnly, false],
        [deckId, orphan, false],
        [markerOnly, current, false],
      ]) {
        assert.equal(await store.hasCommittedRevision(id, revision), proven, `${id} ${revision}`);
      }
      const currentDraft = catalogProjectionForManifest(manifest(deckId, current), deckId, '0');
      for (let i = 0; i < 2; i++) {
        assert.equal(
          await store.backfillCatalog({ ...currentDraft, thumbnailReady: i === 0 }),
          true,
        );
      }
      const row = (await store.catalog.listPage({ limit: 10 })).projections[0];
      assert.equal(row.generation, '0');
      assert.equal(row.revision, current);
      assert.equal(row.thumbnailReady, true);
      assert.equal(await store.backfillCatalog({ ...currentDraft, revision: older }), false);
    });
  },
);

databaseTest(
  'PostgreSQL rolls back proof and catalog with a failing current write and fences late updates',
  async () => {
    await withIsolatedSchema(async (pool) => {
      await initializePostgresPublicationStore(pool);
      const store = createPostgresPublicationStore({ pool });
      const deck = 'group/deck';
      const first = manifest(deck, 'a'.repeat(64));
      const next = manifest(deck, 'b'.repeat(64));
      const fails = manifest(deck, 'c'.repeat(64));
      const token1 = await store.begin(deck);
      assert.equal(await store.commit(deck, token1, first), true);
      const token2 = await store.begin(deck);
      assert.equal(await store.commit(deck, token1, fails), false);
      assert.equal(await store.commit(deck, token2, next), true);
      await store.markThumbnailReady(deck, first.revision);
      assert.equal(
        (await store.catalog.listPage({ limit: 1 })).projections[0].thumbnailReady,
        false,
      );
      await store.markThumbnailReady(deck, next.revision);
      await store.catalog.upsert(catalogProjectionForManifest(first, deck, token1));
      await store.catalog.upsert(catalogProjectionForManifest(next, deck, token2));
      const projected = (await store.catalog.listPage({ limit: 1 })).projections[0];
      assert.equal(projected.revision, next.revision);
      assert.equal(projected.thumbnailReady, true);
      assert.deepEqual((await store.catalog.listNativePage({ limit: 1 })).projections, [
        { deckId: deck, revision: next.revision, native: { clickTotals: [0] } },
      ]);

      await pool.query(`ALTER TABLE hub_publications ADD CONSTRAINT test_commit_write
      CHECK ((current_manifest ->> 'revision') <> '${fails.revision}')`);
      const token3 = await store.begin(deck);
      await assert.rejects(store.commit(deck, token3, fails), /test_commit_write/u);
      assert.equal(await store.hasCommittedRevision(deck, fails.revision), false);
      assert.equal(await store.hasCommittedRevision(deck, first.revision), true);
      assert.deepEqual(await store.current(deck), next);
      assert.deepEqual((await store.catalog.listPage({ limit: 1 })).projections, [projected]);
    });
  },
);
