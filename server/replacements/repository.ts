import type {Pool,PoolClient} from 'pg';
import {createHash,randomUUID} from 'node:crypto';
import {Decimal} from 'decimal.js';
import {z} from 'zod';
import {HttpError} from '../http/errors.js';
import {transaction} from '../db/transaction.js';
import {lockActiveActor} from '../auth/actor-lock.js';
import {withStoredContent} from '../documents/stored-content.js';
import {fileSchema} from '../operations-board/schema.js';
import {checkedSiteFile,saveSiteFile} from '../operations-board/site-files.js';
import {accessTeamsSql} from '../operations-board/qc-delegation.js';
import {operationsSiteBucket} from '../../shared/operations-delivery-ready.js';
import {operationsCompletionDate} from '../../shared/operations-completion-date.js';
import {isArchivedLegacySolar} from '../../shared/legacy-solar-archive.js';
import {karachiToday} from '../../shared/operations-intimation.js';
import {replacementLabels} from './labels.js';
import {replacementReference,replacementStage,type ReplacementAccess,type ReplacementEvent,type ReplacementFile,type ReplacementRequest} from '../../shared/replacement-requests.js';

type Db=Pool|PoolClient;
const requestKey=z.uuid(),version=z.number().int().positive(),text=(min:number,max:number,message:string)=>z.string().trim().min(min,message).max(max);
const photoIds=z.array(z.uuid()).max(10).refine(v=>new Set(v).size===v.length,'Attach each photo once.').default([]);
export const reportSchema=z.object({requestKey,siteId:z.string().min(1).max(160),device:text(2,300,'Enter the failed device.'),quantity:z.number().int().min(1).max(9999),
 fault:text(3,2000,'Describe the fault.'),reportedOn:z.iso.date(),kind:z.enum(['warranty','paid']).optional(),serial:z.string().trim().max(200).default(''),photoIds}).strict();
export const stepSchema=z.discriminatedUnion('action',[
 z.object({action:z.literal('decide'),requestKey,version,kind:z.enum(['warranty','paid']),cause:text(3,2000,'Enter the cause of the fault.'),serial:z.string().trim().max(200).default(''),photoIds}).strict(),
 z.object({action:z.literal('link-job'),requestKey,version,siteId:z.string().min(1).max(160)}).strict(),
 z.object({action:z.literal('not-returned'),requestKey,version,reason:text(3,2000,'Give the reason the old device did not come back.')}).strict(),
 z.object({action:z.literal('cancel'),requestKey,version,reason:text(3,2000,'Give the reason for cancelling.')}).strict(),
]);
type Actor=ReplacementAccess&{all:boolean;teams:string[]};
type Row={id:string;number:string;board_site_id:string;site:any;device:string;quantity:number;fault:string;reported_on:string;created_at:Date;created_by_name:string};
type Event=ReplacementEvent&{request_id:string};
const sha=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const plain=(value:unknown)=>String(value??'').trim().replace(/\s+/g,' ').toLowerCase();
// The latest saved position of each site, without its long document and history lists.
const latestSites=`SELECT DISTINCT ON(site_id) site_id,snapshot-'documents'-'history'-'accounts'-'blockers' AS snapshot FROM operations_board_versions`;

async function replacementAccess(c:Db,actor:string):Promise<Actor>{
 const u=(await c.query(`SELECT u.active,u.role,a.kind,${accessTeamsSql} AS teams,EXISTS(SELECT 1 FROM inventory_material_access m WHERE m.user_id=u.id) AS warehouse,
  EXISTS(SELECT 1 FROM inventory_material_access m WHERE m.user_id=u.id AND m.capability='dispatcher') AS dispatcher FROM users u LEFT JOIN operations_board_access a ON a.user_id=u.id WHERE u.id=$1`,[actor])).rows[0];
 if(!u?.active)throw new HttpError(401,'Your access has ended.');
 const none={create:false,decide:false,linkJob:false,closeReturn:false,all:true,teams:[]};
 if(['Admin','Management'].includes(u.role))return {...none,create:true,decide:true,linkJob:true,closeReturn:true};
 if(u.role==='Coordinator')return {...none,create:true,decide:true,linkJob:true};
 if(u.role==='Inventory'&&u.warehouse)return {...none,closeReturn:u.dispatcher};
 if(u.role==='Operations'&&u.kind==='head')return {...none,create:true,decide:true,closeReturn:true};
 if(u.role==='Operations'&&u.kind)return {...none,all:false,teams:u.teams??[]};
 throw new HttpError(403,'Replacements are not available for this account.');
}
const abilities=({create,decide,linkJob,closeReturn}:Actor):ReplacementAccess=>({create,decide,linkJob,closeReturn});
async function sites(c:Db,ids?:string[]){
 return (await c.query(`${latestSites} WHERE ($1::text[] IS NULL OR site_id=ANY($1::text[])) ORDER BY site_id,version DESC`,[ids??null])).rows as {site_id:string;snapshot:any}[];
}
async function archivedSites(c:Db){return new Set((await c.query("SELECT jsonb_array_elements_text(records->'portalOperationSiteIds') AS id FROM test_workflow_archives WHERE key LIKE 'LOCAL-REVIEW-SAMPLES-%' AND jsonb_typeof(records->'portalOperationSiteIds')='array'")).rows.map(r=>r.id));}
const visibleSite=(r:{site_id:string;snapshot:any},archived:Set<string>)=>!archived.has(r.site_id)&&!r.snapshot.superseded&&!r.snapshot.transferred&&r.snapshot.cancelled!==true&&!isArchivedLegacySolar({...r.snapshot,id:r.site_id});
const siteFacts=(r:{site_id:string;snapshot:any})=>({name:String(r.snapshot.name??''),ipo:String(r.snapshot.ipo??''),customer:String(r.snapshot.customer??''),completedOn:operationsCompletionDate(r.snapshot)??null});

const rowsSql=`SELECT r.id,r.number::text,r.board_site_id,r.site,r.device,r.quantity,r.fault,r.reported_on::text,r.created_at,u.display_name AS created_by_name FROM replacement_requests r JOIN users u ON u.id=r.created_by`;
async function events(c:Db,ids:string[]):Promise<Event[]>{
 return (await c.query(`SELECT e.request_id,e.version,e.action,e.data,e.created_at,u.display_name AS by FROM replacement_request_events e JOIN users u ON u.id=e.created_by WHERE e.request_id=ANY($1::uuid[]) ORDER BY e.request_id,e.version`,[ids])).rows
  .map(({created_at,...e})=>({...e,at:new Date(created_at).toISOString()}));
}
/** What Inventory's own replacement case shows today: signed OUT, the customer's signature and the old device received. */
async function warrantyCases(c:Db,ids:string[]){
 if(!ids.length)return new Map<string,{documents:string[];sent:boolean;customerSigned:boolean;oldReturned:boolean}>();
 const cases=(await c.query('SELECT id,replacement_quantity::text,expected_return_quantity::text FROM inventory_material_replacement_cases WHERE id=ANY($1::uuid[])',[ids])).rows;
 const posted=(kind:string)=>`NOT EXISTS(SELECT 1 FROM inventory_signed_dispatch_pending p WHERE p.document_kind='${kind}' AND p.document_id=d.id AND NOT EXISTS(SELECT 1 FROM inventory_signed_dispatch_postings s WHERE s.document_kind=p.document_kind AND s.document_id=p.document_id))`;
 const out=(await c.query(`SELECT d.case_id,d.number,d.quantity::text,${posted('replacement-out')} AS posted,EXISTS(SELECT 1 FROM inventory_gate_pass_copies g WHERE g.document_kind='replacement-out' AND g.document_id=d.id AND g.copy_kind<>'signed-gate') AS customer_signed FROM inventory_material_replacement_dispatches d WHERE d.case_id=ANY($1::uuid[]) ORDER BY d.created_at,d.id`,[ids])).rows;
 const back=(await c.query(`SELECT d.case_id,d.number,d.quantity::text,${posted('replacement-in')} AS posted FROM inventory_material_replacement_returns d WHERE d.case_id=ANY($1::uuid[]) ORDER BY d.created_at,d.id`,[ids])).rows;
 const total=(rows:any[])=>rows.filter(r=>r.posted).reduce((n,r)=>n.plus(r.quantity),new Decimal(0));
 return new Map(cases.map(k=>{
  const sent=out.filter(d=>d.case_id===k.id),returned=back.filter(d=>d.case_id===k.id);
  return [k.id as string,{documents:[...sent,...returned].map(d=>d.number as string),sent:total(sent).gte(k.replacement_quantity),customerSigned:sent.length>0&&sent.every(d=>d.customer_signed),oldReturned:total(returned).gte(k.expected_return_quantity??k.replacement_quantity)}];
 }));
}
const last=(list:Event[],action:string)=>list.filter(e=>e.action===action).at(-1);
async function present(c:Db,rows:Row[],all:Event[]):Promise<ReplacementRequest[]>{
 const own=new Map(rows.map(r=>[r.id,all.filter(e=>e.request_id===r.id)]));
 const cases=await warrantyCases(c,all.filter(e=>e.action==='warranty-case').map(e=>e.data.caseId));
 const jobs=new Map((await sites(c,all.filter(e=>e.action==='job-linked').map(e=>e.data.siteId))).map(s=>[s.site_id,s]));
 return rows.map(r=>{
  const list=own.get(r.id)!,decision=last(list,'decided'),caseId=last(list,'warranty-case')?.data.caseId as string|undefined,linked=caseId?cases.get(caseId):undefined;
  const notReturned=last(list,'not-returned'),jobId=last(list,'job-linked')?.data.siteId as string|undefined,job=jobId?jobs.get(jobId):undefined,kind=decision?.data.kind??null;
  const photos=[...new Map(list.flatMap(e=>(e.data.photos??[]) as ReplacementFile[]).map(p=>[p.id,p])).values()];
  return {id:r.id,reference:replacementReference(r.number),version:list.at(-1)!.version,kind,
   stage:replacementStage({cancelled:list.some(e=>e.action==='cancelled'),kind,warranty:linked?{...linked,notReturned:!!notReturned}:null,job:job?{cancelled:job.snapshot.cancelled===true,completed:operationsSiteBucket(job.snapshot)==='completed'}:null}),
   site:{id:r.board_site_id,...r.site},device:r.device,quantity:r.quantity,fault:r.fault,reportedOn:r.reported_on,reportedBy:r.created_by_name,createdAt:new Date(r.created_at).toISOString(),
   cause:decision?.data.cause??'',serial:decision?.data.serial??'',photos,
   warranty:caseId&&linked?{caseId,...linked,notReturnedReason:notReturned?.data.reason??null}:null,
   job:job?{siteId:job.site_id,name:String(job.snapshot.name??''),ipo:String(job.snapshot.ipo??''),cancelled:job.snapshot.cancelled===true}:null};
 });
}
async function photosOf(c:Db,siteId:string,ids:string[]){
 const files=(await c.query('SELECT id,filename AS name,media_type AS "mediaType" FROM operations_board_files WHERE site_id=$1 AND id=ANY($2::uuid[])',[siteId,ids])).rows;
 if(files.length!==ids.length)throw new HttpError(422,'Upload the photos to this site first.');
 return ids.map(id=>files.find(f=>f.id===id));
}
async function addEvent(c:PoolClient,actor:string,requestId:string,next:number,action:string,data:unknown,key:string,fingerprint:string){
 await c.query('INSERT INTO replacement_request_events(id,request_id,version,action,data,request_key,request_sha256,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[randomUUID(),requestId,next,action,JSON.stringify(data),key,fingerprint,actor]);
 await c.query('INSERT INTO audit_log(user_id,action) VALUES($1,$2)',[actor,`replacement.${action}:${requestId}`]);
}
async function replayed(c:Db,actor:string,key:string,fingerprint:string){
 await c.query("SELECT pg_advisory_xact_lock(hashtextextended('replacement.request.'||$1,0))",[key]);
 const old=(await c.query('SELECT request_id,request_sha256,created_by FROM replacement_request_events WHERE request_key=$1',[key])).rows[0];
 if(old&&(old.request_sha256!==fingerprint||old.created_by!==actor))throw new HttpError(409,'This request key was used for a different record.');
 return old?.request_id as string|undefined;
}
/** Called by Inventory inside the transaction that opens its replacement case, so the case and its link are saved together. */
export async function linkWarrantyCase(c:PoolClient,actor:string,requestId:string,input:{caseId:string;quantity:string;requestKey:string;site?:{siteId?:string|null;registeredSiteId?:string|null;siteName?:string}}){
 const row=(await c.query(rowsSql+' WHERE r.id=$1 FOR UPDATE OF r',[requestId])).rows[0] as Row|undefined;
 if(!row)throw new HttpError(404,'Replacement request not found.');
 const [request]=await present(c,[row],await events(c,[requestId]));
 if(request.kind!=='warranty'||request.stage!=='send'||request.warranty)throw new HttpError(409,`${request.reference} is not waiting for Inventory. Refresh the list.`);
 if(!new Decimal(input.quantity).eq(request.quantity))throw new HttpError(422,`${request.reference} is for ${request.quantity}. Enter the same quantity.`);
 if(input.site){
  const board=(await sites(c,[row.board_site_id]))[0],ids=[row.board_site_id,board?.snapshot.origin?.ipoId].filter(Boolean);
  if(![input.site.siteId,input.site.registeredSiteId].some(id=>id&&ids.includes(id))&&plain(input.site.siteName)!==plain(request.site.name))throw new HttpError(422,`${request.reference} is for ${request.site.name}. Select the DO of that site.`);
 }
 await addEvent(c,actor,requestId,request.version+1,'warranty-case',{caseId:input.caseId},randomUUID(),sha(input));
}

export class ReplacementRequestsRepository{
 constructor(private pool:Pool){}
 private async scoped(c:Db,a:Actor,rows:Row[]){
  if(a.all)return rows;
  const teams=new Map((await sites(c,rows.map(r=>r.board_site_id))).map(s=>[s.site_id,s.snapshot.operationsTeam]));
  return rows.filter(r=>a.teams.includes(teams.get(r.board_site_id)));
 }
 async abilities(actor:string){return abilities(await replacementAccess(this.pool,actor));}
 async list(actor:string){
  const a=await replacementAccess(this.pool,actor),rows=await this.scoped(this.pool,a,(await this.pool.query(rowsSql+' ORDER BY r.number DESC')).rows);
  return {access:abilities(a),requests:await present(this.pool,rows,await events(this.pool,rows.map(r=>r.id)))};
 }
 private async one(c:Db,a:Actor,id:string,lock=false){
  const rows=await this.scoped(c,a,(await c.query(rowsSql+' WHERE r.id=$1'+(lock?' FOR UPDATE OF r':''),[id])).rows);
  if(!rows.length)throw new HttpError(404,'Replacement request not found.');
  const history=await events(c,[id]);return {request:(await present(c,rows,history))[0],history};
 }
 async detail(actor:string,id:string){
  const a=await replacementAccess(this.pool,actor),{request,history}=await this.one(this.pool,a,id);
  return {access:abilities(a),request,history:history.map(({request_id,...e})=>e)};
 }
 /** Finished sites that a failed device can be recorded for. */
 async sites(actor:string){
  if(!(await replacementAccess(this.pool,actor)).create)throw new HttpError(403,'You cannot record a replacement.');
  const archived=await archivedSites(this.pool);
  return {sites:(await sites(this.pool)).filter(s=>visibleSite(s,archived)&&operationsSiteBucket(s.snapshot)==='completed').map(s=>({id:s.site_id,...siteFacts(s)})).sort((x,y)=>x.name.localeCompare(y.name))};
 }
 /** New jobs that could be the paid replacement: issued through the portal since the complaint date. */
 private async jobRows(c:Db,request:ReplacementRequest){
  const since=new Set((await c.query("SELECT v.site_id FROM operations_board_versions v WHERE v.version=1 AND (v.created_at AT TIME ZONE 'Asia/Karachi')::date>=$1::date AND v.site_id<>$2",[request.reportedOn,request.site.id])).rows.map(r=>r.site_id));
  const archived=await archivedSites(c);
  return since.size?(await sites(c,[...since])).filter(s=>s.snapshot.origin?.kind==='live-ipo-handoff'&&visibleSite(s,archived)):[];
 }
 async jobs(actor:string,id:string){
  const a=await replacementAccess(this.pool,actor);if(!a.linkJob)throw new HttpError(403,'Coordination links the new job.');
  return {jobs:(await this.jobRows(this.pool,(await this.one(this.pool,a,id)).request)).map(s=>({id:s.site_id,...siteFacts(s)}))};
 }
 async labels(actor:string){await replacementAccess(this.pool,actor);return {labels:await replacementLabels(this.pool)};}
 async report(actor:string,raw:z.infer<typeof reportSchema>){
  const input=reportSchema.parse(raw),fingerprint=sha(input);
  if(input.reportedOn>karachiToday())throw new HttpError(422,'The complaint date cannot be in the future.');
  const id=await transaction(this.pool,async c=>{
   await lockActiveActor(c,actor);const a=await replacementAccess(c,actor);if(!a.create)throw new HttpError(403,'You cannot record a replacement.');
   const old=await replayed(c,actor,input.requestKey,fingerprint);if(old)return old;
   const site=(await sites(c,[input.siteId]))[0];
   if(!site||!visibleSite(site,await archivedSites(c)))throw new HttpError(404,'Site not found.');
   if(operationsSiteBucket(site.snapshot)!=='completed')throw new HttpError(409,'This site is not completed yet. Replace the device within its own job.');
   const photos=await photosOf(c,input.siteId,input.photoIds),requestId=randomUUID();
   if(input.kind&&!photos.length)throw new HttpError(422,'Attach a photo of the failed device.');
   await c.query('INSERT INTO replacement_requests(id,board_site_id,site,device,quantity,fault,reported_on,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[requestId,input.siteId,siteFacts(site),input.device,input.quantity,input.fault,input.reportedOn,actor]);
   await addEvent(c,actor,requestId,1,'reported',{photos},input.requestKey,fingerprint);
   // Decided while recording: the fault is the cause, so nothing is typed twice.
   if(input.kind)await addEvent(c,actor,requestId,2,'decided',{kind:input.kind,cause:input.fault,serial:input.serial,photos:[]},randomUUID(),fingerprint);
   return requestId;
  });
  return this.detail(actor,id);
 }
 async step(actor:string,id:string,raw:z.infer<typeof stepSchema>){
  const input=stepSchema.parse(raw),fingerprint=sha({id,...input});
  await transaction(this.pool,async c=>{
   await lockActiveActor(c,actor);const a=await replacementAccess(c,actor);
   if(await replayed(c,actor,input.requestKey,fingerprint))return;
   const {request}=await this.one(c,a,id,true);
   if(request.version!==input.version)throw new HttpError(409,'This request changed. Refresh before continuing.');
   if(['finished','cancelled'].includes(request.stage))throw new HttpError(409,'This request is already closed.');
   const save=(action:string,data:unknown)=>addEvent(c,actor,id,request.version+1,action,data,input.requestKey,fingerprint);
   if(input.action==='decide'){
    if(!a.decide)throw new HttpError(403,'Coordination, the Operations head or Management decides Warranty or Paid.');
    if(request.warranty||request.job)throw new HttpError(409,'Work has already started on this decision, so it cannot be changed.');
    const photos=await photosOf(c,request.site.id,input.photoIds);
    if(!photos.length&&!request.photos.length)throw new HttpError(422,'Attach a photo of the failed device.');
    return save('decided',{kind:input.kind,cause:input.cause,serial:input.serial,photos});
   }
   if(input.action==='link-job'){
    if(!a.linkJob)throw new HttpError(403,'Coordination links the new job.');
    if(request.stage!=='job')throw new HttpError(409,'This request is not waiting for a new job.');
    const job=(await this.jobRows(c,request)).find(s=>s.site_id===input.siteId);
    if(!job)throw new HttpError(422,'Select a new job issued after this complaint.');
    return save('job-linked',{siteId:job.site_id,ipoId:job.snapshot.origin?.ipoId??null});
   }
   if(input.action==='not-returned'){
    if(!a.closeReturn)throw new HttpError(403,'Inventory or the Operations head records this.');
    if(request.stage!=='return'||request.warranty!.oldReturned||request.warranty!.notReturnedReason)throw new HttpError(409,'This request is not waiting for the old device.');
    return save('not-returned',{reason:input.reason});
   }
   if(!a.create)throw new HttpError(403,'You cannot cancel this request.');
   if(request.warranty||request.job)throw new HttpError(409,'Work has already started, so this request cannot be cancelled.');
   return save('cancelled',{reason:input.reason});
  });
  return this.detail(actor,id);
 }
 async upload(actor:string,siteId:string,raw:z.infer<typeof fileSchema>){
  const a=await replacementAccess(this.pool,actor);if(!a.create&&!a.decide)throw new HttpError(403,'You cannot add photos here.');
  const file=checkedSiteFile(fileSchema.parse(raw));
  return transaction(this.pool,async c=>{
   await lockActiveActor(c,actor);
   if(!(await c.query('SELECT 1 FROM operations_board_sites WHERE id=$1 FOR UPDATE',[siteId])).rowCount)throw new HttpError(404,'Site not found.');
   return saveSiteFile(c,actor,siteId,file);
  });
 }
 /** Only photos attached to a request this account can open, or its own upload that is not saved yet. */
 async download(actor:string,fileId:string){
  const a=await replacementAccess(this.pool,actor);
  const rows=(await this.pool.query(rowsSql+` WHERE EXISTS(SELECT 1 FROM replacement_request_events e WHERE e.request_id=r.id AND e.data->'photos' @> $1::jsonb)`,[JSON.stringify([{id:fileId}])])).rows;
  const file=(await this.pool.query('SELECT filename,media_type,content,created_by FROM operations_board_files WHERE id=$1',[fileId])).rows[0];
  if(!file||file.created_by!==actor&&!(await this.scoped(this.pool,a,rows)).length)throw new HttpError(404,'Photo not found.');
  await withStoredContent(this.pool,'operations_board_files',file,{id:fileId});
  await this.pool.query('INSERT INTO audit_log(user_id,action) VALUES($1,$2)',[actor,'replacement.photo:'+fileId]);
  return file as {filename:string;media_type:string;content:Buffer};
 }
}
