-- Cloudflare R2 rollout, step 4 (agreed with the owner, 16 Dec 2026): the database
-- copy of a stored file may be emptied once R2 holds a verified copy of it.
-- The stored-file tables stay immutable in every other way: a DELETE, or an
-- UPDATE that changes anything else, still raises the same error as before.
-- The one change allowed is a file column going from bytes to NULL, and only
-- when document_object_copies records an R2 copy of exactly those bytes
-- (same table, column, row key, sha256 and size). Reads then use the R2 copy
-- (server/documents/stored-content.ts).
CREATE FUNCTION release_verified_file_copy() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  key_column text := TG_ARGV[0];
  file_column text;
  old_bytes bytea;
  new_bytes bytea;
  old_rest jsonb := to_jsonb(OLD);
  new_rest jsonb := to_jsonb(NEW);
  released boolean := false;
  i integer;
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'Master versions are immutable; append a new version';
  END IF;
  FOR i IN 1..TG_NARGS - 1 LOOP
    file_column := TG_ARGV[i];
    EXECUTE format('SELECT ($1).%I', file_column) INTO old_bytes USING OLD;
    EXECUTE format('SELECT ($1).%I', file_column) INTO new_bytes USING NEW;
    old_rest := old_rest - file_column;
    new_rest := new_rest - file_column;
    IF new_bytes IS NOT DISTINCT FROM old_bytes THEN
      CONTINUE;
    END IF;
    IF old_bytes IS NULL OR new_bytes IS NOT NULL OR NOT EXISTS (
      SELECT 1 FROM document_object_copies c
      WHERE c.source_table = TG_TABLE_NAME
        AND c.source_column = file_column
        AND c.source_id = to_jsonb(OLD) ->> key_column
        AND c.sha256 = encode(sha256(old_bytes), 'hex')
        AND c.size = octet_length(old_bytes)
    ) THEN
      RAISE EXCEPTION 'Master versions are immutable; append a new version';
    END IF;
    released := true;
  END LOOP;
  IF NOT released OR old_rest IS DISTINCT FROM new_rest THEN
    RAISE EXCEPTION 'Master versions are immutable; append a new version';
  END IF;
  RETURN NEW;
END;
$$;

-- DELETE stays refused by the original function; UPDATE goes through the check above.
DROP TRIGGER immutable_operations_board_file ON operations_board_files;
CREATE TRIGGER immutable_operations_board_file BEFORE DELETE ON operations_board_files FOR EACH ROW EXECUTE FUNCTION prevent_master_version_mutation();
CREATE TRIGGER release_verified_operations_board_file BEFORE UPDATE ON operations_board_files FOR EACH ROW EXECUTE FUNCTION release_verified_file_copy('id', 'content');

DROP TRIGGER immutable_notification_email_attachment ON notification_email_attachments;
CREATE TRIGGER immutable_notification_email_attachment BEFORE DELETE ON notification_email_attachments FOR EACH ROW EXECUTE FUNCTION prevent_master_version_mutation();
CREATE TRIGGER release_verified_notification_email_attachment BEFORE UPDATE ON notification_email_attachments FOR EACH ROW EXECUTE FUNCTION release_verified_file_copy('notification_id', 'content');

DROP TRIGGER immutable_inventory_report_file ON inventory_report_files;
CREATE TRIGGER immutable_inventory_report_file BEFORE DELETE ON inventory_report_files FOR EACH ROW EXECUTE FUNCTION prevent_master_version_mutation();
CREATE TRIGGER release_verified_inventory_report_file BEFORE UPDATE ON inventory_report_files FOR EACH ROW EXECUTE FUNCTION release_verified_file_copy('id', 'content');

DROP TRIGGER immutable_survey_upload ON survey_uploads;
CREATE TRIGGER immutable_survey_upload BEFORE DELETE ON survey_uploads FOR EACH ROW EXECUTE FUNCTION prevent_master_version_mutation();
CREATE TRIGGER release_verified_survey_upload BEFORE UPDATE ON survey_uploads FOR EACH ROW EXECUTE FUNCTION release_verified_file_copy('id', 'content');

DROP TRIGGER immutable_inventory_material_evidence ON inventory_material_evidence;
CREATE TRIGGER immutable_inventory_material_evidence BEFORE DELETE ON inventory_material_evidence FOR EACH ROW EXECUTE FUNCTION prevent_master_version_mutation();
CREATE TRIGGER release_verified_inventory_material_evidence BEFORE UPDATE ON inventory_material_evidence FOR EACH ROW EXECUTE FUNCTION release_verified_file_copy('id', 'content');

DROP TRIGGER immutable_job_closure_evidence ON job_closure_evidence;
CREATE TRIGGER immutable_job_closure_evidence BEFORE DELETE ON job_closure_evidence FOR EACH ROW EXECUTE FUNCTION prevent_master_version_mutation();
CREATE TRIGGER release_verified_job_closure_evidence BEFORE UPDATE ON job_closure_evidence FOR EACH ROW EXECUTE FUNCTION release_verified_file_copy('id', 'content');

DROP TRIGGER immutable_po_document ON customer_po_documents;
CREATE TRIGGER immutable_po_document BEFORE DELETE ON customer_po_documents FOR EACH ROW EXECUTE FUNCTION prevent_master_version_mutation();
CREATE TRIGGER release_verified_po_document BEFORE UPDATE ON customer_po_documents FOR EACH ROW EXECUTE FUNCTION release_verified_file_copy('id', 'content');

DROP TRIGGER immutable_ubl_workflow_attachment ON ubl_workflow_attachments;
CREATE TRIGGER immutable_ubl_workflow_attachment BEFORE DELETE ON ubl_workflow_attachments FOR EACH ROW EXECUTE FUNCTION prevent_master_version_mutation();
CREATE TRIGGER release_verified_ubl_workflow_attachment BEFORE UPDATE ON ubl_workflow_attachments FOR EACH ROW EXECUTE FUNCTION release_verified_file_copy('id', 'content');

DROP TRIGGER immutable_ubl_survey_review_package ON ubl_survey_review_packages;
CREATE TRIGGER immutable_ubl_survey_review_package BEFORE DELETE ON ubl_survey_review_packages FOR EACH ROW EXECUTE FUNCTION prevent_master_version_mutation();
CREATE TRIGGER release_verified_ubl_survey_review_package BEFORE UPDATE ON ubl_survey_review_packages FOR EACH ROW EXECUTE FUNCTION release_verified_file_copy('id', 'xlsx', 'report_pdf');

-- The UBL source workbooks and proposals (seeded by migrations, small) keep their
-- bytes for now and stay fully immutable: their triggers are not changed.
