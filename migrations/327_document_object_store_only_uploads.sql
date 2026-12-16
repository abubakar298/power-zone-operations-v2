-- Cloudflare R2 rollout, step 3 (agreed with the owner, 16 Dec 2026): a new upload
-- may be stored only in R2. Its database column is then left empty (NULL) and the
-- verified R2 copy is recorded in document_object_copies in the same transaction.
-- Additive only: existing rows keep their bytes, the size checks still apply to
-- every non-empty value, and the immutability triggers are unchanged.
ALTER TABLE operations_board_files ALTER COLUMN content DROP NOT NULL;
ALTER TABLE project_workflow_files ALTER COLUMN content DROP NOT NULL;
ALTER TABLE notification_email_attachments ALTER COLUMN content DROP NOT NULL;
ALTER TABLE inventory_report_files ALTER COLUMN content DROP NOT NULL;
ALTER TABLE survey_uploads ALTER COLUMN content DROP NOT NULL;
ALTER TABLE inventory_material_evidence ALTER COLUMN content DROP NOT NULL;
ALTER TABLE job_closure_evidence ALTER COLUMN content DROP NOT NULL;
ALTER TABLE customer_po_documents ALTER COLUMN content DROP NOT NULL;
ALTER TABLE ubl_workflow_attachments ALTER COLUMN content DROP NOT NULL;
