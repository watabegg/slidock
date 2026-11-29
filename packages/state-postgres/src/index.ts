import type { Pool } from 'pg';
import {
  POSTGRES_PUBLICATION_JOBS_SCHEMA,
  POSTGRES_PUBLICATION_JOB_CLEANUP_SCHEMA,
} from './jobs.js';

import {
  POSTGRES_PUBLICATIONS_SCHEMA,
  POSTGRES_PUBLICATION_REVISIONS_SCHEMA,
  POSTGRES_CATALOG_SCHEMA,
} from './publication-store.js';

export {
  createPostgresPublicationStore,
  createPostgresCatalogStore,
  POSTGRES_PUBLICATIONS_SCHEMA,
  POSTGRES_PUBLICATION_REVISIONS_SCHEMA,
  POSTGRES_CATALOG_SCHEMA,
} from './publication-store.js';

async function initializeSchemas(pool: Pool, schemas: string[]): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // API and worker processes can initialize together, so serialize their idempotent DDL.
    await client.query('SELECT pg_advisory_xact_lock(5461132, 2)');
    for (const schema of schemas) await client.query(schema);
    await client.query('COMMIT');
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      /* Preserve the schema error. */
    }
    throw error;
  } finally {
    client.release();
  }
}

/** Creates the required table without taking ownership of the caller's pool. */
export async function initializePostgresPublicationStore(pool: Pool): Promise<void> {
  await initializeSchemas(pool, [
    POSTGRES_PUBLICATIONS_SCHEMA,
    POSTGRES_PUBLICATION_REVISIONS_SCHEMA,
    POSTGRES_CATALOG_SCHEMA,
  ]);
}

/** Creates both tables while leaving ownership of the caller's pool unchanged. */
export async function initializePostgresPublicationJobStore(pool: Pool): Promise<void> {
  await initializeSchemas(pool, [
    POSTGRES_PUBLICATIONS_SCHEMA,
    POSTGRES_PUBLICATION_JOBS_SCHEMA,
    POSTGRES_PUBLICATION_JOB_CLEANUP_SCHEMA,
    POSTGRES_PUBLICATION_REVISIONS_SCHEMA,
    POSTGRES_CATALOG_SCHEMA,
  ]);
}

export {
  createPostgresPublicationJobStore,
  POSTGRES_PUBLICATION_JOBS_SCHEMA,
  POSTGRES_PUBLICATION_JOB_CLEANUP_SCHEMA,
} from './jobs.js';
