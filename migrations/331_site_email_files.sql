-- Automatic site email (owner, 18 Dec 2026): the portal collects each site's documents
-- (customer PO, IPO, signed DOs, signed VSO, signed acknowledgement, post-installation pictures)
-- and sends ONE email per site once every document is saved. Later corrections go as one reply.
-- The earlier per-document tables (migration 158) stay for their saved history and thread index.
CREATE TABLE site_email_files (
 site_id text PRIMARY KEY REFERENCES operations_board_sites(id),
 state text NOT NULL DEFAULT 'pending' CHECK(state IN('pending','waiting','held','ready','sending','sent','before-start','not-switched-on')),
 identity_key text,
 missing jsonb NOT NULL DEFAULT '[]',
 reason text,
 preview jsonb,
 sent_documents jsonb NOT NULL DEFAULT '[]',
 next_check_at timestamptz NOT NULL DEFAULT now(),
 checked_at timestamptz,
 sent_at timestamptz,
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX site_email_files_due ON site_email_files(next_check_at,site_id);
CREATE TABLE site_email_sends (
 id uuid PRIMARY KEY,
 site_id text NOT NULL REFERENCES site_email_files(site_id),
 identity_key text NOT NULL,
 kind text NOT NULL CHECK(kind IN('complete','corrected')),
 subject text NOT NULL,
 context jsonb NOT NULL,
 documents jsonb NOT NULL,
 state text NOT NULL DEFAULT 'sending' CHECK(state IN('sending','sent','failed')),
 reason text,
 attempts integer NOT NULL DEFAULT 0,
 next_attempt_at timestamptz NOT NULL DEFAULT now(),
 created_at timestamptz NOT NULL DEFAULT now(),
 sent_at timestamptz
);
CREATE INDEX site_email_sends_due ON site_email_sends(next_attempt_at,created_at,id) WHERE state='sending';
CREATE TABLE site_email_send_parts (
 send_id uuid NOT NULL REFERENCES site_email_sends(id),
 part integer NOT NULL,
 documents jsonb NOT NULL,
 provider_id text,
 message_id text,
 sent_at timestamptz,
 PRIMARY KEY(send_id,part)
);
-- When preview and live started: a site whose documents were all saved before then is never emailed.
ALTER TABLE ipo_document_email_settings ADD COLUMN site_email_preview_from timestamptz;
ALTER TABLE ipo_document_email_settings ADD COLUMN site_email_live_from timestamptz;
