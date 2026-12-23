-- C&I quotations below the minimum price (owner request, 22 December 2026).
-- Coordination may now save them; only Management can approve them. The approval notification and its email say so.
-- Only the fact is added, never the price (notification_events is costing-free).
ALTER VIEW notification_events RENAME TO before_cni_below_minimum_events;
CREATE VIEW notification_events AS
SELECT e.source_key,e.entity_key,e.kind,
 CASE WHEN e.kind='Approval requested' AND e.source_key IN(
   SELECT 'cni:'||a.id FROM cni_proposal_actions a JOIN cni_proposal_versions v ON v.id=a.version_id
   WHERE v.snapshot#>>'{pricing,belowMinimumPrice}'='true')
  THEN 'BELOW MINIMUM PRICE | '||e.reference ELSE e.reference END AS reference,
 e.actor_id,e.created_at,e.owner_id,e.audience,e.target,e.actionable
FROM before_cni_below_minimum_events e;
