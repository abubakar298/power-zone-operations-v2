-- A submitted UBL survey package must still have its Excel file and summary PDF, but with
-- R2-only uploads (step 3) and released copies (step 4) the bytes may live in R2 instead of
-- the row. The old CHECK demanded the bytes in the row, which refused every submission once
-- R2-only uploads were on. It is replaced by a check at commit: each file is either in the
-- row or recorded in document_object_copies (written in the same transaction as the insert).
DO $$
DECLARE
  name text;
BEGIN
  FOR name IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'ubl_survey_review_packages'::regclass AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%xlsx IS NOT NULL%report_pdf IS NOT NULL%'
  LOOP
    EXECUTE format('ALTER TABLE ubl_survey_review_packages DROP CONSTRAINT %I', name);
  END LOOP;
END $$;

CREATE FUNCTION require_ubl_survey_package_files() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'Saved for combining' THEN
    RETURN NULL;
  END IF;
  IF (NEW.xlsx IS NULL AND NOT EXISTS (
        SELECT 1 FROM document_object_copies c
        WHERE c.source_table = 'ubl_survey_review_packages' AND c.source_column = 'xlsx' AND c.source_id = NEW.id::text))
     OR (NEW.report_pdf IS NULL AND NOT EXISTS (
        SELECT 1 FROM document_object_copies c
        WHERE c.source_table = 'ubl_survey_review_packages' AND c.source_column = 'report_pdf' AND c.source_id = NEW.id::text)) THEN
    RAISE EXCEPTION 'A submitted survey package needs its saved report and Excel file' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER ubl_survey_package_files_present
  AFTER INSERT ON ubl_survey_review_packages
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION require_ubl_survey_package_files();
