-- Versions (T5.3): a named copy of the whole document at one seq. Separate from
-- documents.snapshot, which only compacts the op log and is rewritten as it grows.
-- doc is json, not jsonb, for the reason given in 001_init.sql: key order is data.

CREATE TABLE versions (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  name text NOT NULL,
  -- Seq of the last op the document includes (0 = no ops yet).
  seq bigint NOT NULL,
  doc json NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, name)
);
