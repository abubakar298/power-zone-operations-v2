import type {Pool,PoolClient} from 'pg';
import {dispatchReconciliationEligibleSql} from './dispatch-reconciliation-eligibility.js';

export type DispatchSiteRemoval={
 dispatchId:string;
 siteId:string;
 number:string;
 batchNumber:string;
 removedAt:string;
 /** Operations cancelled the whole site (no batch trip involved); batchNumber is empty. */
 cancelled:boolean;
};

/** Nothing saved shows this DO's material reached or was used at the site. */
const nothingReachedSite=`   AND EXISTS(SELECT 1 FROM inventory_warehouse_operational_movements m WHERE m.dispatch_id=d.id AND m.kind='dispatch-out')
   AND NOT EXISTS(SELECT 1 FROM inventory_gate_pass_copies g
    WHERE g.document_kind='dispatch' AND g.document_id=d.id
     AND ((g.copy_kind='signed-customer' AND coalesce(d.snapshot->>'parent','false')<>'true') OR (g.copy_kind='customer-signoff' AND g.source_site_id::text=d.site_id)))
   AND NOT EXISTS(SELECT 1 FROM inventory_material_site_usage_versions u
    WHERE u.site_id::text=d.site_id AND (u.draft_id=d.draft_id
     OR u.draft_id::text=d.snapshot#>>'{combinedPlan,fixedDraftId}'
     OR u.draft_id::text=d.snapshot#>>'{combinedPlan,variableDraftId}')
    AND EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(u.snapshot->'lines','[]')) used
     JOIN inventory_material_dispatch_lines_active l ON l.dispatch_id=d.id AND l.line_key::text=used->>'lineKey'))
   AND NOT EXISTS(SELECT 1 FROM operations_board_versions evidence WHERE evidence.site_id=d.board_id AND (
     jsonb_array_length(coalesce(nullif(evidence.snapshot->'deliveries','null'::jsonb),'[]'::jsonb))>0
     OR evidence.snapshot->>'signedDo' IS NOT NULL
     OR evidence.snapshot->>'qcJob' IS NOT NULL
     OR evidence.snapshot#>>'{qc,signoff}' IS NOT NULL OR evidence.snapshot#>>'{qc,handover}' IS NOT NULL))
`;

/** The matching Operations site and batch revisions share a request key. Use the
 * prior stop and its exact Inventory references so a later plan cannot relabel an
 * earlier trip. A batch deletion is a separate action for correcting plans.
 */
export async function readDispatchSiteRemovals(db:Pool|PoolClient,dispatchIds:string[]):Promise<DispatchSiteRemoval[]>{
 if(!dispatchIds.length)return [];
 const {rows}=await db.query<DispatchSiteRemoval>(`
  WITH dispatch_sites AS (
   SELECT d.id,d.number,d.draft_id,d.created_at,d.snapshot,s->>'siteId' site_id,s->>'registeredSiteId' board_id, s->>'dispatchDate' scheduled_date
   FROM inventory_material_dispatches_active d
   CROSS JOIN LATERAL jsonb_array_elements(d.snapshot->'sites') s
   WHERE d.id=ANY($1::uuid[]) AND ${dispatchReconciliationEligibleSql}
     AND nullif(s->>'registeredSiteId','') IS NOT NULL
  ), batch_removals AS (
  SELECT DISTINCT ON (d.id,d.site_id)
   d.id AS "dispatchId",d.site_id AS "siteId",d.number,
   decision.number AS "batchNumber",removed.created_at::text AS "removedAt",false AS cancelled
  FROM dispatch_sites d
  JOIN operations_board_versions removed ON removed.site_id=d.board_id AND removed.action='Batch site cancelled'
  JOIN operations_board_batch_versions decision ON decision.request_key=removed.request_key
   AND decision.created_by=removed.created_by AND decision.request_sha256=removed.request_sha256
  JOIN operations_board_batch_versions prior ON prior.batch_id=decision.batch_id AND prior.version=decision.version-1
  JOIN LATERAL jsonb_array_elements(prior.snapshot->'stops') stop ON stop->>'siteId'=d.board_id
  WHERE coalesce(stop->>'kind',prior.snapshot->>'kind') IN ('delivery','both')
   AND prior.snapshot->>'deliveryDate' IS NOT NULL
   AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(decision.snapshot->'stops') kept WHERE kept->>'siteId'=d.board_id)
   AND upper(d.number)=ANY(regexp_split_to_array(
    upper(btrim(coalesce(prior.snapshot->>'inventoryReference','')||
      CASE WHEN decision.snapshot->>'deliveryDate'=prior.snapshot->>'deliveryDate'
           THEN ' '||coalesce(decision.snapshot->>'inventoryReference','') ELSE '' END)),
    '[[:space:],;/·]+'))
   AND (d.scheduled_date IS NULL OR d.scheduled_date=prior.snapshot->>'deliveryDate')
   AND d.created_at<=removed.created_at
   AND EXISTS(SELECT 1 FROM inventory_warehouse_operational_movements m
    WHERE m.dispatch_id=d.id AND m.kind='dispatch-out' AND m.created_at<=removed.created_at)
   AND NOT EXISTS(SELECT 1 FROM inventory_gate_pass_copies g
    WHERE g.document_kind='dispatch' AND g.document_id=d.id
     AND (g.copy_kind='signed-customer' OR (g.copy_kind='customer-signoff' AND g.source_site_id::text=d.site_id)))
   AND NOT EXISTS(SELECT 1 FROM inventory_gate_pass_copies g
    JOIN inventory_material_dispatches_active individual ON individual.id=g.document_id
    WHERE d.snapshot->>'parent'='true' AND g.document_kind='dispatch' AND g.copy_kind='signed-customer'
     AND individual.snapshot->>'parent'='false'
     AND individual.snapshot->'sites' @> jsonb_build_array(jsonb_build_object('registeredSiteId',d.board_id))
     AND (g.created_at AT TIME ZONE 'Asia/Karachi')::date::text BETWEEN prior.snapshot->>'deliveryDate' AND (removed.created_at AT TIME ZONE 'Asia/Karachi')::date::text)
   AND NOT EXISTS(SELECT 1 FROM inventory_material_site_usage_versions u
    WHERE u.site_id::text=d.site_id AND (u.draft_id=d.draft_id
     OR u.draft_id::text=d.snapshot#>>'{combinedPlan,fixedDraftId}'
     OR u.draft_id::text=d.snapshot#>>'{combinedPlan,variableDraftId}')
    AND EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(u.snapshot->'lines','[]')) used
     JOIN inventory_material_dispatch_lines_active l ON l.dispatch_id=d.id AND l.line_key::text=used->>'lineKey'))
   -- Protect archived versions as well as current evidence. An unscoped
   -- delivery or completion dated within this trip is ambiguous.
   AND NOT EXISTS(
    SELECT 1 FROM operations_board_versions evidence
    WHERE evidence.site_id=d.board_id AND (
     EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(nullif(evidence.snapshot->'deliveries','null'::jsonb),'[]'::jsonb)) delivery
      WHERE delivery->>'dispatchId'=d.id::text OR
       (delivery->>'deliveryDate'>=prior.snapshot->>'deliveryDate'
        AND delivery->>'deliveryDate'<=(removed.created_at AT TIME ZONE 'Asia/Karachi')::date::text
        AND (nullif(delivery->>'dispatchId','') IS NULL OR
         coalesce(d.snapshot->>'parent','false')='true')))
     OR (evidence.snapshot->>'signedDo' IS NOT NULL
      AND coalesce(nullif(evidence.snapshot->'deliveries','null'::jsonb),'[]'::jsonb)='[]'::jsonb
      AND evidence.snapshot->>'deliveryDate' BETWEEN prior.snapshot->>'deliveryDate' AND (removed.created_at AT TIME ZONE 'Asia/Karachi')::date::text)
     OR EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(nullif(evidence.snapshot->'documents','null'::jsonb),'[]'::jsonb)) doc
      WHERE doc->>'id' IN (d.board_id||':historical-delivery-documents',d.board_id||':historical-handover-documents')
       AND (coalesce(doc->>'evidenceDate',doc->>'date') IS NULL OR coalesce(doc->>'evidenceDate',doc->>'date') BETWEEN prior.snapshot->>'deliveryDate' AND (removed.created_at AT TIME ZONE 'Asia/Karachi')::date::text))
     OR coalesce(evidence.snapshot#>>'{qcJob,date}',evidence.snapshot#>>'{qc,signoff,date}',evidence.snapshot#>>'{qc,handover,date}') BETWEEN prior.snapshot->>'deliveryDate' AND (removed.created_at AT TIME ZONE 'Asia/Karachi')::date::text
    )
   )
  ORDER BY d.id,d.site_id,removed.created_at DESC
  )
  SELECT * FROM batch_removals
  UNION ALL (
  -- A site Operations cancelled outright (user request 15 Dec 2026): its posted DO goes to the
  -- return ledger like a removed trip, unless anything shows the material reached the site.
  SELECT d.id,d.site_id,d.number,'',cancel.created_at::text,true
  FROM dispatch_sites d
  JOIN LATERAL (SELECT v.snapshot FROM operations_board_versions v WHERE v.site_id=d.board_id ORDER BY v.version DESC LIMIT 1) latest ON latest.snapshot->>'cancelled'='true'
  JOIN LATERAL (SELECT min(v.created_at) created_at FROM operations_board_versions v WHERE v.site_id=d.board_id AND v.snapshot->>'cancelled'='true') cancel ON true
  WHERE NOT EXISTS(SELECT 1 FROM batch_removals r WHERE r."dispatchId"=d.id AND r."siteId"=d.site_id)
${nothingReachedSite}  )
  UNION ALL (
  -- A site taken off its batch (user rule, 22 Dec 2026): with no delivery planned or recorded, every DO that
  -- had left the warehouse by then is returned, even when the batch never named the DO.
  SELECT d.id,d.site_id,d.number,coalesce(removed.number,''),removed.created_at::text,false
  FROM dispatch_sites d
  JOIN LATERAL (SELECT v.snapshot FROM operations_board_versions v WHERE v.site_id=d.board_id ORDER BY v.version DESC LIMIT 1) latest
   ON latest.snapshot->>'cancelled' IS DISTINCT FROM 'true' AND latest.snapshot->>'completed' IS DISTINCT FROM 'true' AND latest.snapshot->>'stage' IN ('received','awaiting')
   AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(nullif(latest.snapshot->'planningBatches','null'::jsonb),'[]'::jsonb)) batch
    CROSS JOIN LATERAL jsonb_array_elements(batch->'stops') stop WHERE stop->>'siteId'=d.board_id AND coalesce(stop->>'kind',batch->>'kind')<>'labour')
  JOIN LATERAL (SELECT e.created_at,(SELECT b.number FROM operations_board_batch_versions b JOIN operations_board_versions v ON v.request_key=b.request_key WHERE v.site_id=e.site_id AND v.version=e.site_version LIMIT 1) number
   FROM operations_board_events e WHERE e.site_id=d.board_id AND e.kind IN ('Batch site cancelled','Batch deleted','Batch delivery cancelled') ORDER BY e.created_at DESC LIMIT 1) removed ON true
  WHERE NOT EXISTS(SELECT 1 FROM batch_removals r WHERE r."dispatchId"=d.id AND r."siteId"=d.site_id)
   AND EXISTS(SELECT 1 FROM inventory_warehouse_operational_movements m WHERE m.dispatch_id=d.id AND m.kind='dispatch-out' AND m.created_at<=removed.created_at)
${nothingReachedSite}  )
 `,[[...new Set(dispatchIds)]]);
 return rows;
}

/** Usage is saved per preparation/site/line. Waive it only when every issue
 * of that line on the preparation matches the removal for that site.
 */
export function removedSitesForLine(removals:DispatchSiteRemoval[],dispatchIds:string[],siteIds:string[]){
 return dispatchIds.length?siteIds.filter(siteId=>dispatchIds.every(dispatchId=>
  removals.some(removal=>removal.dispatchId===dispatchId&&removal.siteId===siteId))):[];
}
