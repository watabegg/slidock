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
