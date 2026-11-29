import { DurableObject } from 'cloudflare:workers';
import type {
  CatalogListOptions,
  CatalogProjection,
  NativeCatalogProjection,
} from '@slidock/server';
import { boundedCatalogPage, catalogPageFromRows, catalogPageStart } from '@slidock/server/catalog';

export class CatalogIndex extends DurableObject {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS catalog (
        deck_id TEXT PRIMARY KEY,
        generation INTEGER NOT NULL,
        revision TEXT NOT NULL,
        projection TEXT NOT NULL,
        thumbnail_ready INTEGER NOT NULL
      )`);
    });
  }

  async upsert(projectionJson: string): Promise<void> {
    const projection = JSON.parse(projectionJson) as CatalogProjection;
    // The per-deck outbox can deliver retries out of order, including a delayed placeholder.
    this.ctx.storage.sql.exec(
      `INSERT INTO catalog (deck_id, generation, revision, projection, thumbnail_ready)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (deck_id) DO UPDATE
       SET generation = excluded.generation, revision = excluded.revision,
           projection = excluded.projection,
           thumbnail_ready = excluded.thumbnail_ready OR (
             catalog.generation = excluded.generation AND catalog.thumbnail_ready
           )
       WHERE excluded.generation > catalog.generation
          OR (excluded.generation = catalog.generation AND excluded.revision = catalog.revision)`,
      projection.deckId,
      projection.generation,
      projection.revision,
      projectionJson,
      Number(projection.thumbnailReady),
    );
  }

  async listPage(optionsJson: string): Promise<string> {
    const options = JSON.parse(optionsJson) as CatalogListOptions;
    const start = catalogPageStart(options);
    const rows = this.ctx.storage.sql.exec<{
      projection: string;
      bytes: number;
      thumbnail_ready: number;
    }>(
      `SELECT projection, octet_length(projection) AS bytes, thumbnail_ready FROM catalog
       WHERE deck_id > ? ORDER BY deck_id LIMIT ?`,
      start,
      options.limit + 1,
    );
    return JSON.stringify(
      boundedCatalogPage(
        rows,
        options.limit,
        (row) => row.bytes,
        (row) => ({
          ...(JSON.parse(row.projection) as CatalogProjection),
          thumbnailReady: row.thumbnail_ready === 1,
        }),
      ),
    );
  }

  async listNativePage(optionsJson: string): Promise<string> {
    const options = JSON.parse(optionsJson) as CatalogListOptions;
    const start = catalogPageStart(options);
    const rows = this.ctx.storage.sql.exec<{
      deck_id: string;
      revision: string;
      native: string | null;
    }>(
      `SELECT deck_id, revision, projection -> 'native' AS native FROM catalog
       WHERE deck_id > ? ORDER BY deck_id LIMIT ?`,
      start,
      options.limit + 1,
    );
    return JSON.stringify(
      catalogPageFromRows(
        [...rows].map(({ deck_id, revision, native }) => ({
          deckId: deck_id,
          revision,
          ...(native === null
            ? {}
            : { native: JSON.parse(native) as NativeCatalogProjection['native'] }),
        })),
        options.limit,
      ),
    );
  }
}
