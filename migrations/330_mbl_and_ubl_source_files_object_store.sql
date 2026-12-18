-- R2 move for the remaining file tables (user request, 18 Dec 2026): MBL invoice files and
-- weekly summary PDFs, the UBL source workbook and proposals, and framework references.
-- Same rules as migrations 327 and 328: the file column may be empty when R2 holds a
-- verified copy, deletes stay refused, and an update may only empty file bytes whose
-- sha256 and size match the copy recorded in document_object_copies.
ALTER TABLE mbl_invoice_files ALTER COLUMN content DROP NOT NULL;
ALTER TABLE mbl_weekly_summaries ALTER COLUMN pdf DROP NOT NULL;
ALTER TABLE ubl_workflow_sources ALTER COLUMN content DROP NOT NULL;
ALTER TABLE ubl_source_documents ALTER COLUMN content DROP NOT NULL;
ALTER TABLE framework_reference_attachments ALTER COLUMN content DROP NOT NULL;

DROP TRIGGER immutable_mbl_invoice_file ON mbl_invoice_files;
CREATE TRIGGER immutable_mbl_invoice_file BEFORE DELETE ON mbl_invoice_files FOR EACH ROW EXECUTE FUNCTION prevent_master_version_mutation();
CREATE TRIGGER release_verified_mbl_invoice_file BEFORE UPDATE ON mbl_invoice_files FOR EACH ROW EXECUTE FUNCTION release_verified_file_copy('id', 'content');

DROP TRIGGER immutable_mbl_weekly_summary ON mbl_weekly_summaries;
CREATE TRIGGER immutable_mbl_weekly_summary BEFORE DELETE ON mbl_weekly_summaries FOR EACH ROW EXECUTE FUNCTION prevent_master_version_mutation();
CREATE TRIGGER release_verified_mbl_weekly_summary BEFORE UPDATE ON mbl_weekly_summaries FOR EACH ROW EXECUTE FUNCTION release_verified_file_copy('id', 'pdf');

DROP TRIGGER immutable_ubl_workflow_source ON ubl_workflow_sources;
CREATE TRIGGER immutable_ubl_workflow_source BEFORE DELETE ON ubl_workflow_sources FOR EACH ROW EXECUTE FUNCTION prevent_master_version_mutation();
CREATE TRIGGER release_verified_ubl_workflow_source BEFORE UPDATE ON ubl_workflow_sources FOR EACH ROW EXECUTE FUNCTION release_verified_file_copy('sha256', 'content');

DROP TRIGGER immutable_ubl_source_documents ON ubl_source_documents;
CREATE TRIGGER immutable_ubl_source_documents BEFORE DELETE ON ubl_source_documents FOR EACH ROW EXECUTE FUNCTION prevent_master_version_mutation();
CREATE TRIGGER release_verified_ubl_source_documents BEFORE UPDATE ON ubl_source_documents FOR EACH ROW EXECUTE FUNCTION release_verified_file_copy('configuration_id', 'content');

-- framework_reference_attachments never had a lock trigger; it is left as it was.
