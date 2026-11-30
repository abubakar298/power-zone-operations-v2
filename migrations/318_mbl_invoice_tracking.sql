-- MBL (Meezan Bank) invoice tracking (brief by Muaz, Accounts; built 30 November 2026).
-- A follow-up register for invoices handed in at MBL: the stamp date, the stamped scan, part payments,
-- notify-only emails to MBL and a weekly summary. Accounts -> Billing stays the receivables ledger;
-- an item may name the Billing row it matches (billing_row_id), it never changes Billing.
-- Ships safe: Review mode, Test delivery, no MBL addresses, follow-up and weekly emails off.
-- No business records are inserted here; existing items are imported later through the module.

CREATE TABLE mbl_invoices (
 id uuid PRIMARY KEY,
 invoice_number text CHECK(invoice_number IS NULL OR length(btrim(invoice_number)) BETWEEN 1 AND 80),
 po_reference text NOT NULL DEFAULT '' CHECK(length(po_reference)<=120),
 branch text NOT NULL DEFAULT '' CHECK(length(branch)<=200),
 description text NOT NULL DEFAULT '' CHECK(length(description)<=1000),
 amount numeric(14,2) CHECK(amount IS NULL OR amount>0),
 issue_date date,
 invoice_pending boolean NOT NULL DEFAULT false,
 submitted_on date,
 submitted_by text NOT NULL DEFAULT '' CHECK(length(submitted_by)<=120),
 submission_method text NOT NULL DEFAULT 'By hand' CHECK(length(btrim(submission_method)) BETWEEN 1 AND 60),
 paused boolean NOT NULL DEFAULT false,
 billing_row_id text CHECK(billing_row_id IS NULL OR length(billing_row_id) BETWEEN 1 AND 500),
 version integer NOT NULL DEFAULT 1 CHECK(version>0),
 created_at timestamptz NOT NULL DEFAULT now(),
 created_by uuid NOT NULL REFERENCES users(id),
 updated_at timestamptz NOT NULL DEFAULT now(),
 updated_by uuid NOT NULL REFERENCES users(id),
 -- A raised invoice always has its number and amount; only "invoice pending" items may leave them blank.
 CHECK(invoice_pending OR (invoice_number IS NOT NULL AND amount IS NOT NULL))
);
CREATE UNIQUE INDEX mbl_invoices_number ON mbl_invoices(lower(btrim(invoice_number))) WHERE invoice_number IS NOT NULL;
CREATE UNIQUE INDEX mbl_invoices_billing_row ON mbl_invoices(billing_row_id) WHERE billing_row_id IS NOT NULL;

-- Stamped scans and invoice PDFs. Append-only: the newest file of each kind is the current one.
CREATE TABLE mbl_invoice_files (
 id uuid PRIMARY KEY,
 invoice_id uuid NOT NULL REFERENCES mbl_invoices(id),
 kind text NOT NULL CHECK(kind IN('stamped','invoice')),
 filename text NOT NULL CHECK(length(btrim(filename)) BETWEEN 1 AND 200),
 media_type text NOT NULL CHECK(media_type IN('application/pdf','image/jpeg','image/png')),
 content bytea NOT NULL CHECK(octet_length(content) BETWEEN 1 AND 15728640),
 sha256 text NOT NULL CHECK(sha256 ~ '^[a-f0-9]{64}$'),
 uploaded_by uuid NOT NULL REFERENCES users(id),
 uploaded_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX mbl_invoice_files_current ON mbl_invoice_files(invoice_id,kind,uploaded_at DESC);
CREATE TRIGGER immutable_mbl_invoice_file BEFORE UPDATE OR DELETE ON mbl_invoice_files FOR EACH ROW EXECUTE FUNCTION prevent_master_version_mutation();

-- Money received from MBL. Append-only; a mistaken entry is removed by a separate, recorded removal.
CREATE TABLE mbl_invoice_payments (
 id uuid PRIMARY KEY,
 invoice_id uuid NOT NULL REFERENCES mbl_invoices(id),
 received_on date NOT NULL,
 amount numeric(14,2) NOT NULL CHECK(amount>=0),
 tax_withheld numeric(14,2) NOT NULL DEFAULT 0 CHECK(tax_withheld>=0),
 reference text NOT NULL DEFAULT '' CHECK(length(reference)<=120),
 note text NOT NULL DEFAULT '' CHECK(length(note)<=1000),
 request_key uuid NOT NULL UNIQUE,
 entered_by uuid NOT NULL REFERENCES users(id),
 entered_at timestamptz NOT NULL DEFAULT now(),
 CHECK(amount+tax_withheld>0)
);
CREATE INDEX mbl_invoice_payments_invoice ON mbl_invoice_payments(invoice_id,received_on);
CREATE TRIGGER immutable_mbl_invoice_payment BEFORE UPDATE OR DELETE ON mbl_invoice_payments FOR EACH ROW EXECUTE FUNCTION prevent_master_version_mutation();
CREATE TABLE mbl_invoice_payment_removals (
 payment_id uuid PRIMARY KEY REFERENCES mbl_invoice_payments(id),
 reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 3 AND 500),
 removed_by uuid NOT NULL REFERENCES users(id),
 removed_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER immutable_mbl_invoice_payment_removal BEFORE UPDATE OR DELETE ON mbl_invoice_payment_removals FOR EACH ROW EXECUTE FUNCTION prevent_master_version_mutation();

-- Who did what to an item, and when.
CREATE TABLE mbl_invoice_activity (
 id bigserial PRIMARY KEY,
 invoice_id uuid REFERENCES mbl_invoices(id),
 action text NOT NULL CHECK(length(btrim(action)) BETWEEN 1 AND 120),
 detail jsonb NOT NULL DEFAULT '{}'::jsonb CHECK(jsonb_typeof(detail)='object'),
 actor uuid REFERENCES users(id),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX mbl_invoice_activity_invoice ON mbl_invoice_activity(invoice_id,created_at DESC);
CREATE TRIGGER immutable_mbl_invoice_activity BEFORE UPDATE OR DELETE ON mbl_invoice_activity FOR EACH ROW EXECUTE FUNCTION prevent_master_version_mutation();

-- Weekly summaries are kept, PDF included. One automatic summary per week; "Make it now" adds extra ones.
CREATE TABLE mbl_weekly_summaries (
 id uuid PRIMARY KEY,
 week_start date NOT NULL,
 week_end date NOT NULL CHECK(week_end=week_start+6),
 automatic boolean NOT NULL,
 totals jsonb NOT NULL CHECK(jsonb_typeof(totals)='object'),
 pdf bytea NOT NULL CHECK(octet_length(pdf)>0),
 created_by uuid REFERENCES users(id),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX mbl_weekly_summaries_automatic ON mbl_weekly_summaries(week_end) WHERE automatic;
CREATE TRIGGER immutable_mbl_weekly_summary BEFORE UPDATE OR DELETE ON mbl_weekly_summaries FOR EACH ROW EXECUTE FUNCTION prevent_master_version_mutation();

-- Every email the module makes. dedupe_key makes each email exist once, e.g. follow-up:<item>:<stage>:<mode>.
CREATE TABLE mbl_email_log (
 id uuid PRIMARY KEY,
 invoice_id uuid REFERENCES mbl_invoices(id),
 summary_id uuid REFERENCES mbl_weekly_summaries(id),
 kind text NOT NULL CHECK(kind IN('submission','follow-up','weekly','test')),
 stage integer CHECK(stage IS NULL OR stage>0),
 mode text NOT NULL CHECK(mode IN('test','live')),
 dedupe_key text NOT NULL UNIQUE CHECK(length(dedupe_key) BETWEEN 1 AND 300),
 to_addresses text[] NOT NULL DEFAULT '{}',
 cc_addresses text[] NOT NULL DEFAULT '{}',
 subject text NOT NULL CHECK(length(subject) BETWEEN 1 AND 300),
 html text NOT NULL,
 text_body text NOT NULL,
 attachments jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(attachments)='array'),
 status text NOT NULL DEFAULT 'queued' CHECK(status IN('queued','sending','sent','test','failed','discarded')),
 error text CHECK(error IS NULL OR length(error)<=500),
 attempts integer NOT NULL DEFAULT 0 CHECK(attempts>=0),
 next_attempt_at timestamptz NOT NULL DEFAULT now(),
 message_id text NOT NULL UNIQUE,
 in_reply_to text,
 reference_ids text[] NOT NULL DEFAULT '{}',
 created_at timestamptz NOT NULL DEFAULT now(),
 created_by uuid REFERENCES users(id),
 sending_at timestamptz,
 sent_at timestamptz,
 sent_by uuid REFERENCES users(id),
 discarded_at timestamptz,
 discarded_by uuid REFERENCES users(id)
);
CREATE INDEX mbl_email_log_invoice ON mbl_email_log(invoice_id,created_at DESC);
CREATE INDEX mbl_email_log_outbox ON mbl_email_log(status,next_attempt_at) WHERE status IN('queued','sending','failed');

CREATE TABLE mbl_settings (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 mbl_to text[] NOT NULL DEFAULT '{}',
 mbl_cc text[] NOT NULL DEFAULT '{}',
 internal_cc text[] NOT NULL DEFAULT '{}',
 signature text NOT NULL DEFAULT 'Accounts Department
Power Zone Engineering & Services' CHECK(length(signature)<=1000),
 first_follow_up_days integer NOT NULL DEFAULT 15 CHECK(first_follow_up_days BETWEEN 1 AND 365),
 follow_up_every_days integer NOT NULL DEFAULT 7 CHECK(follow_up_every_days BETWEEN 1 AND 365),
 follow_ups_enabled boolean NOT NULL DEFAULT false,
 weekly_enabled boolean NOT NULL DEFAULT false,
 summary_weekday integer NOT NULL DEFAULT 5 CHECK(summary_weekday BETWEEN 0 AND 6),
 summary_time text NOT NULL DEFAULT '16:00' CHECK(summary_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
 send_mode text NOT NULL DEFAULT 'review' CHECK(send_mode IN('review','auto')),
 delivery_mode text NOT NULL DEFAULT 'test' CHECK(delivery_mode IN('test','live')),
 sender_name text NOT NULL DEFAULT 'Power Zone Accounts' CHECK(length(btrim(sender_name)) BETWEEN 1 AND 100),
 sender_address text NOT NULL DEFAULT 'Ai.Coordinator@powerzone.pk' CHECK(length(sender_address) BETWEEN 3 AND 254),
 smtp_host text NOT NULL DEFAULT 'smtp.gmail.com' CHECK(length(btrim(smtp_host)) BETWEEN 1 AND 253),
 smtp_port integer NOT NULL DEFAULT 465 CHECK(smtp_port BETWEEN 1 AND 65535),
 smtp_password_sealed text,
 password_set_at timestamptz,
 password_set_by uuid REFERENCES users(id),
 footer_address text NOT NULL DEFAULT '1-P 1 KM Defence Rd, Off Pine Avenue, Towards Bhubtian Chowk, Lahore' CHECK(length(footer_address)<=300),
 footer_uan text NOT NULL DEFAULT '042-111-111-087' CHECK(length(footer_uan)<=60),
 version integer NOT NULL DEFAULT 1 CHECK(version>0),
 updated_at timestamptz NOT NULL DEFAULT now(),
 updated_by uuid REFERENCES users(id)
);
INSERT INTO mbl_settings(singleton) VALUES(true);
