-- UBL branches without a code yet share 0999 (owner request, 23 December 2026). A quotation sale marked
-- UBL-QUOTATION is one open order per branch name instead of one per code. Every other record keeps the rule it had:
-- one open order per customer and code, with the UBL UPS exception of migration 099.
-- Only the index rule changes; no saved record is rewritten.
DROP INDEX project_workflow_active_site;
CREATE UNIQUE INDEX project_workflow_active_site ON project_workflow_records(customer_id,lower(site_code))
WHERE stage NOT IN('issued','declined')
 AND NOT COALESCE(site_code='0999' AND route='direct-framework' AND data->>'sharedConstructionBranch'='UBL-UPS',false)
 AND NOT COALESCE(site_code='0999' AND route='quick-quote' AND data->>'sharedConstructionBranch'='UBL-QUOTATION',false);
CREATE UNIQUE INDEX project_workflow_active_shared_quotation ON project_workflow_records(customer_id,lower(site_name))
WHERE stage NOT IN('issued','declined') AND site_code='0999' AND route='quick-quote' AND data->>'sharedConstructionBranch'='UBL-QUOTATION';
