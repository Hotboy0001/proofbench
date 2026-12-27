CREATE TABLE IF NOT EXISTS tenants (
  id text PRIMARY KEY,
  name text NOT NULL,
  operator_key_hash text NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS operator_sessions (
  token_hash text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  expires_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS checks (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  customer_reference text NOT NULL,
  idempotency_key text NOT NULL,
  status text NOT NULL CHECK (status IN ('created','in_progress','processing','needs_review','reviewed','retry_required','expired')),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  UNIQUE (tenant_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS invitations (
  check_id uuid PRIMARY KEY REFERENCES checks(id),
  token_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz
);

CREATE TABLE IF NOT EXISTS applicant_sessions (
  check_id uuid PRIMARY KEY REFERENCES checks(id),
  token_hash text NOT NULL,
  expires_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS evidence (
  check_id uuid PRIMARY KEY REFERENCES checks(id),
  full_name text NOT NULL,
  birth_date text NOT NULL,
  document_photo bytea NOT NULL,
  document_back_photo bytea,
  selfie_photo bytea NOT NULL,
  client_face jsonb,
  submitted_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE evidence ADD COLUMN IF NOT EXISTS document_back_photo bytea;
ALTER TABLE evidence ADD COLUMN IF NOT EXISTS ocr_regions jsonb NOT NULL DEFAULT '{}';

CREATE TABLE IF NOT EXISTS ocr_runs (
  id uuid PRIMARY KEY,
  check_id uuid NOT NULL REFERENCES evidence(check_id),
  kind text NOT NULL CHECK (kind IN ('initial','secondary')),
  extracted_text text NOT NULL,
  fields jsonb NOT NULL,
  structured jsonb NOT NULL DEFAULT '{}',
  reported_barcode jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE ocr_runs ADD COLUMN IF NOT EXISTS structured jsonb NOT NULL DEFAULT '{}';
ALTER TABLE ocr_runs ADD COLUMN IF NOT EXISTS reported_barcode jsonb NOT NULL DEFAULT '{}';

CREATE TABLE IF NOT EXISTS face_runs (
  id uuid PRIMARY KEY,
  check_id uuid NOT NULL REFERENCES evidence(check_id),
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS reviews (
  check_id uuid PRIMARY KEY REFERENCES evidence(check_id),
  decision text NOT NULL CHECK (decision IN ('reviewed','retry_required')),
  note text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

BEGIN;
ALTER TABLE checks DROP CONSTRAINT IF EXISTS checks_status_check;
ALTER TABLE checks ADD CONSTRAINT checks_status_check
  CHECK (status IN ('created','in_progress','processing','needs_review','reviewed','approved','retry_required','expired'));
ALTER TABLE reviews DROP CONSTRAINT IF EXISTS reviews_decision_check;
ALTER TABLE reviews ADD CONSTRAINT reviews_decision_check
  CHECK (decision IN ('reviewed','approved','retry_required'));
COMMIT;
