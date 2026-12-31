-- Operations moves from Moaz to Hamza Mir, who keeps Procurement (owner request, 31 December 2026).
-- Access only: sites, batches, saved history and past approvals are not changed.
-- Hamza Mir is the one active Operations account of that name that already buys for Procurement (migration 101).
-- Without exactly one match nothing changes, so Operations is never left without a head.
CREATE TEMP TABLE operations_handover ON COMMIT DROP AS
SELECT m.id AS old_id, h.id AS new_id, a.granted_by,
 'Owner request: Operations handed over from Moaz to Hamza Mir (31 December 2026)'::text AS reason
FROM users m
JOIN operations_board_access a ON a.user_id=m.id AND a.kind='head'
JOIN users h ON h.active AND h.role='Operations' AND h.id<>m.id
 AND regexp_replace(lower(h.display_name),'[^a-z]','','g')='hamzamir'
 AND EXISTS(SELECT 1 FROM procurement_access p WHERE p.user_id=h.id AND p.capability='buyer')
WHERE m.email='moaz@powerzone.com.pk';
DELETE FROM operations_handover WHERE (SELECT count(*) FROM operations_handover)<>1;

-- Hamza Mir becomes the Operations head: all sites and teams. An earlier team-only assignment is replaced.
INSERT INTO operations_board_access(user_id,kind,team,granted_by)
SELECT new_id,'head',NULL,granted_by FROM operations_handover
ON CONFLICT(user_id) DO UPDATE SET kind='head',team=NULL,granted_by=EXCLUDED.granted_by,granted_at=now();
INSERT INTO operations_boq_viewers(user_id,granted_reason)
SELECT new_id,reason FROM operations_handover ON CONFLICT(user_id) DO NOTHING;

-- Notices sent to the Operations head follow the job. Route versions are append-only.
INSERT INTO operations_notification_route_versions(audience,user_id,version,active,reviewed_by,reason)
SELECT r.audience,h.new_id,
 1+COALESCE((SELECT max(v.version) FROM operations_notification_route_versions v WHERE v.audience=r.audience AND v.user_id=h.new_id),0),
 true,r.reviewed_by,h.reason
FROM operations_handover h JOIN operations_notification_routes_current r ON r.user_id=h.old_id AND r.active AND r.audience='operations-head';
INSERT INTO operations_notification_route_versions(audience,user_id,version,active,reviewed_by,reason)
SELECT r.audience,r.user_id,r.version+1,false,r.reviewed_by,h.reason
FROM operations_handover h JOIN operations_notification_routes_current r ON r.user_id=h.old_id AND r.active;

-- Moaz keeps no Operations or Procurement access. The account and its history stay.
DELETE FROM operations_boq_viewers WHERE user_id IN(SELECT old_id FROM operations_handover);
DELETE FROM operations_board_access WHERE user_id IN(SELECT old_id FROM operations_handover);
DELETE FROM procurement_access WHERE user_id IN(SELECT old_id FROM operations_handover);

INSERT INTO audit_log(user_id,action,target_user_id)
SELECT NULL::uuid,'operations.handover.granted:head,boq-details',new_id FROM operations_handover
UNION ALL SELECT NULL::uuid,'operations.handover.removed:operations,procurement',old_id FROM operations_handover;
