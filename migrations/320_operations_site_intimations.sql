-- "Intimated but Blocked" on the Operations board (requested for the Operations head, 1 December 2026).
-- The client has asked Operations (by WhatsApp or phone) to deliver or start installation, but the work
-- cannot be aligned because of a blocker such as "Site not ready". Operations records it on the site and
-- clears it when the blocker is gone. Both tables are append-only: a record is never edited or deleted, and
-- clearing adds its own row, so the history of who recorded and who cleared each blocker is kept.
-- Additive only: no existing site, stage or version is changed.
CREATE TABLE operations_site_intimations (
 id uuid PRIMARY KEY,
 site_id text NOT NULL REFERENCES operations_board_sites(id),
 intimated_on date NOT NULL,
 channel text NOT NULL CHECK(channel IN ('whatsapp','phone')),
 reason text NOT NULL CHECK(length(reason) BETWEEN 1 AND 60),
 reason_detail text NOT NULL DEFAULT '' CHECK(length(reason_detail)<=500),
 request_key uuid NOT NULL UNIQUE,
 request_sha256 text NOT NULL CHECK(request_sha256 ~ '^[a-f0-9]{64}$'),
 recorded_by uuid NOT NULL REFERENCES users(id),
 recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX operations_site_intimations_site_idx ON operations_site_intimations(site_id,recorded_at DESC);
CREATE TABLE operations_site_intimation_clearances (
 intimation_id uuid PRIMARY KEY REFERENCES operations_site_intimations(id),
 note text NOT NULL DEFAULT '' CHECK(length(note)<=500),
 request_key uuid NOT NULL UNIQUE,
 request_sha256 text NOT NULL CHECK(request_sha256 ~ '^[a-f0-9]{64}$'),
 cleared_by uuid NOT NULL REFERENCES users(id),
 cleared_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER immutable_operations_site_intimation BEFORE UPDATE OR DELETE ON operations_site_intimations FOR EACH ROW EXECUTE FUNCTION prevent_master_version_mutation();
CREATE TRIGGER immutable_operations_site_intimation_clearance BEFORE UPDATE OR DELETE ON operations_site_intimation_clearances FOR EACH ROW EXECUTE FUNCTION prevent_master_version_mutation();
