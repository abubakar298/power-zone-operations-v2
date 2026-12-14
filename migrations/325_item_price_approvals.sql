-- Management approval of quotation item prices (owner request, 14 December 2026).
-- Every price Coordination enters for an item added for quotations (buying price, or the selling price of
-- items saved under migration 323) waits here for Management. Approval writes the next rate version; a
-- rejection carries a reason and the coordinator may submit a corrected price. Until an item has an approved
-- price it cannot be used in a BOQ; a later change keeps the approved price in use until it is approved.
-- Additive only: existing rate versions are unchanged.
CREATE TABLE item_price_requests (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 key text NOT NULL REFERENCES item_master(key),
 price numeric(18,4) NOT NULL CHECK(price>=0),
 base_rate_version integer NOT NULL CHECK(base_rate_version>0),
 status text NOT NULL DEFAULT 'Awaiting approval' CHECK(status IN ('Awaiting approval','Approved','Rejected')),
 requested_by uuid NOT NULL REFERENCES users(id),
 requested_at timestamptz NOT NULL DEFAULT now(),
 decided_by uuid REFERENCES users(id),
 decided_at timestamptz,
 reason text NOT NULL DEFAULT '',
 rate_version integer,
 CHECK((status='Awaiting approval')=(decided_at IS NULL)),
 CHECK(status<>'Rejected' OR length(btrim(reason))>=3),
 CHECK((status='Approved')=(rate_version IS NOT NULL))
);
CREATE UNIQUE INDEX item_price_requests_one_open ON item_price_requests(key) WHERE status='Awaiting approval';
CREATE INDEX item_price_requests_key_time ON item_price_requests(key,requested_at DESC);
