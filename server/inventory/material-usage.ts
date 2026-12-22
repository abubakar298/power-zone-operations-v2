import {readDispatchSiteRemovals,removedSitesForLine} from './dispatch-site-removals.js';
import {parentPoolLines} from '../../shared/parent-material-pool.js';
import {HistoricalQcUsageRepository,historicalQcUsageInputSchema} from './historical-qc-usage.js';
import {hasReviewedHistoricalIssues} from './historical-qc-issues.js';
import {LinkedHistoricalQcUsage} from './linked-historical-qc-usage.js';
import {completionEvidence} from '../../shared/qc-completion-evidence.js';
import {dispatchReconciliationEligibleSql} from './dispatch-reconciliation-eligibility.js';
import {qcDispatchQuantities,qcReviewedDispatchIds} from './qc-dispatch-review.js';
import {materialDispatchDraftLink} from './material-dispatch-link.js';
import {requireOpenParent} from './parent-open.js';
import {lockActiveActor} from '../auth/actor-lock.js';
import {requireQcMaterialSite} from './qc-material-access.js';
import {createHash} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {z} from 'zod';
import {Decimal} from 'decimal.js';
import {transaction} from '../db/transaction.js';
import {HttpError} from '../http/errors.js';
import {withStoredContent} from '../documents/stored-content.js';
import {MaterialDraftRepository} from './material-drafts.js';
import {reconcileMaterialDispatch,materialSiteDocuments,type MaterialDispatch} from './material-dispatch.js';
import {materialDocumentPolicy} from '../../shared/material-documents.js';
import {isSolarStructureItem} from '../../shared/non-stock-do-items.js';

const amount=z.union([z.string().regex(/^\d{1,14}(?:\.\d{1,6})?$/).transform(v=>new Decimal(v).toString()),z.null()]);
export const materialUsageInputSchema=z.object({draftId:z.uuid(),siteId:z.uuid(),version:z.number().int().nonnegative(),requestKey:z.uuid(),date:z.iso.date(),state:z.enum(['reported','signed']),reason:z.string().trim().min(3).max(2000),workflowVersion:z.literal(2).optional(),customerEvidenceId:z.uuid().nullable(),internalEvidenceId:z.uuid().nullable(),lines:z.array(z.object({lineKey:z.uuid(),issued:amount,used:amount,returned:amount}).strict()).max(2000)}).strict();
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const latestUsage=`SELECT DISTINCT ON(site_id) * FROM inventory_material_site_usage_versions WHERE draft_id=$1 ORDER BY site_id,version DESC`;
export function siteUsageEvidenceHolds(row:{key:string;itemId:string;description:string;warehouseOut:string;sites:string[]},parent:boolean,reports:{site_id:string;snapshot:{workflowVersion?:2;state:string;lines:{lineKey:string;issued:string|null;used:string|null;returned:string|null}[]}}[]){
 const signed=row.sites.every(siteId=>reports.find(r=>r.site_id===siteId)?.snapshot.state==='signed');
   const holds:string[]=[];
   for(const siteId of row.sites){const entry=reports.find(r=>r.site_id===siteId)?.snapshot.lines.find((l:any)=>l.lineKey===row.key);if(!entry||entry.used===null)continue;
    if(materialDocumentPolicy(row).installationReconciliation&&!(reports.find(r=>r.site_id===siteId)?.snapshot.workflowVersion===2&&materialDocumentPolicy(row).variableDispatch)){
     if(parent&&entry.issued===null)holds.push('Site issued allocation pending');
     if(entry.issued!==null){const expected=new Decimal(entry.issued).minus(entry.used);if(entry.returned!==null&&!expected.equals(entry.returned)||expected.lt(0))holds.push('IRR correction needed');else if(expected.gt(0)&&entry.returned===null)holds.push('Internal return quantity pending');}
    }
    if(!parent&&entry.issued!==null&&!new Decimal(entry.issued).equals(row.warehouseOut))holds.push('Site issued quantity needs reconciliation');
   }
   if(!signed)holds.push('Site sign-off evidence pending');
 return [...new Set(holds)];
}

function usageLinesForSite(data:{dispatch:Pick<MaterialDispatch,'lines'>;workLines:MaterialDispatch['lines'];reconciliation:{rows:{key:string;removedSiteIds:string[]}[]}|null},siteId:string){
 const stock=data.dispatch.lines.filter(row=>row.sites.includes(siteId)&&new Decimal(row.out).gt(0));
 const active=stock.filter(row=>!data.reconciliation?.rows.find(r=>r.key===row.key)?.removedSiteIds.includes(siteId));
 const work=stock.length&&!active.length?[]:data.workLines.filter(row=>row.sites.includes(siteId));
 return {stock:active,work};
}

/** Inventory reviews site evidence; assigned QC records its own site only.
 * Neither this repository nor its documents can change warehouse balances. */
export class MaterialUsageRepository{
 private drafts:MaterialDraftRepository;
 constructor(private pool:Pool){this.drafts=new MaterialDraftRepository(pool);}
 async historicalQcSite(actor:string,boardId:string){
  return hasReviewedHistoricalIssues(boardId)?new LinkedHistoricalQcUsage(this.pool).read(actor,boardId):new HistoricalQcUsageRepository(this.pool).read(actor,boardId);
 }
 async saveHistoricalQcSite(actor:string,boardId:string,input:unknown){
  if(!hasReviewedHistoricalIssues(boardId))return new HistoricalQcUsageRepository(this.pool).save(actor,boardId,input);
  const parsed=historicalQcUsageInputSchema.safeParse(input);
  if(!parsed.success)throw new HttpError(422,'Check usage quantities and enter the source reference.');
  return new LinkedHistoricalQcUsage(this.pool).save(actor,boardId,parsed.data);
 }
 private async usageDraft(actor:string,draftId:string,c:Pool|PoolClient,siteId?:string,write=false){
  const role=(await c.query('SELECT role FROM users WHERE id=$1',[actor])).rows[0]?.role;
  if(role!=='Operations')return this.drafts.detail(actor,draftId,c);
  if(!siteId)throw new HttpError(403,'Open material usage from your assigned Operations site.');
  const draft=(await c.query('SELECT d.id,v.version,v.snapshot,v.created_at FROM inventory_material_drafts d JOIN LATERAL(SELECT * FROM inventory_material_draft_versions WHERE draft_id=d.id ORDER BY version DESC LIMIT 1)v ON true WHERE d.id=$1',[draftId])).rows[0];
  const source=draft?.snapshot.sites.find((s:any)=>s.siteId===siteId);if(!source?.registeredSiteId)throw new HttpError(404,'Material dispatch is not linked to your Operations site.');
  await requireQcMaterialSite(actor,source.registeredSiteId,c,write);return {...draft,stockPosting:false};
 }
 async qcEvidence(actor:string,boardId:string,fileId:string){
  await requireQcMaterialSite(actor,boardId,this.pool);
  let file=(await this.pool.query('SELECT filename,media_type,content FROM operations_board_files WHERE site_id=$1 AND id=$2',[boardId,fileId])).rows[0],table='operations_board_files';
  if(!file){const linked=(await this.pool.query(`SELECT 1 FROM inventory_material_site_usage_versions u JOIN LATERAL(SELECT snapshot FROM inventory_material_draft_versions WHERE draft_id=u.draft_id ORDER BY version DESC LIMIT 1)d ON true WHERE (u.snapshot->>'customerEvidenceId'=$2 OR u.snapshot->>'internalEvidenceId'=$2) AND EXISTS(SELECT 1 FROM jsonb_array_elements(d.snapshot->'sites') s WHERE s->>'registeredSiteId'=$1 AND s->>'siteId'=u.site_id::text) LIMIT 1`,[boardId,fileId])).rowCount;
   if(linked){file=(await this.pool.query('SELECT original_name filename,media_type,content FROM inventory_material_evidence WHERE id=$1',[fileId])).rows[0];table='inventory_material_evidence';}
  }
  if(!file)throw new HttpError(404,'This evidence is not linked to your site.');await withStoredContent(this.pool,table,file,{id:fileId});await this.pool.query('INSERT INTO audit_log(user_id,action) VALUES($1,$2)',[actor,'inventory.qc.evidence:'+fileId]);return file;
 }
 async qcSite(actor:string,boardId:string){
  const board=await requireQcMaterialSite(actor,boardId,this.pool);
  const drafts=(await this.pool.query(`SELECT d.id,v.snapshot FROM inventory_material_drafts d JOIN LATERAL(SELECT snapshot FROM inventory_material_draft_versions WHERE draft_id=d.id ORDER BY version DESC LIMIT 1)v ON true WHERE EXISTS(SELECT 1 FROM jsonb_array_elements(v.snapshot->'sites') s WHERE s->>'registeredSiteId'=$1) ORDER BY d.created_at,d.id`,[boardId])).rows;
  const handover=board.qcJob??board.qc?.handover??board.qc?.signoff;
  const typed=handover&&(handover.variableSignoff||typeof handover.noVariableItemsUsed==='boolean')?handover:completionEvidence(board.documents?.find((d:any)=>d.id===boardId+':completion-documents'||d.id===boardId+':historical-handover-documents'));
  const signedDos=[...new Map([...(board.deliveries??[]).map((d:any)=>d.signedDo),...(board.documents??[]).filter((d:any)=>d.id===boardId+':historical-delivery-documents').flatMap((d:any)=>d.evidence??[])].filter(Boolean).map((f:any)=>[f.id,f])).values()];
  const records=[];
  for(const root of drafts){
   if(root.snapshot.combinedPlan)continue;
   const source=root.snapshot.sites.find((s:any)=>s.registeredSiteId===boardId);
   const data=await this.read(actor,root.id,this.pool,source.siteId,true);
   if(!data.reconciliation&&!data.workLines.length)continue;
   const eligible=usageLinesForSite(data,source.siteId);
   if(!eligible.stock.length&&!eligible.work.length)continue;
   const report=data.reports.find(r=>r.site_id===source.siteId);
   records.push({draftId:root.id,siteId:source.siteId,parent:root.snapshot.parent,kind:root.snapshot.kind,warehouse:root.snapshot.warehouse,references:data.references,report:report?{version:report.version,snapshot:report.snapshot}:null,lines:[
    ...eligible.stock.map((l:any)=>({key:l.key,itemId:l.itemId,description:l.description,unit:l.unit,issued:root.snapshot.parent?null:l.out,customer:materialDocumentPolicy(l).customerUsageSignoff,variable:materialDocumentPolicy(l).variableDispatch,work:false})),
    ...eligible.work.map((l:any)=>({key:l.key,itemId:l.itemId,description:l.description,unit:l.unit,issued:l.out,customer:false,variable:false,work:true})),
   ]});
  }
  const files=(await this.pool.query('SELECT id,filename,media_type FROM operations_board_files WHERE site_id=$1 ORDER BY created_at DESC,id',[boardId])).rows;
  return {site:{id:boardId,name:board.name,ipo:board.ipo},records,files,evidence:{signedDos,variableSignoff:typed?.variableSignoff??null,noVariableItemsUsed:typed?.noVariableItemsUsed===true},stockPosting:false};
 }
 async read(actor:string,draftId:string,client:Pool|PoolClient=this.pool,siteId?:string,qcReview=false){
  const original=await this.usageDraft(actor,draftId,client,siteId),draft={...original,snapshot:{...original.snapshot,lines:parentPoolLines(original.snapshot)}},s=draft.snapshot;
  const reports=(await client.query(latestUsage,[draftId])).rows;
  const reviewIds=qcReview?qcReviewedDispatchIds(s.sites.find((site:any)=>site.siteId===siteId)?.registeredSiteId):[];
  const issued=(await client.query(`SELECT l.line_key,sum(l.quantity)::text out,array_agg(d.id) dispatch_ids FROM inventory_material_dispatch_lines_active l JOIN inventory_material_dispatches_active d ON d.id=l.dispatch_id WHERE ${materialDispatchDraftLink} AND l.line_key=ANY($2::uuid[]) AND (${dispatchReconciliationEligibleSql} OR d.id=ANY($3::uuid[])) GROUP BY l.line_key`,[draftId,s.lines.map((r:any)=>r.key),reviewIds])).rows;
  const references=(await client.query(`SELECT d.number FROM inventory_material_dispatches_active d WHERE ${materialDispatchDraftLink} ORDER BY d.created_at,d.id`,[draftId])).rows.map(r=>r.number as string);
  const receipts=(await client.query(`SELECT id,number,evidence_id,snapshot FROM inventory_material_receipts WHERE draft_id=$1 OR snapshot->>'originPreparationId'=$1::text ORDER BY created_at,id`,[draftId])).rows;
  // A DO deleted after its full return no longer counts as issued, so its returns must not count against a later DO.
  const deleted=new Set((await client.query('SELECT dispatch_id FROM inventory_returned_dispatch_closures WHERE dispatch_id=ANY($1::uuid[])',[receipts.flatMap(r=>r.snapshot.lines.map((l:any)=>l.dispatchId)).filter(Boolean)])).rows.map(r=>r.dispatch_id as string));
  const workLines=s.kind==='fixed'?s.lines.filter((r:any)=>r.itemId&&r.unit&&r.out!==''&&materialDocumentPolicy(r).approvedQuantityLocked):[];
  // A non-stock solar structure is listed on the DO only; it has no warehouse issue to reconcile.
  const sourceLines=s.lines.filter((r:any)=>r.itemId&&r.unit&&!materialDocumentPolicy(r).approvedQuantityLocked&&!isSolarStructureItem(r.itemId));
  const dispatch={id:draftId,reference:'Preparation '+draftId,warehouse:s.warehouse,kind:s.kind,parent:s.parent,sites:s.sites.map((r:any)=>({id:r.siteId,ipo:r.ipo??'',installation:r.installation===true,basisId:r.basisId,basisVersion:r.basisVersion})),lines:sourceLines.map((r:any)=>({...(r.documentPolicyVersion?{documentPolicyVersion:r.documentPolicyVersion}:{}),key:r.key,itemId:r.itemId,description:r.description||r.itemId,unit:r.unit,out:new Decimal(issued.find(v=>v.line_key===r.key)?.out??0).toString(),sites:r.sites})),usage:reports.flatMap(r=>r.snapshot.lines.filter((l:any)=>sourceLines.some((s:any)=>s.key===l.lineKey)).map((l:any)=>({siteId:r.site_id,lineKey:l.lineKey,issued:l.issued,used:l.used,returned:l.returned}))),extraSources:[],receipts:receipts.map(r=>({id:r.id,reference:r.number,dispatchId:draftId,evidenceId:r.evidence_id,status:'verified',lines:r.snapshot.lines.filter((l:any)=>!deleted.has(l.dispatchId)&&sourceLines.some((v:any)=>v.key===l.lineKey)).reduce((rows:any[],l:any)=>{const old=rows.find(v=>v.lineKey===l.lineKey);if(old)old.quantity=new Decimal(old.quantity).plus(l.quantity).toString();else rows.push({lineKey:l.lineKey,quantity:l.quantity});return rows;},[])})).filter(r=>r.lines.length)};
  const hasOut=issued.some(r=>new Decimal(r.out).gt(0));
  const siteRemovals=await readDispatchSiteRemovals(client,issued.flatMap(r=>r.dispatch_ids));
  const removedByLine=new Map<string,string[]>(dispatch.lines.map((line:MaterialDispatch['lines'][number])=>[
   line.key,removedSitesForLine(siteRemovals,issued.find(r=>r.line_key===line.key)?.dispatch_ids??[],line.sites),
  ]));
  const calculated=hasOut?reconcileMaterialDispatch(dispatch,removedByLine):null;
  const reconciliation=calculated?{...calculated,rows:calculated.rows.map(row=>{
   const removedSiteIds=removedByLine.get(row.key)??[];
   const evidenceHolds=siteUsageEvidenceHolds({...row,sites:row.sites.filter(id=>!removedSiteIds.includes(id))},s.parent,reports);
   return {...row,removedSiteIds,ready:row.ready&&!evidenceHolds.length,status:row.ready&&evidenceHolds.length?evidenceHolds[0]:row.status,evidenceHolds};
  }),ready:false}:null;
  if(reconciliation)reconciliation.ready=reconciliation.rows.every(r=>r.ready);
  return {draft,reports,references,dispatch,reconciliation,workLines,siteRemovals,stockPosting:false as const};
 }
 async save(actor:string,raw:z.infer<typeof materialUsageInputSchema>){
  const input=materialUsageInputSchema.parse(raw);
  return transaction(this.pool,async c=>{
   await lockActiveActor(c,actor);
   await c.query("SELECT pg_advisory_xact_lock(hashtextextended('inventory.material.usage.request.'||$1,0))",[input.requestKey]);
   const replay=(await c.query('SELECT draft_id,site_id,version,request_fingerprint,created_by FROM inventory_material_site_usage_versions WHERE request_key=$1',[input.requestKey])).rows[0];
   if(replay){await this.usageDraft(actor,replay.draft_id,c,replay.site_id,true);if(replay.created_by!==actor||replay.request_fingerprint!==hash(input))throw new HttpError(409,'This request belongs to another site usage record.');return {draftId:replay.draft_id,siteId:replay.site_id,version:replay.version,stockPosting:false};}
   await c.query('SELECT id FROM inventory_material_drafts WHERE id=$1 FOR UPDATE',[input.draftId]);await requireOpenParent(c,input.draftId);
   const authorized=await this.usageDraft(actor,input.draftId,c,input.siteId,true);
   const boardId=authorized.snapshot.sites.find((site:any)=>site.siteId===input.siteId)?.registeredSiteId;
   if(boardId)await c.query('SELECT id FROM operations_board_sites WHERE id=$1 FOR SHARE',[boardId]);
   const data=await this.read(actor,input.draftId,c,input.siteId,input.workflowVersion===2),s=data.draft.snapshot,site=s.sites.find((v:any)=>v.siteId===input.siteId);
   if(!site)throw new HttpError(404,'The selected site is outside this material dispatch.');
   if((await c.query('SELECT role FROM users WHERE id=$1',[actor])).rows[0]?.role==='Operations')await requireQcMaterialSite(actor,site.registeredSiteId,c,true);
   if(site.installation!==true)throw new HttpError(422,'Delivery-only sales do not have installation usage reports.');
   if(!data.reconciliation&&!data.workLines.length)throw new HttpError(409,'Record the physical warehouse dispatch before site use.');
   const eligible=usageLinesForSite(data,input.siteId);
   if(data.reconciliation?.rows.some(row=>row.removedSiteIds.includes(input.siteId))&&
    (!eligible.stock.length&&!eligible.work.length||input.lines.some(line=>data.reconciliation?.rows.some(row=>row.key===line.lineKey&&row.removedSiteIds.includes(input.siteId)))))
    throw new HttpError(409,'Operations removed this site from the issued trip. Record material use against the dispatch that actually delivered it.');
   const previous=data.reports.find(r=>r.site_id===input.siteId);
   if((previous?.version??0)!==input.version)throw new HttpError(409,'This site usage changed. Refresh before saving.');
   if(new Set(input.lines.map(l=>l.lineKey)).size!==input.lines.length)throw new HttpError(422,'Record each site material row once.');
   if(input.workflowVersion===2){
    if(!site.registeredSiteId)throw new HttpError(422,'Link this material record to its Operations site first.');
    await requireQcMaterialSite(actor,site.registeredSiteId,c,true);
    const required=[...eligible.stock,...eligible.work];
    if(required.length!==input.lines.length||required.some((l:any)=>!input.lines.some(v=>v.lineKey===l.key)))throw new HttpError(422,'Record every issued item for this site, including explicit zero use.');
    for(const line of input.lines){
     const row=required.find((l:any)=>l.key===line.lineKey),policy=row&&materialDocumentPolicy(row);
     if(!row||line.used===null||line.returned!==null)throw new HttpError(422,'Record measured use only. Warehouse returns are recorded separately.');
     if(s.parent){if(!policy!.variableDispatch)throw new HttpError(422,'Parent DO site usage is only for variable items.');if(line.issued!==null)throw new HttpError(422,'Do not allocate Parent DO issuance to this site. Record its VSO usage only.');}
     else if(line.issued!==row.out)throw new HttpError(422,'Issued quantity must match the saved dispatch.');
     const other=data.reports.filter(r=>r.site_id!==input.siteId).reduce((total,r)=>total.plus(r.snapshot.lines.find((l:any)=>l.lineKey===line.lineKey)?.used??0),new Decimal(0));
     const alreadyReturned=data.dispatch.receipts.reduce((n,r)=>n.plus(r.lines.find((l:any)=>l.lineKey===line.lineKey)?.quantity??0),new Decimal(0));
     if(new Decimal(line.used).plus(other).plus(alreadyReturned).gt(row.out))throw new HttpError(422,'Used quantity exceeds the remaining issued quantity after verified returns for '+row.itemId+'.');
    }
    const board=(await c.query('SELECT snapshot FROM operations_board_versions WHERE site_id=$1 ORDER BY version DESC LIMIT 1',[site.registeredSiteId])).rows[0]?.snapshot;
    const signedDos=(board?.deliveries??[]).map((d:any)=>d.signedDo?.id).concat((board?.documents??[]).filter((d:any)=>d.id===site.registeredSiteId+':historical-delivery-documents').flatMap((d:any)=>(d.evidence??[]).map((f:any)=>f.id)));
    const handover=board?.qcJob??board?.qc?.handover??board?.qc?.signoff;
    const vso=handover&&(handover.variableSignoff||typeof handover.noVariableItemsUsed==='boolean')?handover:completionEvidence(board?.documents?.find((d:any)=>d.id===site.registeredSiteId+':completion-documents'||d.id===site.registeredSiteId+':historical-handover-documents'));
    const variable=required.some((l:any)=>materialDocumentPolicy(l).variableDispatch);
    if(variable&&!vso?.noVariableItemsUsed&&(!input.customerEvidenceId||input.customerEvidenceId!==vso?.variableSignoff?.id||signedDos.includes(input.customerEvidenceId)))throw new HttpError(422,'Upload a distinct signed VSO in Job Completion before recording variable usage.');
    if(required.some((l:any)=>!materialDocumentPolicy(l).variableDispatch)&&!signedDos.includes(input.internalEvidenceId))throw new HttpError(422,'Select the customer-signed DO already recorded in Delivery.');
    if(vso?.noVariableItemsUsed&&input.lines.some(l=>required.some((r:any)=>r.key===l.lineKey&&materialDocumentPolicy(r).variableDispatch)&&new Decimal(l.used!).gt(0)))throw new HttpError(422,'Job Completion declares no variable items used. Correct that declaration before recording variable use.');
    if(input.state!=='signed')throw new HttpError(422,'Verify the signed documents before saving site usage.');
   }
   let customer=false,internal=false;
   for(const line of input.lines){
    const row=s.lines.find((v:any)=>v.key===line.lineKey);
    if(!row?.sites.includes(input.siteId)||!row.itemId||!row.unit)throw new HttpError(422,'The usage row needs its original site, final stock ID and recorded unit.');
    const policy=materialDocumentPolicy(row);if(policy.approvedQuantityLocked&&(s.kind!=='fixed'||line.issued!==row.out))throw new HttpError(422,'The approved non-stock work quantity is locked to its BOQ basis.');if(policy.approvedQuantityLocked&&line.returned!==null&&line.returned!=='0')throw new HttpError(422,'Non-stock work has no warehouse return quantity.');customer ||= input.workflowVersion===2?policy.variableDispatch&&!!input.customerEvidenceId:policy.customerUsageSignoff;internal ||= input.workflowVersion===2?!policy.variableDispatch:policy.installationReconciliation;
    if(input.state==='signed'&&line.used===null)throw new HttpError(422,'Record measured use, including explicit zero, before attaching signed evidence.');
    if(input.workflowVersion!==2&&s.parent&&policy.customerUsageSignoff&&line.issued!==null&&line.issued!==line.used)throw new HttpError(422,'For parent variable-material supply, the measured quantity issued at site must equal the quantity used.');
   }
   if(input.state==='signed'&&(!input.lines.length||customer&&!input.customerEvidenceId||internal&&!input.internalEvidenceId))throw new HttpError(422,input.workflowVersion===2?'Attach the signed VSO for variable items and signed DO for fixed items.':'Attach customer sign-off for cables/pipes/ducts and internal evidence for other reported items.');
   for(const id of new Set([input.customerEvidenceId,input.internalEvidenceId].filter(Boolean))){const evidence=(await c.query('SELECT warehouse FROM inventory_material_evidence WHERE id=$1',[id])).rows[0];const siteEvidence=site.registeredSiteId?(await c.query('SELECT id FROM operations_board_files WHERE id=$1 AND site_id=$2',[id,site.registeredSiteId])).rows[0]:null;
    const role=(await c.query('SELECT role FROM users WHERE id=$1',[actor])).rows[0]?.role;
    if(role==='Operations'?!siteEvidence:!siteEvidence&&(!evidence||evidence.warehouse!==s.warehouse))throw new HttpError(422,'The signed evidence must belong to this site or its reviewed warehouse dispatch.');}
   const reviewedQuantities=input.workflowVersion===2&&qcReviewedDispatchIds(site.registeredSiteId).length
    ? qcDispatchQuantities(eligible.stock.map(line=>({key:line.key,quantity:line.out})))
    : undefined;
   const snapshot={...(input.workflowVersion===2?{workflowVersion:2,qcDispatchQuantities:reviewedQuantities}:{}),date:input.date,state:input.state,customerEvidenceId:input.customerEvidenceId,internalEvidenceId:input.internalEvidenceId,lines:input.lines,siteName:site.siteName,ipo:site.ipo,orderNumber:site.orderNumber??'',stockPosting:false};
   await c.query('INSERT INTO inventory_material_site_usage_versions(draft_id,site_id,version,snapshot,reason,request_key,request_fingerprint,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[input.draftId,input.siteId,input.version+1,snapshot,input.reason,input.requestKey,hash(input),actor]);
   return {draftId:input.draftId,siteId:input.siteId,version:input.version+1,stockPosting:false};
  });
 }
 async site(actor:string,draftId:string,siteId:string){
  const data=await this.read(actor,draftId,this.pool,siteId);if(!data.reconciliation&&!data.workLines.length)throw new HttpError(409,'No warehouse dispatch or approved work has been recorded.');const source=data.draft.snapshot.sites.find((s:any)=>s.siteId===siteId);if(!source)throw new HttpError(404,'Site not found in this dispatch.');const report=data.reports.find(r=>r.site_id===siteId)??null;
  const documents=data.reconciliation?materialSiteDocuments(data.dispatch,siteId):{customerUsage:[],installationReconciliation:[]};
  const work=data.workLines.filter((r:any)=>r.sites.includes(siteId)).map((r:any)=>{const used=report?.snapshot.lines.find((l:any)=>l.lineKey===r.key)?.used??null;return {itemId:r.itemId,description:r.description,unit:r.unit,issuedAtSite:r.out,used,returnedAtSite:null,remark:used===null?'Work completion pending':new Decimal(used).gt(r.out)?'Additional approved work basis needed':'Approved work; not warehouse stock'};});
  return {...data,source,documents:{...documents,installationReconciliation:[...documents.installationReconciliation,...work]},report};
 }
}
