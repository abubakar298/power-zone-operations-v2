import {randomUUID} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import type {EmailDelivery,EmailAttachment} from '../email/delivery.js';
import type {SiteEmailConfig} from '../config.js';
import {buildIpoPdf} from '../orders/document-renderers.js';
import {storedSize,withStoredContent} from '../documents/stored-content.js';
import {references,rfcMessageIds} from './model.js';
import {collectSiteFile,docKey,type SiteDoc,type SiteDocSource} from './site-file.js';

/**
 * Automatic site email (owner, 18 Dec 2026). Fully automatic, no Admin step:
 * - off: nothing is prepared or sent.
 * - preview: each complete site's email is prepared and shown on its site page, never sent.
 * - live: ONE email per site, sent once every document is saved; a document replaced or added later goes as one
 *   "corrected version" reply in the same thread. Sites whose documents were all saved before the start are skipped.
 * Signed files are attached exactly as uploaded; very large sets are split over several emails in one thread.
 */
const MAX_RAW_BYTES=27*1024*1024,CHECKS_PER_RUN=20;
export const sendFailedReason='The email could not be sent';
class Hold extends Error{}
type Manifest={sr:number;label:string;source:SiteDocSource;filename:string;size:number};
type Context={customer:string;site:string;ipo:string;order:string;key:string;subject:string};

export function attachmentParts<T extends {size:number}>(files:T[],limit=MAX_RAW_BYTES):T[][]{
 const parts:T[][]=[[]];let size=0;
 for(const f of files){
  if(f.size>limit||f.size<1)throw new Hold('A document is too large or empty to attach');
  if(size+f.size>limit&&parts.at(-1)!.length){parts.push([]);size=0;}
  parts.at(-1)!.push(f);size+=f.size;
 }
 return parts;
}
export function replyHeaders(thread:{last_message_id?:string;reference_ids?:string[]}){
 const last=rfcMessageIds(thread.last_message_id)[0];
 return last?{'In-Reply-To':last,References:references(thread.reference_ids??[],last).join(' ')}:undefined;
}
/** The email text. SR# numbers every document of the email in order, across split emails. */
export function siteEmailText(kind:'complete'|'corrected',context:Pick<Context,'customer'|'site'|'ipo'|'order'>,documents:{sr:number;label:string;filename:string}[],part?:{n:number;of:number}){
 return [
  kind==='complete'?'Subject: Complete site documents.':'Subject: Corrected version (document replaced or added after the site email).',
  [context.customer,context.site].filter(Boolean).join(' · '),
  `IPO: ${context.ipo}${context.order?' · Order '+context.order:''}`,
  'Attached documents:\n'+documents.map(d=>`${d.sr}. ${d.label} (${d.filename})`).join('\n'),
  part&&part.of>1?`Email ${part.n} of ${part.of}: the documents are split over ${part.of} emails because of their size.`:'',
  kind==='complete'?'Sent automatically by the Power Zone portal once every document for this site was saved.':'Sent automatically by the Power Zone portal.',
 ].filter(Boolean).join('\n\n');
}
/** A stored evidence file: its database copy, or its verified R2 copy once the database copy is empty. */
async function stored(c:PoolClient,table:string,row:any,bytes:boolean){
 if(!row)return row;
 const {file_id:id,...file}=row;
 file.size=await storedSize(c,table,id,file.size);
 return bytes?withStoredContent(c,table,file,{id}):file;
}
type IpoPdf=typeof buildIpoPdf;
async function source(c:PoolClient,ref:SiteDocSource,bytes=false,ipoPdf:IpoPdf=buildIpoPdf){
 const content=bytes?',content':'';
 if(ref.kind==='operations')return stored(c,'operations_board_files',(await c.query(`SELECT id::text AS file_id,filename,octet_length(content) AS size${content} FROM operations_board_files WHERE id=$1 AND site_id=$2`,[ref.id,ref.siteId])).rows[0],bytes);
 if(ref.kind==='inventory')return stored(c,'inventory_material_evidence',(await c.query(`SELECT id::text AS file_id,original_name AS filename,octet_length(content) AS size${content} FROM inventory_material_evidence WHERE id=$1`,[ref.id])).rows[0],bytes);
 if(ref.kind==='po')return stored(c,'customer_po_documents',(await c.query(`SELECT id::text AS file_id,filename,octet_length(content) AS size${content} FROM customer_po_documents WHERE id=$1`,[ref.id])).rows[0],bytes);
 if(ref.kind==='workflow-file')return stored(c,'project_workflow_files',(await c.query(`SELECT id::text AS file_id,filename,octet_length(content) AS size${content} FROM project_workflow_files WHERE id=$1`,[ref.id])).rows[0],bytes);
 const row=(await c.query('SELECT number,snapshot FROM internal_purchase_orders WHERE id=$1',[ref.id])).rows[0];
 if(!row||row.snapshot.historicalImport)throw new Hold('The IPO document is not available');
 // PT/costing pages are internal: never attach them.
 const pdf=ipoPdf(row.snapshot,row.number,null,{includePt:false});
 return {filename:row.number.replace(/[^a-zA-Z0-9_-]/g,'-')+'.pdf',size:pdf.length,...(bytes?{content:pdf}:{})};
}
/** The site's thread: an existing hand-kept thread from the checked mailbox index, else a new one. */
async function threadFor(c:PoolClient,context:Context){
 const current=(await c.query('SELECT * FROM ipo_document_email_threads WHERE identity_key=$1',[context.key])).rows[0];
 if(current)return current;
 const candidates=(await c.query('SELECT * FROM ipo_mailbox_thread_index WHERE identity_key=$1',[context.key])).rows;
 const allowed=candidates.filter(r=>['unique_thread','confirmed_current'].includes(r.routing_decision));
 if(allowed.length>1||candidates.length&&!allowed.length)throw new Hold('The existing email thread for this IPO is unclear');
 if(!context.order&&(await c.query("SELECT 1 FROM ipo_mailbox_thread_index WHERE ipo=$1 AND order_number<>'' LIMIT 1",[context.ipo])).rowCount)throw new Hold('This shared IPO needs its exact programme order number');
 const found=allowed[0],ids=found?references(found.reference_ids,found.message_id):[];
 await c.query(`INSERT INTO ipo_document_email_threads(identity_key,subject,root_message_id,last_message_id,reference_ids,gmail_thread_id) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,[context.key,found?.subject??context.subject,ids[0]??null,found?.message_id??null,JSON.stringify(ids),found?.gmail_thread_id??null]);
 return (await c.query('SELECT * FROM ipo_document_email_threads WHERE identity_key=$1',[context.key])).rows[0];
}

export class SiteEmailWorker {
 /** ipoPdf is replaceable only so tests need no full IPO snapshot. */
 constructor(private pool:Pool,private config:SiteEmailConfig,private ipoPdf:IpoPdf=buildIpoPdf){}
 /** One run: continue one email being sent, or check up to 20 changed sites. Serialised across app instances. */
 async runOnce(delivery:EmailDelivery){
  const {mode,problem}=this.config;
  if(mode==='off'||problem)return;
  if(mode==='live'&&(!delivery.configured||!delivery.getMessageId))return;
  const c=await this.pool.connect();let locked=false;
  try{
   locked=(await c.query("SELECT pg_try_advisory_lock(hashtext('site-email-worker')) AS locked")).rows[0].locked;
   if(!locked)return;
   const from=await this.startedAt(c);
   if(mode==='live'&&await this.deliverDue(c,delivery))return;
   const due=(await c.query("SELECT site_id FROM site_email_files WHERE next_check_at<=now() AND state<>'sending' ORDER BY next_check_at,site_id LIMIT $1",[CHECKS_PER_RUN])).rows;
   for(const row of due)await this.check(c,row.site_id,from);
  }finally{if(locked)await c.query("SELECT pg_advisory_unlock(hashtext('site-email-worker'))").catch(()=>{});c.release();}
 }
 /** When this mode started. The first live run re-checks sites that were only previewed. */
 private async startedAt(c:PoolClient):Promise<Date>{
  const column=this.config.mode==='live'?'site_email_live_from':'site_email_preview_from';
  const before=(await c.query(`SELECT ${column} AS at FROM ipo_document_email_settings WHERE singleton`)).rows[0]?.at;
  if(before)return new Date(before);
  const at=(await c.query(`UPDATE ipo_document_email_settings SET ${column}=now() WHERE singleton RETURNING ${column} AS at`)).rows[0].at;
  if(this.config.mode==='live')await c.query("UPDATE site_email_files SET next_check_at=now() WHERE state='ready'");
  return new Date(at);
 }
 private async save(c:PoolClient,siteId:string,state:string,fields:{identity?:string|null;missing?:string[];reason?:string|null;preview?:unknown}={}){
  await c.query(`UPDATE site_email_files SET state=$2,identity_key=COALESCE($3,identity_key),missing=$4,reason=$5,preview=$6,checked_at=now(),next_check_at=now()+interval '1 day',updated_at=now() WHERE site_id=$1`,
   [siteId,state,fields.identity??null,JSON.stringify(fields.missing??[]),fields.reason??null,fields.preview===undefined?null:JSON.stringify(fields.preview)]);
 }
 private async check(c:PoolClient,siteId:string,from:Date){
  const row=(await c.query('SELECT * FROM site_email_files WHERE site_id=$1',[siteId])).rows[0];
  if(!row)return;
  // A failed send waits for a technical check; it is never retried into a duplicate.
  if(row.state==='held'&&String(row.reason??'').startsWith(sendFailedReason))return this.save(c,siteId,'held',{reason:row.reason});
  const file=await collectSiteFile(c,siteId);
  const identity=file.identity?.key??null;
  if(file.hold)return this.save(c,siteId,'held',{identity,reason:file.hold});
  const customers=this.config.customers.map(v=>v.toLowerCase());
  if(customers.length&&!file.customers.some(v=>customers.includes(v.toLowerCase())))return this.save(c,siteId,'not-switched-on',{identity,reason:'Automatic email is not switched on for this customer yet.'});
  if(file.missing.length)return this.save(c,siteId,'waiting',{identity,missing:file.missing});
  const sent=new Set<string>(row.sent_documents??[]);
  let kind:'complete'|'corrected'='complete',documents:SiteDoc[]=file.documents;
  if(sent.size){
   kind='corrected';documents=file.documents.filter(d=>!sent.has(docKey(d)));
   if(!documents.length)return this.save(c,siteId,'sent',{identity});
  }else if(Math.max(...file.documents.map(d=>Date.parse(d.savedAt)))<from.getTime())
   return this.save(c,siteId,'before-start',{identity,reason:'Every document was saved before automatic email started, so this site keeps its hand-kept thread.'});
  const context:Context={customer:file.identity!.customer,site:file.identity!.site,ipo:file.identity!.ipo,order:file.identity!.order,key:file.identity!.key,subject:file.identity!.subject};
  if(this.config.mode==='preview')return this.save(c,siteId,'ready',{identity,preview:{kind,subject:context.subject,to:this.config.to,cc:this.config.cc,documents:documents.map((d,i)=>({sr:i+1,label:d.label}))}});
  await c.query('BEGIN');
  try{
   await c.query('INSERT INTO site_email_sends(id,site_id,identity_key,kind,subject,context,documents) VALUES($1,$2,$3,$4,$5,$6,$7)',[randomUUID(),siteId,context.key,kind,context.subject,JSON.stringify(context),JSON.stringify(documents)]);
   await c.query(`UPDATE site_email_files SET state='sending',identity_key=$2,missing='[]',reason=NULL,preview=NULL,sent_documents=$3,checked_at=now(),updated_at=now() WHERE site_id=$1`,[siteId,context.key,JSON.stringify([...sent,...documents.map(docKey)])]);
   await c.query('COMMIT');
  }catch(error){await c.query('ROLLBACK');throw error;}
 }
 /** Sends the next part of one email, saving provider acceptance before the reply reference. */
 private async deliverDue(c:PoolClient,delivery:EmailDelivery){
  const send=(await c.query("SELECT * FROM site_email_sends WHERE state='sending' AND next_attempt_at<=now() ORDER BY created_at,id LIMIT 1")).rows[0];
  if(!send)return false;
  try{
   const context=send.context as Context,thread=await threadFor(c,context);
   let parts=(await c.query('SELECT * FROM site_email_send_parts WHERE send_id=$1 ORDER BY part',[send.id])).rows;
   if(!parts.length){
    const manifest:Manifest[]=[];
    for(const [i,doc] of (send.documents as SiteDoc[]).entries()){
     const file=await source(c,doc.source,false,this.ipoPdf);
     if(!file)throw new Hold('A saved document is no longer available');
     manifest.push({sr:i+1,label:doc.label,source:doc.source,filename:file.filename,size:Number(file.size)});
    }
    await c.query('BEGIN');
    try{
     for(const [part,files] of attachmentParts(manifest).entries())await c.query('INSERT INTO site_email_send_parts(send_id,part,documents) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[send.id,part+1,JSON.stringify(files)]);
     await c.query('COMMIT');
    }catch(error){await c.query('ROLLBACK');throw error;}
    parts=(await c.query('SELECT * FROM site_email_send_parts WHERE send_id=$1 ORDER BY part',[send.id])).rows;
   }
   const part=parts.find(p=>!p.message_id);
   if(part&&!part.provider_id){
    const files=part.documents as Manifest[],attachments:EmailAttachment[]=[];
    for(const f of files){const file=await source(c,f.source,true,this.ipoPdf);if(!file?.content)throw new Hold('A saved document is no longer available');attachments.push({filename:file.filename.replace(/[\r\n\0]/g,' '),content:file.content.toString('base64')});}
    const provider=await delivery.send({
     ...(this.config.from?{from:{address:this.config.from,...(this.config.fromName?{name:this.config.fromName}:{})}}:{}),
     to:this.config.to!,cc:this.config.cc,subject:thread.subject,headers:replyHeaders(thread),attachments,
     text:siteEmailText(send.kind,context,files,{n:part.part,of:parts.length}),
    },`site-email:${send.id}:${part.part}`);
    await c.query('UPDATE site_email_send_parts SET provider_id=$3,sent_at=now() WHERE send_id=$1 AND part=$2',[send.id,part.part,provider]);part.provider_id=provider;
   }
   const messageId=part?await delivery.getMessageId!(part.provider_id):null;
   if(part&&!messageId){await c.query("UPDATE site_email_sends SET next_attempt_at=now()+interval '1 minute',reason='Waiting for the email reference' WHERE id=$1",[send.id]);return true;}
   await c.query('BEGIN');
   try{
    if(part){
     await c.query('UPDATE site_email_send_parts SET message_id=$3 WHERE send_id=$1 AND part=$2',[send.id,part.part,messageId]);
     await c.query('UPDATE ipo_document_email_threads SET root_message_id=COALESCE(root_message_id,$2),last_message_id=$2,reference_ids=$3,updated_at=now() WHERE identity_key=$1',[context.key,messageId,JSON.stringify(references(thread.reference_ids,messageId))]);
    }
    const finished=parts.every(p=>p.part===part?.part||p.message_id);
    await c.query(`UPDATE site_email_sends SET state=CASE WHEN $2 THEN 'sent' ELSE 'sending' END,sent_at=CASE WHEN $2 THEN now() END,attempts=0,reason=NULL,next_attempt_at=now() WHERE id=$1`,[send.id,finished]);
    if(finished)await c.query(`UPDATE site_email_files SET state='sent',sent_at=now(),next_check_at=now()+interval '1 day',updated_at=now() WHERE site_id=$1 AND state='sending'`,[send.site_id]);
    await c.query('COMMIT');
   }catch(error){await c.query('ROLLBACK');throw error;}
  }catch(error){
   // No provider bodies, addresses or document content in reasons or logs.
   const hold=error instanceof Hold,reason=hold?(error as Error).message:'Email delivery was interrupted';
   const failed=(await c.query(`UPDATE site_email_sends SET state=CASE WHEN $2 OR attempts>=4 THEN 'failed' ELSE 'sending' END,reason=$3,attempts=attempts+1,next_attempt_at=now()+interval '5 minutes' WHERE id=$1 RETURNING state`,[send.id,hold,reason])).rows[0].state==='failed';
   if(failed)await c.query(`UPDATE site_email_files SET state='held',reason=$2,updated_at=now() WHERE site_id=$1`,[send.site_id,`${sendFailedReason}: ${reason}.`]);
  }
  return true;
 }
}

export type SiteEmailStatus={state:string;missing:string[];reason:string|null;preview:any;sentAt:string|null;checkedAt:string|null};
/** Read-only status for the site page. */
export async function siteEmailStatus(pool:Pool,siteId:string):Promise<SiteEmailStatus|null>{
 const row=(await pool.query('SELECT state,missing,reason,preview,sent_at,checked_at FROM site_email_files WHERE site_id=$1',[siteId])).rows[0];
 return row?{state:row.state,missing:row.missing??[],reason:row.reason,preview:row.preview,sentAt:row.sent_at?new Date(row.sent_at).toISOString():null,checkedAt:row.checked_at?new Date(row.checked_at).toISOString():null}:null;
}
