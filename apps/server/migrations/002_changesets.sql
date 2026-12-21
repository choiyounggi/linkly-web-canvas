-- Change sets (T5.1): the edit each op belongs to, and where the user closed
-- the open change set. Rows written before this migration keep null and are
-- read as one edit per batch.

ALTER TABLE ops
  ADD COLUMN event_id text,
  ADD COLUMN label text;

CREATE TABLE changeset_closes (
  project_id uuid REFERENCES projects (id) ON DELETE CASCADE,
  -- The open change set was closed after the op with this seq.
  after_seq bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, after_seq)
);
