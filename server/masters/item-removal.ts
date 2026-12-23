import {Decimal} from 'decimal.js';
import type {Pool, PoolClient} from 'pg';
import {z} from 'zod';
import {transaction} from '../db/transaction.js';
import {HttpError} from '../http/errors.js';
import {warehousePositions} from '../inventory/warehouse-ledger.js';
import {reviewedWarehouseReference} from '../inventory/warehouse-reference.js';
import {fixedItemIds} from './fixed-item-ids.js';

export const removeItemSchema = z.object({
  itemId: z.string().min(1).max(200),
  version: z.number().int().positive(),
  reason: z.string().trim().min(5).max(2000),
  requestKey: z.uuid(),
}).strict();

type Item = {item_id: string; version: number; rate_key: string | null; payload: any};
/** ids: the Item ID and its old names. keys: the same plus its price-list key, when no other Item ID shares that key. */
type Names = {ids: string[]; keys: string[]};

/** "Delete item" on Databases (user, 23 Dec 2026), for duplicate and wrong entries. The catalogue row is never erased:
 * an append-only inventory_item_removals row takes the item out of lists and pickers for new work, while saved
 * documents, stock and purchase records still resolve it. Refused, with every reason, while open work needs the item. */
export async function removeCatalogueItem(pool: Pool, actor: string, raw: unknown) {
  const parsed = removeItemSchema.safeParse(raw);
  if (!parsed.success) throw new HttpError(400, 'Enter why this item should be deleted (at least 5 characters).');
  const input = parsed.data;
  return transaction(pool, async c => {
    await c.query('SELECT pg_advisory_xact_lock(742019002)');
    const user = (await c.query('SELECT active,role FROM users WHERE id=$1 FOR SHARE', [actor])).rows[0];
    if (!user?.active || !['Admin', 'Management', 'Coordinator'].includes(user.role))
      throw new HttpError(403, 'Only Coordination, Management or Admin can delete an item.');
    const replay = (await c.query('SELECT item_id,removed_by,removed_at FROM inventory_item_removals WHERE request_key=$1', [input.requestKey])).rows[0];
    if (replay) {
      if (replay.item_id !== input.itemId || replay.removed_by !== actor) throw new HttpError(409, 'This request belongs to another item. Close the window and try again.');
      return {item_id: replay.item_id as string, removed_at: replay.removed_at};
    }
    const item = (await c.query('SELECT item_id,version,rate_key,payload FROM inventory_catalogue_in_use WHERE item_id=$1', [input.itemId])).rows[0] as Item | undefined;
    if (!item) {
      const removed = await removedItem(c, input.itemId);
      throw removed ? new HttpError(409, `${removed.itemId} was already deleted on ${removed.on} by ${removed.by}.`) : new HttpError(404, 'Item ID not found.');
    }
    if (item.version !== input.version) throw new HttpError(409, 'This item changed. Refresh and try again.');
    const uses = await openUses(c, item);
    if (uses.length) throw new HttpError(409, `${item.item_id} is still in use, so it cannot be deleted. ${uses.join(' ')}`);
    const description = item.payload.commercialDescription || item.payload.technicalDescription || item.item_id;
    const saved = (await c.query('INSERT INTO inventory_item_removals(item_id,item_version,description,reason,removed_by,request_key) VALUES($1,$2,$3,$4,$5,$6) RETURNING item_id,removed_at',
      [item.item_id, item.version, description, input.reason, actor, input.requestKey])).rows[0];
    await c.query('INSERT INTO audit_log(user_id,action) VALUES($1,$2)', [actor, 'master.catalogue-item.removed:' + JSON.stringify({itemId: item.item_id, version: item.version, description, reason: input.reason})]);
    return saved as {item_id: string; removed_at: Date};
  });
}

/** The removal of this Item ID (any capitals), or of an item that had it as an old name or price-list key. */
export async function removedItem(c: Pool | PoolClient, id: string) {
  const row = (await c.query(`SELECT r.item_id,r.reason,to_char(r.removed_at AT TIME ZONE 'Asia/Karachi','DD Mon YYYY') AS on,u.display_name AS by
    FROM inventory_item_removals r JOIN users u ON u.id=r.removed_by LEFT JOIN inventory_catalogue_final_current i ON i.item_id=r.item_id
    WHERE lower($1) IN(lower(r.item_id),lower(i.rate_key)) OR EXISTS(SELECT 1 FROM inventory_item_aliases_current a WHERE a.item_id=r.item_id AND lower(btrim(a.alias))=lower($1))
    ORDER BY lower(r.item_id)=lower($1) DESC LIMIT 1`, [id.trim()])).rows[0];
  return row ? {itemId: row.item_id as string, reason: row.reason as string, on: row.on as string, by: row.by as string} : undefined;
}

const listed = (values: string[]) => {
  const names = [...new Set(values)];
  return names.slice(0, 3).join(', ') + (names.length > 3 ? ` and ${names.length - 3} more` : '');
};

async function openUses(c: PoolClient, item: Item): Promise<string[]> {
  const aliases = (await c.query(`SELECT alias FROM inventory_item_aliases_current WHERE item_id=$1 AND alias NOT IN(SELECT item_id FROM inventory_catalogue_in_use)
    UNION SELECT old_id FROM inventory_final_stock_aliases WHERE item_id=$1 AND old_id NOT IN(SELECT item_id FROM inventory_catalogue_in_use)`, [item.item_id])).rows.map(r => r.alias as string);
  const ids = [...new Set([item.item_id, ...aliases])];
  const sharing = item.rate_key ? (await c.query('SELECT item_id,payload FROM inventory_catalogue_in_use WHERE rate_key=$1 AND item_id<>$2', [item.rate_key, item.item_id])).rows : [];
  const names: Names = {ids, keys: item.rate_key && !sharing.length ? [...new Set([...ids, item.rate_key])] : ids};
  const sites = await openSites(c);
  return [
    ...await portalRules(c, item, sharing, names),
    ...await stockUse(c, names),
    ...await deliveryUse(c, names, sites),
    ...await quotationUse(c, names, sites),
    ...await purchaseUse(c, names),
  ];
}

/** Items the software, a costing profile or a bank agreement picks by itself. */
async function portalRules(c: PoolClient, item: Item, sharing: {payload: any}[], {ids}: Names) {
  const fixed = [...fixedItemIds].some(id => ids.some(name => name.toLowerCase() === id.toLowerCase()));
  const profile = (await c.query(`SELECT 1 FROM engineering_profiles_current WHERE jsonb_path_exists(payload,'$.** ? (@ == $ids[*])',jsonb_build_object('ids',$1::jsonb))
    UNION ALL SELECT 1 FROM project_framework_current WHERE jsonb_path_exists(payload,'$.** ? (@ == $ids[*])',jsonb_build_object('ids',$1::jsonb)) LIMIT 1`, [JSON.stringify(ids)])).rowCount;
  if (fixed || profile) return ['The portal picks this item by itself for standard BOQs, bank jobs or DOs.'];
  if (!item.rate_key || item.rate_key === item.item_id) return [];
  // A standard costing rate finds its Item ID by brand; the last one of a brand would leave new BOQ lines without an ID.
  const standard = (await c.query('SELECT 1 FROM item_master WHERE key=$1 AND default_category IS NULL AND pricing_basis<>\'selling\'', [item.rate_key])).rowCount;
  const brandLeft = sharing.some(other => other.payload.brandCategory === item.payload.brandCategory);
  return standard && !brandLeft ? [`It is the only Item ID for the costing rate "${item.rate_key}" (${item.payload.brandCategory || 'no brand'}).`] : [];
}

async function stockUse(c: PoolClient, {ids, keys}: Names) {
  const uses: string[] = [], reference = await reviewedWarehouseReference(c);
  const authority = new Map<string, string>((await c.query('SELECT warehouse,source_sha256 FROM inventory_warehouse_authority_current')).rows.map(r => [r.warehouse, r.source_sha256]));
  for (const source of new Set([...authority.values(), ...(reference ? [reference] : [])]))
    for (const {baseline, currentClosing, sourceSha256} of await warehousePositions(c, source)) {
      if (!ids.includes(baseline.itemId) || (authority.get(baseline.warehouse) ?? reference) !== sourceSha256) continue;
      if (currentClosing === null) uses.push(`${baseline.warehouse} has not counted its stock yet: Inventory must record it as zero first.`);
      else if (!new Decimal(currentClosing).isZero()) uses.push(`${baseline.warehouse} has ${new Decimal(currentClosing).toString()} ${baseline.unit} in stock.`);
    }
  if (!authority.size && (await c.query(`SELECT 1 FROM stock_on_hand_entries e WHERE item_key=ANY($1::text[]) AND quantity>0
      AND created_at>=coalesce((SELECT max(created_at) FROM stock_on_hand_entries WHERE kind='count' AND item_key=e.item_key),'-infinity') LIMIT 1`, [keys])).rowCount)
    uses.push('The Store stock list still has a quantity of it.');
  const minimums = (await c.query(`SELECT warehouse FROM (SELECT DISTINCT ON(warehouse,item_id,unit) warehouse,minimum FROM inventory_minimum_stock_versions WHERE item_id=ANY($1::text[]) ORDER BY warehouse,item_id,unit,version DESC) m WHERE minimum>0`, [ids])).rows;
  if (minimums.length) uses.push(`A minimum stock is set for it: ${listed(minimums.map(r => r.warehouse))}.`);
  const transfers = (await c.query(`SELECT t.number FROM inventory_warehouse_transfer_lines l JOIN inventory_warehouse_transfers t ON t.id=l.transfer_id WHERE l.item_id=ANY($1::text[])
    AND l.quantity>coalesce((SELECT sum(r.quantity) FROM inventory_warehouse_transfer_receipt_lines r WHERE r.transfer_id=l.transfer_id AND r.line_key=l.line_key),0) ORDER BY t.created_at`, [ids])).rows;
  if (transfers.length) uses.push(`Warehouse transfer not received yet: ${listed(transfers.map(r => r.number))}.`);
  const temporary = (await c.query(`SELECT d.number FROM inventory_temporary_documents d WHERE EXISTS(SELECT 1 FROM jsonb_array_elements(d.snapshot->'lines') l WHERE btrim(l->>'itemId')=ANY($1::text[]))
    AND coalesce(d.snapshot->>'detailsConfirmed','false')<>'true' AND NOT EXISTS(SELECT 1 FROM inventory_temporary_inward_postings p WHERE p.document_id=d.id)
    AND NOT EXISTS(SELECT 1 FROM inventory_temporary_do_replacements r WHERE r.temporary_document_id=d.id) ORDER BY d.created_at`, [ids])).rows;
  if (temporary.length) uses.push(`Temporary inventory document still open: ${listed(temporary.map(r => r.number))}.`);
  if ((await c.query(`SELECT 1 FROM inventory_material_replacement_cases k WHERE k.item_id=ANY($1::text[]) AND (
      k.replacement_quantity>coalesce((SELECT sum(quantity) FROM inventory_material_replacement_dispatches WHERE case_id=k.id),0)
      OR coalesce(k.expected_return_quantity,0)>coalesce((SELECT sum(quantity) FROM inventory_material_replacement_returns WHERE case_id=k.id),0)
      OR (SELECT coalesce(sum(quantity),0) FROM inventory_material_replacement_returns WHERE case_id=k.id)>(SELECT coalesce(sum(quantity),0) FROM inventory_material_replacement_usable_releases WHERE case_id=k.id)) LIMIT 1`, [ids])).rowCount)
    uses.push('A material replacement case for it is still open.');
  return uses;
}

type Sites = {ipoOpen: (ipoId: string) => boolean; siteOpen: (site: {registeredSiteId?: string | null; siteId?: string}) => boolean};
/** Work on a site is finished once Operations completed or cancelled it. A site Operations does not know counts as open. */
async function openSites(c: PoolClient): Promise<Sites> {
  const boards = new Map<string, boolean>(), ipos = new Map<string, boolean>();
  for (const row of (await c.query(`SELECT site_id,ipo,NOT done AS open FROM (SELECT DISTINCT ON(site_id) site_id,snapshot#>>'{origin,ipoId}' AS ipo,
      coalesce(snapshot->>'completed','')='true' OR coalesce(snapshot->>'cancelled','')='true' OR coalesce(snapshot->>'superseded','') NOT IN('','false') OR coalesce(snapshot->>'stage','')='completed' AS done
      FROM operations_board_versions ORDER BY site_id,version DESC) b`)).rows) {
    boards.set(row.site_id, row.open);
    if (row.ipo) ipos.set(row.ipo, ipos.get(row.ipo) === true || row.open);
  }
  const closed = new Set((await c.query(`SELECT ipo_id::text AS id FROM site_workflow GROUP BY ipo_id HAVING bool_and(stage='closed')
    UNION SELECT ipo_id::text FROM archived_sample_ipos WHERE restored_at IS NULL
    UNION SELECT jsonb_array_elements_text(records->'localPreviewDocumentIds') FROM test_workflow_archives WHERE jsonb_typeof(records->'localPreviewDocumentIds')='array'`)).rows.map(r => r.id as string));
  const ipoOpen = (id: string) => !closed.has(id) && (ipos.get(id) ?? true);
  return {ipoOpen, siteOpen: site => (site.registeredSiteId ? boards.get(site.registeredSiteId) : undefined) ?? ipoOpen(String(site.siteId ?? ''))};
}

async function deliveryUse(c: PoolClient, {ids}: Names, {siteOpen}: Sites) {
  const uses: string[] = [], openSite = (snapshot: any) => (snapshot.sites ?? []).filter(siteOpen).map((s: any) => String(s.siteName ?? 'a site'));
  const dos = (await c.query(`SELECT DISTINCT d.number,d.snapshot,EXISTS(SELECT 1 FROM inventory_signed_dispatch_pending p WHERE p.document_kind='dispatch' AND p.document_id=d.id
      AND NOT EXISTS(SELECT 1 FROM inventory_signed_dispatch_postings s WHERE s.document_kind='dispatch' AND s.document_id=d.id)) AS unsigned
    FROM inventory_material_dispatch_lines_active l JOIN inventory_material_dispatches_active d ON d.id=l.dispatch_id WHERE l.item_id=ANY($1::text[]) ORDER BY d.number`, [ids])).rows;
  const open = dos.filter(d => d.unsigned || openSite(d.snapshot).length);
  if (open.length) uses.push(`On a DO whose site is not finished: ${listed(open.map(d => d.number))}.`);
  const plans = (await c.query(`SELECT snapshot FROM (SELECT DISTINCT ON(draft_id) snapshot FROM inventory_material_draft_versions ORDER BY draft_id,version DESC) v
    WHERE EXISTS(SELECT 1 FROM jsonb_array_elements(v.snapshot->'lines') l WHERE l->>'itemId'=ANY($1::text[]))`, [ids])).rows.flatMap(r => openSite(r.snapshot));
  if (plans.length) uses.push(`On the material plan of ${listed(plans)}.`);
  return uses;
}

async function quotationUse(c: PoolClient, {ids, keys}: Names, {ipoOpen}: Sites) {
  const uses: string[] = [], samples = `(SELECT jsonb_array_elements_text(records->'localPreviewDocumentIds') FROM test_workflow_archives WHERE jsonb_typeof(records->'localPreviewDocumentIds')='array')`;
  // A BOQ line names the Item ID; before one is matched it carries only the price-list key.
  const lines = (snapshot: string) => `EXISTS(SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(${snapshot}->'lines')='array' THEN ${snapshot}->'lines' ELSE '[]' END) l WHERE l->>'itemId'=ANY($1::text[]) OR l->>'itemId' IS NULL AND l->>'key'=ANY($2::text[]))`;
  const chosen = (path: string, among: string) => `EXISTS(SELECT 1 FROM jsonb_path_query(d.inputs,'${path}') k WHERE k#>>'{}'=ANY(${among}::text[]))`;
  const typed = [chosen('$.directProducts[*].key', '$2'), chosen('$.additionalItem.itemId', '$1'), chosen('$.additionalItems[*].itemId', '$1')].join(' OR ');
  const drafts = (await c.query(`SELECT d.inputs->>'siteName' AS site FROM survey_drafts d LEFT JOIN LATERAL(SELECT s.snapshot,v.outcome FROM boq_review_submissions s LEFT JOIN boq_review_decisions v ON v.submission_id=s.id WHERE s.draft_id=d.id ORDER BY s.draft_version DESC LIMIT 1) s ON true
    WHERE NOT EXISTS(SELECT 1 FROM boq_draft_finalizations f WHERE f.draft_id=d.id)
    AND NOT EXISTS(SELECT 1 FROM quotation_revision_requests q JOIN quotation_revision_closures x ON x.request_id=q.id WHERE q.draft_id=d.id)
    AND (${typed} OR s.snapshot IS NOT NULL AND s.outcome IS NULL AND ${lines('s.snapshot')}) ORDER BY d.updated_at DESC`, [ids, keys])).rows;
  if (drafts.length) uses.push(`On an open BOQ draft: ${listed(drafts.map(r => r.site || 'site not named'))}.`);
  // Not sold yet: the latest BOQ revision, until it is marked Not needed or its quotations are archived.
  const boqs = (await c.query(`SELECT r.number FROM (SELECT DISTINCT ON(boq_id) * FROM boq_revisions ORDER BY boq_id,revision DESC) r WHERE ${lines('r.snapshot')}
    AND NOT EXISTS(SELECT 1 FROM boq_retirements x WHERE x.revision_id=r.id) AND r.id::text NOT IN ${samples}
    AND NOT EXISTS(SELECT 1 FROM internal_purchase_orders i JOIN boq_revisions f ON f.id::text=i.snapshot->>'boqRevisionId' WHERE f.boq_id=r.boq_id)
    AND (NOT EXISTS(SELECT 1 FROM quotation_versions q JOIN boq_revisions f ON f.id=q.boq_revision_id WHERE f.boq_id=r.boq_id)
      OR EXISTS(SELECT 1 FROM quotation_versions q JOIN boq_revisions f ON f.id=q.boq_revision_id WHERE f.boq_id=r.boq_id AND q.id::text NOT IN ${samples}
        AND NOT EXISTS(SELECT 1 FROM quotation_archives_current a WHERE a.quotation_id=q.id AND a.archived))) ORDER BY r.created_at DESC`, [ids, keys])).rows;
  if (boqs.length) uses.push(`On a BOQ or quotation not yet confirmed as a sale: ${listed(boqs.map(r => r.number))}.`);
  const cabinets = (await c.query(`SELECT v.number FROM (SELECT DISTINCT ON(proposal_id) * FROM cni_proposal_versions ORDER BY proposal_id,version DESC) v
    WHERE jsonb_path_exists(v.snapshot,'$.** ? (@.itemId == $ids[*])',jsonb_build_object('ids',to_jsonb($1::text[]))) AND v.id::text NOT IN ${samples} AND v.proposal_id::text NOT IN ${samples}
    AND NOT EXISTS(SELECT 1 FROM quotation_archives_current a WHERE a.cni_proposal_id=v.proposal_id AND a.archived)
    AND NOT EXISTS(SELECT 1 FROM internal_purchase_orders i WHERE i.snapshot->>'cniProposalId'=v.proposal_id::text)
    AND NOT EXISTS(SELECT 1 FROM project_workflow_records w WHERE w.data->>'cniProposalId'=v.proposal_id::text AND w.data->>'ipoId' IS NOT NULL) ORDER BY v.created_at DESC`, [ids])).rows;
  if (cabinets.length) uses.push(`On a C&I quotation not yet confirmed as a sale: ${listed(cabinets.map(r => r.number))}.`);
  const ipos = (await c.query(`SELECT i.id::text AS id,i.number FROM internal_purchase_orders i LEFT JOIN boq_revisions r ON r.id::text=i.snapshot->>'boqRevisionId'
    WHERE jsonb_path_exists(i.snapshot,'$.** ? (@.itemId == $ids[*])',jsonb_build_object('ids',to_jsonb($1::text[]))) OR r.id IS NOT NULL AND ${lines('r.snapshot')} ORDER BY i.created_at DESC`, [ids, keys])).rows.filter(r => ipoOpen(r.id));
  if (ipos.length) uses.push(`On an IPO whose site is not finished: ${listed(ipos.map(r => r.number))}.`);
  return uses;
}

async function purchaseUse(c: PoolClient, {keys}: Names) {
  const uses: string[] = [];
  const requests = (await c.query(`SELECT DISTINCT r.number FROM purchase_request_lines l JOIN purchase_requests r ON r.id=l.request_id WHERE l.item_key=ANY($1::text[]) AND r.status NOT IN('received','rejected','cancelled') ORDER BY r.number`, [keys])).rows;
  if (requests.length) uses.push(`On an open purchase request: ${listed(requests.map(r => r.number))}.`);
  if ((await c.query("SELECT 1 FROM item_price_requests WHERE key=ANY($1::text[]) AND status='Awaiting approval' LIMIT 1", [keys])).rowCount)
    uses.push('Its price is waiting for Management: Management must approve or reject it first.');
  return uses;
}
