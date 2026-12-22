-- Cancelled or delayed sites (user request, 22 December 2026).
-- Operations takes the site off its batch -> the Inventory head is told -> the material on its signed DO comes
-- back on an approved Return IGP -> the Inventory head deletes that DO -> Operations can cancel or replan the site.
-- A signed DO is never edited or removed: its deletion is one append-only row here. Its lines, signed copies,
-- stock OUT and stock IN all stay saved. Only a DO whose every line is back in the warehouse qualifies.
CREATE TABLE inventory_returned_dispatch_closures (
 dispatch_id uuid PRIMARY KEY REFERENCES inventory_material_dispatches(id),
 reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 3 AND 2000),
 request_key uuid NOT NULL UNIQUE,
 closed_by uuid NOT NULL REFERENCES users(id),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER immutable_inventory_returned_dispatch_closure BEFORE UPDATE OR DELETE ON inventory_returned_dispatch_closures FOR EACH ROW EXECUTE FUNCTION prevent_master_version_mutation();
CREATE FUNCTION guard_returned_dispatch_closure() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM inventory_warehouse_operational_movements m WHERE m.dispatch_id=NEW.dispatch_id AND m.kind='dispatch-out')
  OR EXISTS(SELECT 1 FROM inventory_material_dispatch_lines l WHERE l.dispatch_id=NEW.dispatch_id
   AND l.quantity<>coalesce((SELECT sum(r.quantity) FROM inventory_material_receipt_lines r WHERE r.dispatch_id=l.dispatch_id AND r.line_key=l.line_key),0))
 THEN RAISE EXCEPTION 'Only a DO whose material is fully returned can be closed'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER validated_returned_dispatch_closure BEFORE INSERT ON inventory_returned_dispatch_closures FOR EACH ROW EXECUTE FUNCTION guard_returned_dispatch_closure();

-- Same view as migration 307, without the DOs deleted after their full return.
CREATE OR REPLACE VIEW inventory_material_dispatches_active AS
SELECT d.id,d.number,d.draft_id,d.draft_version,d.source_sha256,d.warehouse,
  CASE WHEN d.number IN ('CPZ-DO-815','CPZ-DO-816')
    AND d.warehouse='Lahore warehouse'
    AND d.snapshot->>'historical'='true'
    AND d.snapshot->>'siteId'='registered-UBL:SOLAR:349'
  THEN jsonb_set(d.snapshot,'{lines}',(
    SELECT jsonb_agg(
      CASE WHEN jsonb_typeof(l.line->'sites') IS NOT DISTINCT FROM 'array'
        THEN l.line
        ELSE l.line || jsonb_build_object('sites',jsonb_build_array(d.snapshot->>'siteId'))
      END ORDER BY l.ordinal
    )
    FROM jsonb_array_elements(d.snapshot->'lines') WITH ORDINALITY l(line,ordinal)
  ))
  ELSE d.snapshot END AS snapshot,
  d.request_key,d.request_fingerprint,d.created_by,d.created_at
FROM inventory_material_dispatches d
WHERE coalesce(d.snapshot->>'cancelled','false')<>'true'
 AND NOT EXISTS(SELECT 1 FROM inventory_returned_dispatch_closures closure WHERE closure.dispatch_id=d.id);

-- One open notice per DO for the Inventory head. It resolves when the DO is deleted or the site is planned for
-- delivery again. A Parent DO keeps serving its other sites, so its notice is for information only. Only removals after this release: no backdated notices.
ALTER VIEW notification_events RENAME TO before_returned_do_closure_events;
CREATE VIEW notification_events AS SELECT * FROM before_returned_do_closure_events
UNION ALL
SELECT 'return-required:'||r.dispatch_id||':'||r.event_id||':'||u.id,'return-required:'||r.dispatch_id,'Return material of removed site',
 left(concat_ws(' | ',r.number,r.warehouse,r.ipo,r.site_name,r.detail),1000),r.created_by,r.created_at,u.id,'assigned'::text,jsonb_build_object('path','/inventory'),r.single_site
FROM (
 SELECT DISTINCT ON(d.id) d.id AS dispatch_id,d.number,d.warehouse,jsonb_array_length(d.snapshot->'sites')=1 AS single_site,e.id AS event_id,e.created_by,e.created_at,
  v.snapshot->>'ipo' AS ipo,v.snapshot->>'name' AS site_name,v.snapshot->'history'->-1->>'description' AS detail
 FROM operations_board_events e
 JOIN operations_board_versions v ON v.site_id=e.site_id AND v.version=e.site_version
 JOIN LATERAL(SELECT snapshot FROM operations_board_versions WHERE site_id=e.site_id ORDER BY version DESC LIMIT 1) latest ON true
 JOIN inventory_material_dispatches_active d ON EXISTS(SELECT 1 FROM jsonb_array_elements(d.snapshot->'sites') s
  WHERE s->>'registeredSiteId'=e.site_id OR (nullif(s->>'registeredSiteId','') IS NULL AND s->>'siteId'=v.snapshot#>>'{origin,ipoId}'))
 WHERE e.kind IN('Batch site cancelled','Batch deleted','Batch delivery cancelled','Site cancelled')
  AND e.created_at>=(SELECT applied_at FROM schema_migrations WHERE name='334_returned_do_closures.sql')
  AND EXISTS(SELECT 1 FROM inventory_warehouse_operational_movements m WHERE m.dispatch_id=d.id AND m.kind='dispatch-out' AND m.created_at<=e.created_at)
  AND latest.snapshot->>'completed' IS DISTINCT FROM 'true'
  AND jsonb_array_length(CASE WHEN jsonb_typeof(latest.snapshot->'deliveries')='array' THEN latest.snapshot->'deliveries' ELSE '[]'::jsonb END)=0
  AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(latest.snapshot->'planningBatches')='array' THEN latest.snapshot->'planningBatches' ELSE '[]'::jsonb END) batch
   CROSS JOIN LATERAL jsonb_array_elements(batch->'stops') stop WHERE stop->>'siteId'=e.site_id AND coalesce(stop->>'kind',batch->>'kind')<>'labour')
 ORDER BY d.id,e.created_at DESC,e.id
) r
JOIN inventory_material_access a ON a.warehouse=r.warehouse AND a.capability='head'
JOIN users u ON u.id=a.user_id AND u.active AND u.role='Inventory'
UNION ALL
-- The Operations head hears that the DO no longer holds the site.
SELECT 'returned-do:'||e.id||':'||u.id,'returned-do:'||e.site_id,'Returned DO deleted',
 left(concat_ws(' | ',v.snapshot->>'ipo',v.snapshot->>'name',v.snapshot->'history'->-1->>'description'),1000),e.created_by,e.created_at,u.id,'assigned'::text,
 jsonb_build_object('path','/operations/sites/'||replace(replace(replace(e.site_id,'%','%25'),':','%3A'),'/','%2F')),false
FROM operations_board_events e
JOIN operations_board_versions v ON v.site_id=e.site_id AND v.version=e.site_version
JOIN operations_board_access a ON a.kind='head'
JOIN users u ON u.id=a.user_id AND u.active AND u.role='Operations'
WHERE e.kind='Returned DO deleted';

INSERT INTO notification_types(kind,title,email_enabled) VALUES
 ('Return material of removed site','Return material of removed site',true),
 ('Returned DO deleted','Returned DO deleted',true) ON CONFLICT(kind) DO NOTHING;
