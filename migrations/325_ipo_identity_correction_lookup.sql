-- Lists now show the PO from a Management "IPO site identity correction" (14 December 2026).
-- Each listed IPO looks up its latest correction note; this small index keeps that lookup quick. Add-only.
CREATE INDEX IF NOT EXISTS project_workflow_documents_ipo_correction ON project_workflow_documents((snapshot->>'ipoId'),created_at DESC,version DESC)
 WHERE kind IN ('IPO branch code correction','IPO site identity correction');
