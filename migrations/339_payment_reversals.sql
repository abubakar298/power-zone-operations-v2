-- Taking back a payment recorded by mistake (user request, 31 December 2026).
-- Accounts asks with a reason, Management approves or returns it. The payment row itself is never edited or
-- deleted: an approved request only leaves it out of the invoice balance. Both steps are append-only. Add-only.
CREATE TABLE accounts_receipt_reversal_requests (
 id uuid PRIMARY KEY,
 receipt_id uuid NOT NULL REFERENCES accounts_invoice_receipts(id),
 reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 3 AND 1000),
 request_key uuid NOT NULL UNIQUE,
 requested_by uuid NOT NULL REFERENCES users(id),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX accounts_receipt_reversal_requests_receipt ON accounts_receipt_reversal_requests(receipt_id,created_at DESC);
CREATE TRIGGER accounts_receipt_reversal_requests_immutable BEFORE UPDATE OR DELETE ON accounts_receipt_reversal_requests
 FOR EACH ROW EXECUTE FUNCTION prevent_master_version_mutation();
CREATE TABLE accounts_receipt_reversal_decisions (
 request_id uuid PRIMARY KEY REFERENCES accounts_receipt_reversal_requests(id),
 decision text NOT NULL CHECK(decision IN ('Approved','Returned')),
 notes text NOT NULL DEFAULT '' CHECK(length(notes)<=1000),
 decided_by uuid NOT NULL REFERENCES users(id),
 created_at timestamptz NOT NULL DEFAULT now(),
 CHECK(decision<>'Returned' OR length(btrim(notes))>=3)
);
CREATE TRIGGER accounts_receipt_reversal_decisions_immutable BEFORE UPDATE OR DELETE ON accounts_receipt_reversal_decisions
 FOR EACH ROW EXECUTE FUNCTION prevent_master_version_mutation();

-- Payments that count: every recorded payment without an approved reversal.
CREATE VIEW accounts_active_invoice_receipts AS SELECT r.* FROM accounts_invoice_receipts r
 WHERE NOT EXISTS(SELECT 1 FROM accounts_receipt_reversal_requests q JOIN accounts_receipt_reversal_decisions d ON d.request_id=q.id
  WHERE q.receipt_id=r.id AND d.decision='Approved');

-- A payment reference stays unique per invoice among the payments that count, so the same reference can be
-- recorded again after a reversal. The old index also counted reversed payments.
CREATE FUNCTION guard_invoice_receipt_reference() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('accounts.receipt-reference:'||NEW.ledger_key,0));
 IF EXISTS(SELECT 1 FROM accounts_active_invoice_receipts r WHERE r.ledger_key=NEW.ledger_key AND lower(btrim(r.transaction_id))=lower(btrim(NEW.transaction_id)))
 THEN RAISE EXCEPTION 'This payment reference is already recorded against this invoice' USING ERRCODE='unique_violation'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER accounts_invoice_receipts_reference BEFORE INSERT ON accounts_invoice_receipts
 FOR EACH ROW EXECUTE FUNCTION guard_invoice_receipt_reference();
DROP INDEX accounts_invoice_receipt_transaction;
CREATE INDEX accounts_invoice_receipt_reference ON accounts_invoice_receipts(ledger_key,lower(btrim(transaction_id)));
