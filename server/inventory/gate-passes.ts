import {materialDocumentPolicy} from '../../shared/material-documents.js';
import {postSignedDispatch,dispatchPosted} from './signed-dispatch.js';
import {lockActiveActor} from '../auth/actor-lock.js';
import {createHash,randomUUID} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {z} from 'zod';
import {HttpError} from '../http/errors.js';
import {transaction} from '../db/transaction.js';
import {requireWarehouseAccess} from './warehouse-access.js';
import {markSiteEmailForSites} from '../ipo-email/queue.js';
export const gatePassKind=z.enum(['dispatch','return','purchase','transfer-out','transfer-in','replacement-out','replacement-in']);
export const gatePassCopySchema=z.object({kind:gatePassKind,documentId:z.uuid(),copyKind:z.enum(['signed-gate','signed-store','signed-customer','customer-signoff']),siteId:z.uuid().optional(),evidenceId:z.uuid(),note:z.string().trim().min(3).max(2000),requestKey:z.uuid(),documentRevision:z.number().int().positive().optional()}).strict();
type Kind=z.infer<typeof gatePassKind>;
const docs=`SELECT 'dispatch' kind,id,number,warehouse,created_at FROM inventory_material_dispatches_active UNION ALL SELECT 'return',id,number,snapshot->>'warehouse',created_at FROM inventory_material_receipts UNION ALL SELECT 'purchase',id,number,warehouse,created_at FROM inventory_material_purchase_receipts`;
export class GatePassRepository{
 constructor(private pool:Pool){}
 private async retrospectivePostingSupported(c:Pool|PoolClient=this.pool){
  return (await c.query(`SELECT to_regclass('public.inventory_retrospective_dispatches') IS NOT NULL
   AND to_regclass('public.inventory_signed_dispatch_pending') IS NOT NULL
   AND to_regclass('public.inventory_signed_dispatch_postings') IS NOT NULL AS ready`)).rows[0].ready as boolean;
 }
 private async siteCopySupport(c:Pool|PoolClient=this.pool){return (await c.query("SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='inventory_gate_pass_copies' AND column_name='source_site_id') ready")).rows[0].ready as boolean;}
 private async documents(c:Pool|PoolClient=this.pool){const available=(await c.query("SELECT to_regclass('public.inventory_warehouse_transfers') IS NOT NULL AND to_regclass('public.inventory_warehouse_transfer_receipts') IS NOT NULL transfers,to_regclass('public.inventory_material_replacement_dispatches') IS NOT NULL AND to_regclass('public.inventory_material_replacement_returns') IS NOT NULL replacements")).rows[0];return docs+(available.transfers?" UNION ALL SELECT 'transfer-out',id,number,source_warehouse,created_at FROM inventory_warehouse_transfers UNION ALL SELECT 'transfer-in',r.id,r.number,t.destination_warehouse,r.created_at FROM inventory_warehouse_transfer_receipts r JOIN inventory_warehouse_transfers t ON t.id=r.transfer_id":'')+(available.replacements?" UNION ALL SELECT 'replacement-out',id,number,warehouse,created_at FROM inventory_material_replacement_dispatches UNION ALL SELECT 'replacement-in',id,number,warehouse,created_at FROM inventory_material_replacement_returns":'');}

 async access(actor:string){const user=(await this.pool.query('SELECT active,role FROM users WHERE id=$1',[actor])).rows[0];if(!user?.active)throw new HttpError(401,'Your access has ended.');if(['Admin','Management'].includes(user.role))return {kind:'management',warehouses:[]};if(user.role!=='Inventory')throw new HttpError(403,'Warehouse document access is required.');const rows=(await this.pool.query('SELECT warehouse,capability FROM inventory_material_access WHERE user_id=$1 ORDER BY warehouse,capability',[actor])).rows;return {kind:rows.some(r=>r.capability==='dispatcher')?'dispatcher':rows.some(r=>r.capability==='storekeeper')?'storekeeper':'unassigned',warehouses:[...new Set(rows.map(r=>r.warehouse))]};}
 async list(actor:string){
  const access=await this.access(actor),owner=access.kind==='management',docs=await this.documents();
  if(access.kind==='unassigned')throw new HttpError(403,'Warehouse document access is required.');
  const warehouses=owner?(await this.pool.query(`SELECT DISTINCT warehouse FROM (${docs}) d UNION SELECT warehouse FROM inventory_warehouse_authority_current ORDER BY warehouse`)).rows.map(r=>r.warehouse):(await this.pool.query("SELECT DISTINCT warehouse FROM inventory_material_access WHERE user_id=$1 AND capability IN('dispatcher','storekeeper') ORDER BY warehouse",[actor])).rows.map(r=>r.warehouse);
  if(!owner&&!warehouses.length)throw new HttpError(403,'Warehouse document access is required.');
  const retrospectivePending=await this.retrospectivePostingSupported()?`EXISTS(SELECT 1 FROM inventory_retrospective_dispatches r
    JOIN inventory_signed_dispatch_pending p ON p.document_id=r.dispatch_id AND p.document_kind='dispatch'
    WHERE d.kind='dispatch' AND r.dispatch_id=d.id
    AND NOT EXISTS(SELECT 1 FROM inventory_signed_dispatch_postings s WHERE s.document_kind=p.document_kind AND s.document_id=p.document_id)
    AND EXISTS(SELECT 1 FROM inventory_gate_pass_copies g WHERE g.document_kind='dispatch' AND g.document_id=d.id AND g.copy_kind='signed-gate')
   )`:'false';
  const records=(await this.pool.query(`SELECT d.*, (SELECT count(*)::int FROM inventory_gate_pass_copies c WHERE c.document_kind=d.kind AND c.document_id=d.id AND c.copy_kind IN('signed-gate','signed-store')) signed_copies,
   ${retrospectivePending} retrospective_out_pending
   FROM (${docs}) d WHERE warehouse=ANY($1) ORDER BY created_at DESC,id DESC`,[warehouses])).rows;
  const dispatches=(await this.pool.query('SELECT id,number,warehouse,snapshot,created_at FROM inventory_material_dispatches_active WHERE warehouse=ANY($1) ORDER BY created_at DESC,id',[warehouses])).rows;
  for(const record of records){const dispatch=record.kind==='dispatch'?dispatches.find(d=>d.id===record.id):undefined;if(dispatch){record.parent=!!dispatch.snapshot.parent;record.siteName=dispatch.snapshot.sites.map((site:any)=>site.siteName).join(' · ');record.ipo=dispatch.snapshot.sites.map((site:any)=>site.ipo??'').join(' · ');}}
  const signoffs=dispatches.flatMap(d=>(d.snapshot.sites??[]).filter((site:any)=>site.installation!==false&&d.snapshot.lines.some((line:any)=>line.sites.includes(site.siteId)&&Number(line.out)>0&&materialDocumentPolicy(line).customerUsageSignoff)).map((site:any)=>({kind:'dispatch',id:d.id,number:d.number,warehouse:d.warehouse,created_at:d.created_at,siteId:site.siteId,siteName:site.siteName,ipo:site.ipo??'',signoff:true})));
  const siteCopies=await this.siteCopySupport();
  const signed=siteCopies?(await this.pool.query("SELECT document_id,source_site_id,count(*)::int n FROM inventory_gate_pass_copies WHERE warehouse=ANY($1) AND copy_kind='customer-signoff' GROUP BY document_id,source_site_id",[warehouses])).rows:[];
  for(const item of signoffs)item.signed_copies=signed.find(r=>r.document_id===item.id&&r.source_site_id===item.siteId)?.n??0;
  return {kind:access.kind,warehouses,records,signoffs};
 }
 async record(actor:string,kind:Kind,id:string,c:Pool|PoolClient=this.pool){
  let row:any;
  if(kind==='replacement-out'||kind==='replacement-in'){
   if(!(await c.query("SELECT to_regclass('public.inventory_material_replacement_dispatches') IS NOT NULL AND to_regclass('public.inventory_material_replacement_returns') IS NOT NULL ready")).rows[0].ready)throw new HttpError(404,'Warehouse document not found.');
   const table=kind==='replacement-out'?'inventory_material_replacement_dispatches':'inventory_material_replacement_returns';
   row=(await c.query(`SELECT d.id,d.number,d.warehouse,d.case_id,d.snapshot,d.created_at,c.snapshot->'sites' AS case_sites FROM ${table} d JOIN inventory_material_replacement_cases c ON c.id=d.case_id WHERE d.id=$1`,[id])).rows[0];
   if(row&&!row.snapshot.sites)row.snapshot={...row.snapshot,sites:row.case_sites??[]};
  }else if(kind==='transfer-out'||kind==='transfer-in'){
   if(!(await c.query("SELECT to_regclass('public.inventory_warehouse_transfers') IS NOT NULL AND to_regclass('public.inventory_warehouse_transfer_receipts') IS NOT NULL ready")).rows[0].ready)throw new HttpError(404,'Warehouse document not found.');
   row=kind==='transfer-out'?(await c.query('SELECT id,number,snapshot,created_at,source_warehouse warehouse FROM inventory_warehouse_transfers WHERE id=$1',[id])).rows[0]:(await c.query('SELECT r.id,r.number,r.snapshot,r.created_at,t.destination_warehouse warehouse FROM inventory_warehouse_transfer_receipts r JOIN inventory_warehouse_transfers t ON t.id=r.transfer_id WHERE r.id=$1',[id])).rows[0];
  }else{
   const table=kind==='dispatch'?'inventory_material_dispatches_active':kind==='return'?'inventory_material_receipts':'inventory_material_purchase_receipts';
   row=(await c.query(`SELECT id,number,snapshot,created_at,${kind==='return'?"snapshot->>'warehouse'":'warehouse'} warehouse FROM ${table} WHERE id=$1`,[id])).rows[0];
  }
  if(!row)throw new HttpError(404,'Warehouse document not found.');await requireWarehouseAccess(actor,row.warehouse,c,true);if(['dispatch','transfer-out','replacement-out','replacement-in'].includes(kind))row.snapshot={...row.snapshot,stockPosting:await dispatchPosted(c,kind as 'dispatch'|'transfer-out'|'replacement-out'|'replacement-in',id)};return row;
 }
 async detail(actor:string,kind:Kind,id:string){const record=await this.record(actor,kind,id),siteCopies=await this.siteCopySupport();return {id:record.id,number:record.number,warehouse:record.warehouse,created_at:record.created_at,parent:!!record.snapshot.parent,documentRevision:record.snapshot.doRevision??1,kind,copies:(await this.pool.query(`SELECT id,copy_kind,${siteCopies?'source_site_id':'NULL::uuid AS source_site_id'},evidence_id,note,created_at FROM inventory_gate_pass_copies WHERE document_kind=$1 AND document_id=$2 ORDER BY created_at,id`,[kind,id])).rows};}
 async postRetrospectiveOut(actor:string,id:string,evidenceId:string,reason:string){
  return transaction(this.pool,async c=>{
   const user=await lockActiveActor(c,actor);
   if(!['Admin','Management'].includes(user.role))throw new HttpError(403,'Management must confirm this historical stock OUT.');
   if(!await this.retrospectivePostingSupported(c))throw new HttpError(409,'Historical stock posting is unavailable until the inventory migration finishes.');
   const pending=(await c.query(`
    SELECT p.warehouse FROM inventory_signed_dispatch_pending p
    JOIN inventory_retrospective_dispatches r ON r.dispatch_id=p.document_id
    JOIN inventory_material_dispatches_active d ON d.id=p.document_id AND d.warehouse=p.warehouse
    WHERE p.document_kind='dispatch' AND p.document_id=$1 FOR UPDATE OF p
   `,[id])).rows[0];
   if(!pending)throw new HttpError(409,'This DO has no retrospective warehouse OUT awaiting review.');
   const copy=(await c.query(`
    SELECT 1 FROM inventory_gate_pass_copies
    WHERE document_kind='dispatch' AND document_id=$1 AND evidence_id=$2 AND copy_kind='signed-gate' AND warehouse=$3
   `,[id,evidenceId,pending.warehouse])).rowCount;
   if(!copy)throw new HttpError(422,'Select a saved signed gate copy for this DO.');
   const stockPosted=await postSignedDispatch(c,actor,'dispatch',id,'signed-gate',evidenceId,{reviewedRetrospective:true});
   if(stockPosted)await c.query('INSERT INTO audit_log(user_id,action) VALUES($1,$2)',[actor,`inventory.retrospective_dispatch.reviewed:${id}:${reason}`]);
   return {stockPosted};
  });
 }
 async attach(actor:string,raw:z.infer<typeof gatePassCopySchema>){const input=gatePassCopySchema.parse(raw),fingerprint=createHash('sha256').update(JSON.stringify(input)).digest('hex');return transaction(this.pool,async c=>{
   await lockActiveActor(c,actor);
  if(input.kind==='dispatch')await c.query("SELECT document_id FROM inventory_signed_dispatch_pending WHERE document_kind='dispatch' AND document_id=$1 FOR UPDATE",[input.documentId]);
  const record=await this.record(actor,input.kind,input.documentId,c);
  if(input.kind==='dispatch'&&(record.snapshot.doRevision??1)!==(input.documentRevision??1))throw new HttpError(409,'This DO changed. Reopen it and upload the signed copy of the current revision.');
  const siteCopies=await this.siteCopySupport(c);
  if(!siteCopies&&['customer-signoff','signed-customer'].includes(input.copyKind))throw new HttpError(409,'The document-evidence migration must finish before saving this copy.');
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended('inventory.gate.copy.'||$1,0))",[input.requestKey]);
  const replay=(await c.query('SELECT id,fingerprint,created_by FROM inventory_gate_pass_copies WHERE request_key=$1',[input.requestKey])).rows[0];if(replay){if(replay.fingerprint!==fingerprint||replay.created_by!==actor)throw new HttpError(409,'This request belongs to another document copy.');return {id:replay.id,stockPosted:false};}
  if(input.copyKind==='customer-signoff'){
   const site=record.snapshot.sites?.find((s:any)=>s.siteId===input.siteId);
   if(input.kind!=='dispatch'||!site||site.installation===false||!record.snapshot.lines.some((line:any)=>line.sites.includes(input.siteId)&&Number(line.out)>0&&materialDocumentPolicy(line).customerUsageSignoff))throw new HttpError(422,'Select a site with issued variable materials on this DO.');
  }else if(input.siteId)throw new HttpError(422,'Only customer sign-offs have a site allocation.');
  if(input.copyKind==='signed-customer'){
   if(input.kind!=='dispatch'||record.snapshot.parent)throw new HttpError(422,'Customer receiving copies belong to individual site DOs.');
   if(!(await c.query("SELECT 1 FROM inventory_gate_pass_copies WHERE document_kind='dispatch' AND document_id=$1 AND copy_kind='signed-gate' LIMIT 1",[input.documentId])).rowCount)throw new HttpError(409,'Upload the signed gate copy before customer receiving.');
  }
  const evidence=(await c.query('SELECT warehouse FROM inventory_material_evidence WHERE id=$1',[input.evidenceId])).rows[0];if(!evidence||evidence.warehouse!==record.warehouse)throw new HttpError(422,'Upload the signed copy for this warehouse.');
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended('inventory.gate.copy.document.'||$1,0))",[input.kind+':'+input.documentId+':'+input.copyKind+':'+input.evidenceId]);
  const existing=(await c.query(`SELECT id FROM inventory_gate_pass_copies WHERE document_kind=$1 AND document_id=$2 AND copy_kind=$3 AND evidence_id=$4${siteCopies?' AND source_site_id IS NOT DISTINCT FROM $5::uuid':''}`,[input.kind,input.documentId,input.copyKind,input.evidenceId,...(siteCopies?[input.siteId??null]:[])])).rows[0];if(existing)return {id:existing.id,stockPosted:false};
  const stockPosted=await postSignedDispatch(c,actor,input.kind,input.documentId,input.copyKind,input.evidenceId);
  const id=randomUUID();await c.query(`INSERT INTO inventory_gate_pass_copies(id,document_kind,document_id,warehouse,copy_kind,evidence_id,note,request_key,fingerprint,created_by${siteCopies?',source_site_id':''}) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10${siteCopies?',$11':''})`,[id,input.kind,input.documentId,record.warehouse,input.copyKind,input.evidenceId,input.note,input.requestKey,fingerprint,actor,...(siteCopies?[input.siteId??null]:[])]);await c.query('INSERT INTO audit_log(user_id,action) VALUES($1,$2)',[actor,`inventory.gate_copy.${input.copyKind}:${input.kind}:${input.documentId}`]);if(input.copyKind==='signed-customer')await markSiteEmailForSites(c,record.snapshot.sites??[]);return {id,stockPosted};
 });}
}
