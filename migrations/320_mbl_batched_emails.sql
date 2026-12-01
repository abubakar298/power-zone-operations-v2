-- MBL invoice tracking: batched emails (user decision, 1 December 2026, "option C").
-- MBL gets at most one "invoices submitted" email per working day and one weekly status email,
-- instead of one email per invoice. Adds: the daily email switch and time, a holiday list (scheduled
-- emails move to the next working day), a Reply-To address, when each submission was recorded, and which
-- invoices each daily email covered. Settings keep their current values; nothing is sent by this migration.
ALTER TABLE mbl_settings
 ADD COLUMN digest_enabled boolean NOT NULL DEFAULT false,
 ADD COLUMN digest_time text NOT NULL DEFAULT '10:00' CHECK(digest_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
 ADD COLUMN holidays date[] NOT NULL DEFAULT '{}',
 ADD COLUMN reply_to text NOT NULL DEFAULT '' CHECK(length(reply_to)<=254);
ALTER TABLE mbl_settings ALTER COLUMN summary_weekday SET DEFAULT 2, ALTER COLUMN summary_time SET DEFAULT '10:00';

ALTER TABLE mbl_invoices ADD COLUMN submission_recorded_at timestamptz;

ALTER TABLE mbl_email_log DROP CONSTRAINT mbl_email_log_kind_check;
ALTER TABLE mbl_email_log ADD CONSTRAINT mbl_email_log_kind_check CHECK(kind IN('submission','follow-up','weekly','test','digest'));

CREATE TABLE mbl_email_items (
 email_id uuid NOT NULL REFERENCES mbl_email_log(id),
 invoice_id uuid NOT NULL REFERENCES mbl_invoices(id),
 submitted_on date NOT NULL,
 PRIMARY KEY(email_id,invoice_id)
);
CREATE INDEX mbl_email_items_invoice ON mbl_email_items(invoice_id,submitted_on);
