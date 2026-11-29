CREATE TABLE IF NOT EXISTS hub_catalog (
  deck_id text COLLATE "C" PRIMARY KEY REFERENCES hub_publications (deck_id) ON DELETE CASCADE,
  generation bigint NOT NULL CHECK (generation >= 0),
  revision text NOT NULL,
  projection jsonb NOT NULL,
  thumbnail_ready boolean NOT NULL
);
