-- Replacements register (user request, 24 December 2026). A device that fails at a finished site is recorded here
-- first, then marked Warranty (free, sent by Inventory) or Paid (a new job through Coordination).
-- Both tables are append-only: a correction or a later step adds its own event, so the full history is kept.
-- Additive only: the finished site, its documents, stock and financial records are never changed.
CREATE TABLE replacement_requests (
 id uuid PRIMARY KEY,
 number bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
 board_site_id text NOT NULL REFERENCES operations_board_sites(id),
 site jsonb NOT NULL CHECK(jsonb_typeof(site)='object'),
 device text NOT NULL CHECK(length(btrim(device)) BETWEEN 2 AND 300),
 quantity integer NOT NULL CHECK(quantity BETWEEN 1 AND 9999),
 fault text NOT NULL CHECK(length(btrim(fault)) BETWEEN 3 AND 2000),
 reported_on date NOT NULL,
 created_by uuid NOT NULL REFERENCES users(id),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX replacement_requests_site_idx ON replacement_requests(board_site_id);
CREATE TABLE replacement_request_events (
 id uuid PRIMARY KEY,
 request_id uuid NOT NULL REFERENCES replacement_requests(id),
 version integer NOT NULL CHECK(version>0),
 action text NOT NULL CHECK(action IN('reported','decided','warranty-case','job-linked','not-returned','cancelled')),
 data jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(data)='object'),
 request_key uuid NOT NULL UNIQUE,
 request_sha256 text NOT NULL CHECK(request_sha256 ~ '^[a-f0-9]{64}$'),
 created_by uuid NOT NULL REFERENCES users(id),
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(request_id,version)
);
-- One Inventory replacement case belongs to one request.
CREATE UNIQUE INDEX replacement_request_case_once ON replacement_request_events((data->>'caseId')) WHERE action='warranty-case';
CREATE TRIGGER immutable_replacement_request BEFORE UPDATE OR DELETE ON replacement_requests FOR EACH ROW EXECUTE FUNCTION prevent_master_version_mutation();
CREATE TRIGGER immutable_replacement_request_event BEFORE UPDATE OR DELETE ON replacement_request_events FOR EACH ROW EXECUTE FUNCTION prevent_master_version_mutation();
