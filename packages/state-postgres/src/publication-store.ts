import type { Pool, PoolClient } from 'pg';
import type {
  CatalogProjection,
  CatalogStore,
  NativeCatalogProjection,
  PublicationStore,
} from '@slidock/server';
import {
  CATALOG_STORE_BYTE_LIMIT,
  boundedCatalogPage,
  catalogPageFromRows,
  catalogPageStart,
  catalogProjectionForManifest,
} from '@slidock/server/catalog';

export const POSTGRES_PUBLICATIONS_SCHEMA = `
CREATE TABLE IF NOT EXISTS hub_publications (
  deck_id text PRIMARY KEY,
  generation bigint NOT NULL CHECK (generation >= 0),
  current_manifest jsonb NULL
)
`;

const BIGINT_MAX = 9_223_372_036_854_775_807n;

export const POSTGRES_PUBLICATION_REVISIONS_SCHEMA = `
DO $backfill$
BEGIN
  PERFORM pg_advisory_xact_lock(5461132, 2);
  IF to_regclass('hub_publication_revisions') IS NOT NULL THEN
    RETURN;
  END IF;

  CREATE TABLE hub_publication_revisions (
    deck_id text NOT NULL REFERENCES hub_publications (deck_id) ON DELETE CASCADE,
    revision text NOT NULL CHECK (revision ~ '^[a-f0-9]{64}$'),
    thumbnail_ready boolean NOT NULL DEFAULT false,
    PRIMARY KEY (deck_id, revision)
  );

  INSERT INTO hub_publication_revisions (deck_id, revision)
  SELECT deck_id, current_manifest ->> 'revision'
  FROM hub_publications
  WHERE current_manifest ->> 'id' = deck_id
    AND jsonb_typeof(current_manifest -> 'revision') = 'string'
    AND current_manifest ->> 'revision' ~ '^[a-f0-9]{64}$'
  ON CONFLICT DO NOTHING;

  IF to_regclass('hub_publication_jobs') IS NOT NULL THEN
    INSERT INTO hub_publication_revisions (deck_id, revision, thumbnail_ready)
    SELECT deck_id, result ->> 'revision', bool_or(COALESCE(result ->> 'thumbnail' = 'ready', false))
    FROM hub_publication_jobs
    WHERE kind = 'publication'
      AND jsonb_typeof(result -> 'revision') = 'string'
      AND result ->> 'revision' ~ '^[a-f0-9]{64}$'
    GROUP BY deck_id, result ->> 'revision'
    ON CONFLICT (deck_id, revision) DO UPDATE
    SET thumbnail_ready = hub_publication_revisions.thumbnail_ready OR EXCLUDED.thumbnail_ready;
  END IF;
END
$backfill$;
`;

export const POSTGRES_CATALOG_SCHEMA = `
CREATE TABLE IF NOT EXISTS hub_catalog (
  deck_id text COLLATE "C" PRIMARY KEY REFERENCES hub_publications (deck_id) ON DELETE CASCADE,
  generation bigint NOT NULL CHECK (generation >= 0),
  revision text NOT NULL,
  projection jsonb NOT NULL,
  thumbnail_ready boolean NOT NULL
);
`;

export async function withTransaction<T>(
  pool: Pool,
  run: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await run(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      /* The original transaction error is more useful. */
    }
    throw error;
  } finally {
    client.release();
  }
}

async function upsertCatalog(client: Pool | PoolClient, projection: CatalogProjection) {
  const result = await client.query(
    `INSERT INTO hub_catalog (deck_id, generation, revision, projection, thumbnail_ready)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (deck_id) DO UPDATE
     SET generation = EXCLUDED.generation, revision = EXCLUDED.revision,
         projection = EXCLUDED.projection,
         thumbnail_ready = EXCLUDED.thumbnail_ready OR (
           hub_catalog.generation = EXCLUDED.generation AND hub_catalog.thumbnail_ready
         )
     WHERE EXCLUDED.generation > hub_catalog.generation
        OR (EXCLUDED.generation = hub_catalog.generation AND EXCLUDED.revision = hub_catalog.revision)`,
    [
      projection.deckId,
      projection.generation,
      projection.revision,
      JSON.stringify(projection),
      projection.thumbnailReady,
    ],
  );
  return result.rowCount === 1;
}

async function markStoredThumbnail(client: PoolClient, deckId: string, revision: string) {
  await client.query(
    `UPDATE hub_publication_revisions SET thumbnail_ready = true
     WHERE deck_id = $1 AND revision = $2 AND NOT thumbnail_ready`,
    [deckId, revision],
  );
}

/** The caller holds the deck row lock until its publication and job writes commit. */
export async function commitPostgresPublication(
  client: PoolClient,
  deckId: string,
  generation: string,
  manifest: unknown,
): Promise<boolean> {
  const projection = catalogProjectionForManifest(manifest, deckId, generation);
  if (projection) {
    const proof = await client.query<{ thumbnail_ready: boolean }>(
      `SELECT thumbnail_ready FROM hub_publication_revisions WHERE deck_id = $1 AND revision = $2`,
      [deckId, projection.revision],
    );
    projection.thumbnailReady = proof.rows[0]?.thumbnail_ready ?? false;
    if (!(await upsertCatalog(client, projection))) return false;
    await client.query(
      `INSERT INTO hub_publication_revisions (deck_id, revision) VALUES ($1, $2)
       ON CONFLICT DO NOTHING`,
      [deckId, projection.revision],
    );
  } else {
    await client.query('DELETE FROM hub_catalog WHERE deck_id = $1', [deckId]);
  }

  const updated = await client.query(
    'UPDATE hub_publications SET current_manifest = $2::jsonb WHERE deck_id = $1',
    [deckId, JSON.stringify(manifest)],
  );
  if (updated.rowCount !== 1) throw new Error('PostgreSQL publication lost its deck row');
  return true;
}

export function createPostgresPublicationStore({ pool }: { pool: Pool }): PublicationStore {
  return {
    catalog: createPostgresCatalogStore({ pool }),

    async begin(deckId) {
      const result = await pool.query<{ generation: string }>(
        `INSERT INTO hub_publications (deck_id, generation, current_manifest)
         VALUES ($1, 1, NULL)
         ON CONFLICT (deck_id) DO UPDATE
         SET generation = hub_publications.generation + 1
         RETURNING generation::text AS generation`,
        [deckId],
      );
      const generation = result.rows[0]?.generation;
      if (generation === undefined) throw new Error('PostgreSQL begin returned no generation');
      return generation;
    },

    async current(deckId) {
      const result = await pool.query<{ current_manifest: unknown | null }>(
        'SELECT current_manifest FROM hub_publications WHERE deck_id = $1',
        [deckId],
      );
      return result.rows[0]?.current_manifest ?? null;
    },

    async hasCommittedRevision(deckId, revision) {
      const result = await pool.query(
        'SELECT 1 FROM hub_publication_revisions WHERE deck_id = $1 AND revision = $2',
        [deckId, revision],
      );
      return result.rowCount === 1;
    },

    async commit(deckId, token, manifest) {
      if (!/^(0|[1-9]\d*)$/u.test(token) || BigInt(token) > BIGINT_MAX) return false;
      return withTransaction(pool, async (client) => {
        const deck = await client.query(
          'SELECT 1 FROM hub_publications WHERE deck_id = $1 AND generation = $2 FOR UPDATE',
          [deckId, token],
        );
        if (deck.rowCount !== 1) return false;
        return commitPostgresPublication(client, deckId, token, manifest);
      });
    },

    async markThumbnailReady(deckId, revision) {
      await withTransaction(pool, async (client) => {
        const deck = await client.query(
          'SELECT 1 FROM hub_publications WHERE deck_id = $1 FOR UPDATE',
          [deckId],
        );
        if (deck.rowCount !== 1) return;
        await markStoredThumbnail(client, deckId, revision);
        await client.query(
          `UPDATE hub_catalog AS catalog SET thumbnail_ready = true
           FROM hub_publication_revisions AS proof, hub_publications AS publications
           WHERE catalog.deck_id = $1 AND catalog.revision = $2 AND NOT catalog.thumbnail_ready
             AND proof.deck_id = catalog.deck_id AND proof.revision = catalog.revision
             AND publications.deck_id = catalog.deck_id
             AND publications.current_manifest ->> 'revision' = catalog.revision`,
          [deckId, revision],
        );
      });
    },

    async backfillCatalog(draft) {
      return withTransaction(pool, async (client) => {
        const { deckId, revision } = draft;
        const current = await client.query(
          `SELECT 1 FROM hub_publications
           WHERE deck_id = $1 AND current_manifest ->> 'id' = $1
             AND current_manifest ->> 'revision' = $2 FOR UPDATE`,
          [deckId, revision],
        );
        if (current.rowCount !== 1) return false;
        if (draft.thumbnailReady) await markStoredThumbnail(client, deckId, revision);
        const state = await client.query<{ generation: string; thumbnail_ready: boolean }>(
          `SELECT COALESCE(catalog.generation, 0)::text AS generation, proof.thumbnail_ready
           FROM hub_publication_revisions AS proof LEFT JOIN hub_catalog AS catalog
             ON catalog.deck_id = proof.deck_id AND catalog.revision = proof.revision
           WHERE proof.deck_id = $1 AND proof.revision = $2`,
          [deckId, revision],
        );
        const row = state.rows[0];
        if (!row) return false;
        return upsertCatalog(client, {
          ...draft,
          generation: row.generation,
          thumbnailReady: row.thumbnail_ready,
        });
      });
    },
  };
}

export function createPostgresCatalogStore({ pool }: { pool: Pool }): CatalogStore {
  return {
    async upsert(projection) {
      await upsertCatalog(pool, projection);
    },
    async listPage(options) {
      const start = catalogPageStart(options);
      const result = await pool.query<{
        projection: string;
        bytes: number;
        thumbnail_ready: boolean;
      }>(
        `WITH candidates AS (
           SELECT deck_id, projection::text AS projection, thumbnail_ready
           FROM hub_catalog WHERE deck_id > $1 ORDER BY deck_id LIMIT $2
         ), sized AS (
           SELECT *, octet_length(projection) AS bytes,
                  SUM(octet_length(projection)) OVER (ORDER BY deck_id) AS total
           FROM candidates
         )
         SELECT projection, bytes, thumbnail_ready FROM sized
         WHERE total - bytes <= $3 ORDER BY deck_id`,
        [start, options.limit + 1, CATALOG_STORE_BYTE_LIMIT],
      );
      return boundedCatalogPage(
        result.rows,
        options.limit,
        (row) => row.bytes,
        (row) => ({
          ...(JSON.parse(row.projection) as CatalogProjection),
          thumbnailReady: row.thumbnail_ready,
        }),
      );
    },
    async listNativePage(options) {
      const start = catalogPageStart(options);
      const result = await pool.query<
        Omit<NativeCatalogProjection, 'native'> & {
          native: NativeCatalogProjection['native'] | null;
        }
      >(
        `SELECT deck_id AS "deckId", revision, projection -> 'native' AS native
         FROM hub_catalog WHERE deck_id > $1 ORDER BY deck_id LIMIT $2`,
        [start, options.limit + 1],
      );
      return catalogPageFromRows(
        result.rows.map(({ native, ...row }) => ({ ...row, ...(native ? { native } : {}) })),
        options.limit,
      );
    },
  };
}
