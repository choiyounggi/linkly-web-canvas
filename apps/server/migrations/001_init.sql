-- Project documents stored as "snapshot + op log".
-- snapshot, op and inverse are json (not jsonb): jsonb reorders object keys,
-- and the IR keeps page, token and prop order in key insertion order.

CREATE TABLE projects (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE documents (
  project_id uuid PRIMARY KEY REFERENCES projects (id) ON DELETE CASCADE,
  -- Seq of the last op applied (0 = no ops yet).
  version bigint NOT NULL,
  snapshot json NOT NULL,
  -- The snapshot already includes ops with seq <= snapshot_version.
  snapshot_version bigint NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE ops (
  project_id uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  seq bigint NOT NULL,
  op json NOT NULL,
  inverse json NOT NULL,
  client_id text NOT NULL,
  batch_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, seq)
);

-- Retry lookup: has this batch already been stored for this project?
CREATE INDEX ops_project_batch_idx ON ops (project_id, batch_id);
