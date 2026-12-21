-- R2 step 4 for project workflow files (missed by migration 328: this table's lock is made
-- in a loop in migration 059). Same split as the other file tables: DELETE stays refused;
-- UPDATE is allowed only to empty the file bytes when document_object_copies holds a copy
-- with the same sha256 and size (release_verified_file_copy, migration 328). Every other
-- change is still refused.
DROP TRIGGER immutable_project_workflow_files ON project_workflow_files;
CREATE TRIGGER immutable_project_workflow_files BEFORE DELETE ON project_workflow_files FOR EACH ROW EXECUTE FUNCTION prevent_master_version_mutation();
CREATE TRIGGER release_verified_project_workflow_file BEFORE UPDATE ON project_workflow_files FOR EACH ROW EXECUTE FUNCTION release_verified_file_copy('id', 'content');
