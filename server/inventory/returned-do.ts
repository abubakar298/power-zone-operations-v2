import {randomUUID} from 'node:crypto';
import {Decimal} from 'decimal.js';
import type {Pool,PoolClient} from 'pg';
import {z} from 'zod';
import {transaction} from '../db/transaction.js';
import {lockActiveActor} from '../auth/actor-lock.js';
import {HttpError} from '../http/errors.js';
import {siteIssuedDoNumbers} from '../operations-board/site-cancellation.js';
import {workflowSiteSchema,type WorkflowSite} from '../operations-board/workflow.js';
import {readDispatchSiteRemovals} from './dispatch-site-removals.js';
import {inventoryHead} from './warehouse-access.js';

/** User rule (22 Dec 2026): a cancelled or delayed site's signed DO is deleted by the Inventory head once all
 * its material is back in the warehouse on approved Return IGPs. The DO itself never changes: the deletion is an
 * append-only row (migration 334) that takes it out of the active DOs, so Operations can cancel the site, or
 * plan it again with a fresh DO. */
export const returnedDoDeleteSchema=z.object({requestKey:z.uuid(),reason:z.string().trim().min(3).max(2000)}).strict();
type Db=Pool|PoolClient;
type Record_={id:string;number:string;draft_id:string;warehouse:string;snapshot:any};

async function dispatchBoards(c:Db,record:Record_){
 const sites=record.snapshot.sites??[],registered=sites.map((s:any)=>s.registeredSiteId).filter(Boolean),ipos=sites.filter((s:any)=>!s.registeredSiteId).map((s:any)=>s.siteId);
 return (await c.query(`SELECT s.id site_id,v.version,v.snapshot FROM operations_board_sites s JOIN LATERAL(SELECT version,snapshot FROM operations_board_versions WHERE site_id=s.id ORDER BY version DESC LIMIT 1)v ON true
  WHERE s.id=ANY($1::text[]) OR (cardinality($2::text[])>0 AND v.snapshot#>>'{origin,ipoId}'=ANY($2::text[])) ORDER BY s.id`,[registered,ipos])).rows as {site_id:string;version:number;snapshot:any}[];
}
/** Why this DO cannot be deleted yet, in words for the Inventory head; null when it can. */
export async function returnedDoBlocker(c:Db,record:Record_):Promise<string|null>{
 const lines=(await c.query(`SELECT l.quantity::text,coalesce((SELECT sum(r.quantity) FROM inventory_material_receipt_lines r WHERE r.dispatch_id=l.dispatch_id AND r.line_key=l.line_key),0)::text returned
  FROM inventory_material_dispatch_lines l WHERE l.dispatch_id=$1`,[record.id])).rows;
 if(!lines.length||!(await c.query("SELECT 1 FROM inventory_warehouse_operational_movements WHERE dispatch_id=$1 AND kind='dispatch-out' LIMIT 1",[record.id])).rowCount)return 'its stock has not left the warehouse';
 if(lines.some(l=>!new Decimal(l.quantity).eq(l.returned)))return 'some of its material is not back in the warehouse yet';
 if((await c.query('SELECT 1 FROM inventory_material_replacement_cases WHERE original_dispatch_id=$1 LIMIT 1',[record.id])).rowCount)return 'a replacement is recorded against it';
 const boards=await dispatchBoards(c,record);
 if(boards.length<(record.snapshot.sites??[]).length)return 'a site on it is not linked to Operations';
 const used=boards.find(({snapshot:s})=>s.completed===true||['delivered','completed'].includes(s.stage)||s.deliveries?.length||s.qcJob||Object.keys(s.qc??{}).length);
 if(used)return `Operations has recorded delivery or installation for ${used.snapshot.name}`;
 const removed=new Set((await readDispatchSiteRemovals(c,[record.id])).map(r=>r.siteId)),kept=(record.snapshot.sites??[]).find((s:any)=>!removed.has(s.siteId));
 return kept?`Operations has not cancelled or removed ${kept.siteName??'its site'} from the batch`:null;
}
/** DOs issued from this preparation that have had material returned, for the return ledger. */
export async function returnedDos(c:Db,draftId:string){
 const rows=(await c.query(`SELECT d.id,d.number,d.draft_id,d.warehouse,d.snapshot FROM inventory_material_dispatches_active d
  WHERE (d.draft_id=$1 OR d.snapshot#>>'{combinedPlan,fixedDraftId}'=$1::text OR d.snapshot#>>'{combinedPlan,variableDraftId}'=$1::text)
  AND EXISTS(SELECT 1 FROM inventory_material_receipt_lines r WHERE r.dispatch_id=d.id) ORDER BY d.created_at,d.id`,[draftId])).rows as Record_[];
 const result:{id:string;number:string;blocker:string|null}[]=[];
 for(const row of rows)result.push({id:row.id,number:row.number,blocker:await returnedDoBlocker(c,row)});
 return result;
}
export async function deleteReturnedDo(pool:Pool,actor:string,id:string,raw:unknown){
 const input=returnedDoDeleteSchema.parse(raw);
 return transaction(pool,async c=>{
  await lockActiveActor(c,actor);
  const record=(await c.query('SELECT id,number,draft_id,warehouse,snapshot FROM inventory_material_dispatches WHERE id=$1',[id])).rows[0] as Record_|undefined;
  if(!record)throw new HttpError(404,'DO not found.');
  if(!await inventoryHead(actor,record.warehouse,c))throw new HttpError(403,'Only the Inventory head of this warehouse can delete a returned DO.');
  // Operations locks the site before its DOs; the same order here avoids a deadlock.
  await c.query('SELECT id FROM operations_board_sites WHERE id=ANY($1::text[]) ORDER BY id FOR UPDATE',[(await dispatchBoards(c,record)).map(b=>b.site_id)]);
  await c.query('SELECT id FROM inventory_material_drafts WHERE id=$1 FOR UPDATE',[record.draft_id]);
  await c.query('SELECT id FROM inventory_material_dispatches WHERE id=$1 FOR UPDATE',[id]);
  const done=(await c.query('SELECT request_key,closed_by FROM inventory_returned_dispatch_closures WHERE dispatch_id=$1',[id])).rows[0];
  if(done){if(done.request_key!==input.requestKey||done.closed_by!==actor)throw new HttpError(409,'This DO is already deleted. Its history is retained.');return {id,number:record.number,deleted:true};}
  if(record.snapshot.cancelled)throw new HttpError(409,'This DO is already deleted. Its history is retained.');
  const blocker=await returnedDoBlocker(c,record);
  if(blocker)throw new HttpError(409,`${record.number} cannot be deleted because ${blocker}.`);
  await c.query('INSERT INTO inventory_returned_dispatch_closures(dispatch_id,reason,request_key,closed_by) VALUES($1,$2,$3,$4)',[id,input.reason,input.requestKey,actor]);
  const name=(await c.query('SELECT display_name FROM users WHERE id=$1',[actor])).rows[0].display_name as string,now=new Date().toISOString();
  for(const board of await dispatchBoards(c,record)){
   const site=workflowSiteSchema.parse(board.snapshot),open=await siteIssuedDoNumbers(c,board.site_id,site);
   const planned=site.planningBatches.some(b=>b.stops.some((stop:any)=>stop.siteId===board.site_id&&(stop.kind??(b as {kind?:string}).kind)!=='labour'));
   const next=open.length?`Still open for this site: ${open.join(', ')}.`:site.cancelled?'No DO is open for this site.':'The site can now be cancelled, or planned again with a new DO.';
   const updated={...site,stage:site.stage==='awaiting'&&!planned?'received':site.stage,history:[...site.history,{date:now,description:`${record.number}: all material returned to ${record.warehouse} and the DO deleted by ${name}. ${next}`}]} as WorkflowSite;
   await c.query('INSERT INTO operations_board_versions(site_id,version,snapshot,action,reason,request_key,created_by) VALUES($1,$2,$3,$4,$5,$6,$7)',[board.site_id,board.version+1,updated,'Returned DO deleted',input.reason,randomUUID(),actor]);
   await c.query('INSERT INTO operations_board_events(id,site_id,site_version,kind,audiences,created_by) VALUES($1,$2,$3,$4,$5,$6)',[randomUUID(),board.site_id,board.version+1,'Returned DO deleted',JSON.stringify(['operations-head']),actor]);
  }
  await c.query('INSERT INTO audit_log(user_id,action) VALUES($1,$2)',[actor,'inventory.returned_do.deleted:'+id]);
  return {id,number:record.number,deleted:true};
 });
}
