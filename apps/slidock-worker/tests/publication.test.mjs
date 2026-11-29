import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import {
  createDurableObjectCatalogStore,
  createDurableObjectPublicationJobStore,
} from '@slidock/adapter-cloudflare';
import { catalogProjectionForManifest } from '@slidock/server/catalog';
import { publishDeck } from '@slidock/server/publish';
import { createMemoryBucket, createMemoryEnv, releaseManifest } from './support/memory-r2.mjs';

const markdown = '# Publication test';

function pngHeader() {
  const bytes = Buffer.alloc(33);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(bytes);
  bytes.writeUInt32BE(13, 8);
  bytes.write('IHDR', 12);
  bytes.writeUInt32BE(1200, 16);
  bytes.writeUInt32BE(675, 20);
  return bytes;
}

function compileResult(input) {
  return {
    title: input.markdown.slice(2),
    frontmatter: {},
    slides: [{ no: 1, frontmatter: {}, code: 'export default {}', css: '' }],
    warnings: [],
    native: { clickTotals: [0] },
  };
}

test('an index marker failure cannot advance the current Durable Object revision', async () => {
  const bucket = createMemoryBucket({ failPut: (key) => key.startsWith('index/') });
  const current = new Map([['deck', { revision: 'a'.repeat(64), title: 'previous' }]]);
  const env = createMemoryEnv({ bucket, current });

  await assert.rejects(
    publishDeck(env, 'deck', { markdown }, async (input) => compileResult(input)),
    (error) => error.status === 500 && error.phase === 'storage',
  );
  assert.equal(current.get('deck').title, 'previous');
  assert.equal(env.VERSIONS.calls.filter((call) => call.kind === 'commit').length, 0);
  assert.ok([...bucket.values.keys()].some((key) => key.endsWith('/manifest.json')));
});

test('an artifact write failure leaves no release manifest, index marker, or current revision', async () => {
  const bucket = createMemoryBucket({ failPut: (key) => key.endsWith('/1.js') });
  const env = createMemoryEnv({ bucket });

  await assert.rejects(
    publishDeck(env, 'deck', { markdown }, async (input) => compileResult(input)),
    (error) => error.status === 500 && error.phase === 'storage',
  );
  assert.equal(
    [...bucket.values.keys()].some((key) => key.endsWith('/manifest.json')),
    false,
  );
  assert.equal(
    [...bucket.values.keys()].some((key) => key.startsWith('index/')),
    false,
  );
  assert.equal(env.VERSIONS.calls.filter((call) => call.kind === 'commit').length, 0);
  assert.equal(env.current.has('deck'), false);
});

test('a slow earlier publication cannot replace the latest generation', async () => {
  const bucket = createMemoryBucket();
  const env = createMemoryEnv({ bucket });
  let markOlderStarted;
  let releaseOlder;
  const olderStarted = new Promise((resolve) => {
    markOlderStarted = resolve;
  });
  const olderGate = new Promise((resolve) => {
    releaseOlder = resolve;
  });
  const compile = async (input) => {
    if (input.markdown === '# Older') {
      markOlderStarted();
      await olderGate;
    }
    return compileResult(input);
  };

  const olderPublication = publishDeck(env, 'deck', { markdown: '# Older' }, compile);
  await olderStarted;
  const latest = await publishDeck(env, 'deck', { markdown: '# Latest' }, compile);
  releaseOlder();
  const older = await olderPublication;

  assert.equal(latest.published, true);
  assert.equal(older.published, false);
  assert.equal(env.current.get('deck').title, 'Latest');
  assert.deepEqual(
    env.VERSIONS.calls.filter((call) => call.kind === 'commit').map((call) => call.generation),
    [2, 1],
  );
});

const workerDirectory = fileURLToPath(new URL('../', import.meta.url));

async function workerFixture() {
  const built = await build({
    stdin: {
      resolveDir: workerDirectory,
      contents: `
        import worker from './src/worker.ts';
        import { DeckVersions as Versions } from './src/versions.ts';
        import { CatalogIndex as Index } from './src/catalog-index.ts';

        export class CatalogIndex extends Index {
          async upsert(projection) {
            if (this.env.FAIL_CATALOG_DELIVERY === 'yes') throw new Error('Test catalog outage');
            await super.upsert(projection);
          }
        }
        export class DeckVersions extends Versions {
          pendingCatalog() {
            return this.ctx.storage.sql.exec(
              'SELECT delivery_id, retry_at FROM catalog_delivery WHERE id = 1'
            ).toArray()[0];
          }
          async seedLegacy(current, jobs) {
            for (const job of jobs) await super.jobsSubmit(JSON.stringify(job));
            await this.ctx.storage.transaction(async (txn) => {
              const sql = this.ctx.storage.sql;
              sql.exec("UPDATE jobs SET status = 'succeeded', phase = 'thumbnail'");
              sql.exec('UPDATE state SET current = ? WHERE id = 1', JSON.stringify(current));
              sql.exec('DROP TABLE committed_revisions');
              sql.exec('DROP TABLE catalog_delivery');
              sql.exec('UPDATE schema_version SET version = 4 WHERE id = 1');
              await txn.deleteAlarm();
            });
          }
        }
        export default worker;
      `,
    },
    write: false,
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    external: ['cloudflare:workers', 'node:*'],
  });
  return built.outputFiles[0].text;
}

function startWorkerd(script, statePath, failDelivery = false) {
  const options = convertV4MiniflareOptions({
    name: 'slidock-publication-index-test',
    modules: true,
    script,
    compatibilityDate: '2026-10-09',
    compatibilityFlags: ['nodejs_compat'],
    r2Buckets: ['FILES'],
    durableObjects: {
      VERSIONS: { className: 'DeckVersions', useSQLite: true },
      CATALOG: { className: 'CatalogIndex', useSQLite: true },
    },
    bindings: {
      PROFILE_DIGEST: 'test-profile',
      LOCAL_MUTATIONS: 'true',
      FAIL_CATALOG_DELIVERY: failDelivery ? 'yes' : 'no',
    },
    serviceBindings: {
      STATIC: () =>
        new Response('<html><head></head></html>', { headers: { 'content-type': 'text/html' } }),
    },
    cf: false,
  });
  options.resourcePersistencePath = statePath;
  options.telemetry = { enabled: false };
  return new Miniflare(options);
}

async function eventually(observe, predicate) {
  const deadline = Date.now() + 15_000;
  do {
    const value = await observe();
    if (predicate(value)) return value;
    await delay(50);
  } while (Date.now() < deadline);
  assert.fail('Durable catalog delivery did not converge');
}

function futureJob(deckId, kind = 'publication', revision) {
  const date = new Date(Date.now() + 120_000).toISOString();
  return {
    snapshot: {
      id: randomUUID(),
      kind,
      deckId,
      status: 'queued',
      phase: 'runtime',
      version: 1,
      attempt: 0,
      createdAt: date,
      updatedAt: date,
      nextRunAt: date,
      stages: [],
      ...(revision
        ? { result: { revision, thumbnail: 'ready', entry: '/', pages: 1, cached: false } }
        : {}),
    },
    requestHash: 'hash',
    profileDigest: 'test-profile',
    compilerContractVersion: 'native-click-metadata-v1',
    thumbnail: 'none',
    viewTokenHash: 'test',
    viewExpiresAt: date,
  };
}

test(
  'workerd fences catalog deliveries and retries an unacknowledged outbox after restart',
  { timeout: 30_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'slidock-catalog-do-'));
    const script = await workerFixture();
    const deckId = 'workerd/catalog';
    const older = releaseManifest({ id: deckId });
    const latest = releaseManifest({ id: deckId, revision: 'b'.repeat(64) });
    let mf = startWorkerd(script, directory, true);
    try {
      await mf.ready;
      const versions = (await mf.getDurableObjectNamespace('VERSIONS')).getByName(deckId);
      const bucket = await mf.getR2Bucket('FILES');
      for (const manifest of [older, latest]) {
        await bucket.put(
          `releases/${deckId}/${manifest.revision}/manifest.json`,
          JSON.stringify(manifest),
        );
      }
      const a = await versions.begin(deckId);
      assert.equal(await versions.commit(a, older, deckId), true);

      const jobs = createDurableObjectPublicationJobStore(
        await mf.getDurableObjectNamespace('VERSIONS'),
      );
      const job = futureJob(deckId);
      assert.equal((await jobs.submit(job)).outcome, 'accepted');
      const now = job.snapshot.createdAt;
      const leaseToken = randomUUID();
      assert.ok(
        await jobs.claim({
          deckId,
          now,
          leaseToken,
          leaseUntil: new Date(Date.parse(now) + 60_000).toISOString(),
        }),
      );
      const result = {
        revision: latest.revision,
        entry: latest.entry,
        pages: 1,
        cached: false,
        thumbnail: 'skipped',
      };
      assert.equal(
        await jobs.commitPublication(
          { deckId, jobId: job.snapshot.id, now, leaseToken },
          latest,
          result,
          [],
        ),
        'published',
      );
      assert.deepEqual(
        (await jobs.get({ deckId, jobId: job.snapshot.id })).snapshot.result,
        result,
      );
      assert.equal(await versions.commit(a, older, deckId), false);
      assert.equal(await versions.hasCommittedRevision(deckId, older.revision), true);
      assert.equal(await versions.hasCommittedRevision(deckId, latest.revision), true);
      assert.equal(await versions.hasCommittedRevision(deckId, 'c'.repeat(64)), false);
      await eventually(
        () => versions.pendingCatalog(),
        (row) => row?.delivery_id && row.retry_at > Date.now(),
      );

      const catalogUrl = 'http://localhost/catalog.json';
      assert.deepEqual((await (await mf.dispatchFetch(catalogUrl)).json()).decks, []);
      const pinned = await mf.dispatchFetch(
        `http://localhost/api/decks/${deckId}?revision=${older.revision}`,
      );
      assert.equal(pinned.status, 200);

      await mf.dispose();
      mf = startWorkerd(script, directory);
      await mf.ready;
      const catalog = createDurableObjectCatalogStore(
        await mf.getDurableObjectNamespace('CATALOG'),
      );
      const current = await eventually(
        () => catalog.listPage({ limit: 10 }),
        (page) => page.projections.length === 1,
      );
      assert.equal(current.projections[0].revision, latest.revision);
      assert.equal(current.projections[0].thumbnailReady, false);

      const thumb = await mf.dispatchFetch(`http://localhost/api/thumbnail/${deckId}`, {
        method: 'PUT',
        body: pngHeader(),
      });
      assert.equal(thumb.status, 200, await thumb.text());
      await eventually(
        () => catalog.listPage({ limit: 10 }),
        (page) => page.projections[0].thumbnailReady,
      );
      await catalog.upsert(current.projections[0]);
      await catalog.upsert(catalogProjectionForManifest(older, deckId, '1'));
      const projected = (await catalog.listPage({ limit: 10 })).projections[0];
      assert.equal(projected.revision, latest.revision);
      assert.equal(projected.thumbnailReady, true);
      assert.equal(
        (await (await mf.dispatchFetch('http://localhost/native-player.json')).json()).decks[0].id,
        deckId,
      );
      assert.match(
        (await (await mf.dispatchFetch(catalogUrl)).json()).decks[0].thumbnail.src,
        /thumbnail\.png$/u,
      );
      const restarted = (await mf.getDurableObjectNamespace('VERSIONS')).getByName(deckId);
      await eventually(
        () => restarted.pendingCatalog(),
        (row) => row?.delivery_id === null,
      );
    } finally {
      await mf.dispose();
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test(
  'workerd migrates only current and surviving publication-job proof and idempotently indexes legacy markers',
  { timeout: 30_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'slidock-legacy-do-'));
    const script = await workerFixture();
    const deckId = 'legacy/current';
    const current = releaseManifest({ id: deckId });
    const survived = 'b'.repeat(64);
    const unproven = 'c'.repeat(64);
    const childOnly = 'd'.repeat(64);
    let mf = startWorkerd(script, directory);
    try {
      await mf.ready;
      const origin = (await mf.ready).origin;
      const migration = fileURLToPath(
        new URL('../../../scripts/migrate-publication-index.mjs', import.meta.url),
      );
      const run = promisify(execFile);
      const migrate = (url) =>
        run(process.execPath, [migration, url], {
          timeout: 25_000,
          env: { ...process.env, PUBLISH_TOKEN: '' },
        });
      const empty = JSON.parse((await migrate(origin)).stdout);
      assert.equal(empty.indexed, 0);

      const versions = (await mf.getDurableObjectNamespace('VERSIONS')).getByName(deckId);
      await versions.seedLegacy(current, [
        futureJob(deckId, 'publication', survived),
        futureJob(deckId, 'thumbnail', childOnly),
      ]);
      const bucket = await mf.getR2Bucket('FILES');
      for (const id of [deckId, 'legacy/orphan'])
        await bucket.put(`index/${id}.json`, JSON.stringify({ id }));
      for (const revision of [current.revision, survived, unproven, childOnly]) {
        await bucket.put(`releases/${deckId}/${revision}/1.js`, 'export default {}');
      }
      await bucket.put(`releases/${deckId}/${current.revision}/thumbnail.png`, pngHeader());
      await mf.dispose();

      mf = startWorkerd(script, directory);
      const restartedOrigin = (await mf.ready).origin;
      for (const [revision, expected] of [
        [current.revision, 200],
        [survived, 200],
        [unproven, 404],
        [childOnly, 404],
      ]) {
        const response = await mf.dispatchFetch(
          `http://localhost/releases/${deckId}/${revision}/1.js`,
        );
        assert.equal(response.status, expected, revision);
        if (expected === 404) assert.equal(response.headers.get('cache-control'), 'no-store');
      }
      const first = JSON.parse((await migrate(restartedOrigin)).stdout);
      assert.deepEqual(
        { ...first, digest: undefined },
        { scanned: 2, skipped: 1, indexed: 1, digest: undefined },
      );
      assert.deepEqual(JSON.parse((await migrate(restartedOrigin)).stdout), first);
      const page = await (await mf.dispatchFetch('http://localhost/catalog.json')).json();
      assert.equal(page.decks[0].id, deckId);
      assert.match(page.decks[0].thumbnail.src, /thumbnail\.png$/u);
    } finally {
      await mf.dispose();
      await rm(directory, { recursive: true, force: true });
    }
  },
);
