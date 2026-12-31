import {createCipheriv,createDecipheriv,createHash,randomBytes,randomUUID} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {Decimal} from 'decimal.js';
import {z} from 'zod';
import {HttpError} from '../http/errors.js';
import {transaction} from '../db/transaction.js';
import {storeUpload,withStoredContent} from '../documents/stored-content.js';
import {addDays,balance,dailyEmailDue,dailyEmailWindow,daysWithMbl,inFollowUpWindow,mblBillingCustomer,mblContactsReady,mblRecipients,mblStatus,pktDate,received,weeklyStatusDue,weeklySummary,type MblRecipientSettings,type WeeklyInvoice} from '../../shared/mbl-invoices.js';
import {billingEntries,matchBilling,rowRecords,type BillingPaymentRecord,type BillingReceipt,type BillingRow} from '../accounts/billing-payments.js';
import {receiptLedgerKey} from '../accounts/invoice-receipt-state.js';
import {digestEmail,renderMblEmail,testEmail,weeklyEmail,withoutLogo,type EmailContent} from './email.js';
import {weeklySummaryPdf} from './summary-pdf.js';
import {buildMime,newMessageId,smtpSend,type MimeAttachment} from './smtp.js';
import {planImport,type ImportPlanRow} from './import.js';

/** MBL invoice tracking (Accounts). Access: Admin, Management and Accounts.
 * Safety, as shipped: Review mode (nothing leaves until a person presses Send), Test delivery (internal CC only),
 * no MBL addresses, daily and weekly emails off. MBL gets at most one daily "invoices submitted" email and one weekly
 * status email (user decision, 1 December 2026), never one email per invoice. Passwords are sealed with MBL_EMAIL_SECRET_KEY and never returned. */
export const mblRoles=['Admin','Management','Accounts'];
export type MailTransport=(server:{host:string;port:number;username:string;password:string},from:string,recipients:string[],mime:string)=>Promise<string>;
export const smtpTransport:MailTransport=(server,from,recipients,mime)=>smtpSend(server,from,recipients,mime);

const date=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v=>!Number.isNaN(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().startsWith(v),'Enter a real date.');
const money=z.string().trim().regex(/^\d{1,12}(\.\d{1,2})?$/,'Enter the amount in PKR with up to 2 decimals.');
const text=(max:number)=>z.string().trim().max(max);
const upload=z.object({filename:z.string().trim().min(1).max(200),mediaType:z.enum(['application/pdf','image/jpeg','image/png']),base64:z.string().min(4).max(21_000_000)}).strict();
export const invoiceInputSchema=z.object({
 invoiceNumber:text(80).nullable(),poReference:text(120),branch:text(200),description:text(1000),
 amount:money.nullable(),issueDate:date.nullable(),invoicePending:z.boolean(),billingRowId:z.string().min(1).max(500).nullable().optional(),
}).strict();
export const invoiceUpdateSchema=invoiceInputSchema.extend({version:z.number().int().positive()}).strict();
export const submissionSchema=z.object({version:z.number().int().positive(),submittedOn:date,submittedBy:text(120),method:text(60).min(1),stamped:upload.nullable()}).strict();
export const fileSchema=z.object({kind:z.enum(['stamped','invoice']),file:upload}).strict();
export const pauseSchema=z.object({version:z.number().int().positive(),paused:z.boolean()}).strict();
export const paymentSchema=z.object({receivedOn:date,amount:money,taxWithheld:money,reference:text(120),note:text(1000),requestKey:z.uuid()}).strict();
export const paymentRemovalSchema=z.object({reason:text(500).min(3)}).strict();
const emails=z.array(z.email().max(254)).max(20);
export const settingsSchema=z.object({
 version:z.number().int().positive(),
 mblTo:emails,mblCc:emails,internalCc:emails,signature:text(1000),
 firstFollowUpDays:z.number().int().min(1).max(365),followUpEveryDays:z.number().int().min(1).max(365).optional(),
 followUpsEnabled:z.boolean().optional(),weeklyEnabled:z.boolean(),
 digestEnabled:z.boolean(),digestTime:z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),holidays:z.array(date).max(60),replyTo:z.union([z.literal(''),z.email().max(254)]),summaryWeekday:z.number().int().min(0).max(6),summaryTime:z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
 sendMode:z.enum(['review','auto']),deliveryMode:z.enum(['test','live']),
 senderName:text(100).min(1).regex(/^[^\r\n"<>]+$/),senderAddress:z.email().max(254),
 smtpHost:z.string().trim().min(1).max(253).regex(/^[a-zA-Z0-9.-]+$/),smtpPort:z.number().int().min(1).max(65535),
 footerAddress:text(300),footerUan:text(60),
 acknowledgeQueue:z.boolean().optional(),
}).strict();
export const passwordSchema=z.object({password:z.string().min(8).max(200)}).strict();
export const testEmailSchema=z.object({to:z.email().max(254)}).strict();
export const importSchema=z.object({csv:z.string().min(1).max(2_000_000),dryRun:z.boolean()}).strict();

type Settings=MblRecipientSettings&{version:number;signature:string;first_follow_up_days:number;follow_up_every_days:number;follow_ups_enabled:boolean;weekly_enabled:boolean;summary_weekday:number;summary_time:string;send_mode:'review'|'auto';sender_name:string;sender_address:string;smtp_host:string;smtp_port:number;smtp_password_sealed:string|null;password_set_at:Date|null;password_set_by:string|null;footer_address:string;footer_uan:string;digest_enabled:boolean;digest_time:string;holidays:string[];reply_to:string};
type Db=Pool|PoolClient;
const INVOICE_COLUMNS=`i.id,i.invoice_number,i.po_reference,i.branch,i.description,i.amount::text AS amount,i.issue_date::text AS issue_date,i.invoice_pending,i.submitted_on::text AS submitted_on,i.submitted_by,i.submission_method,i.paused,i.billing_row_id,i.version,i.created_at,i.updated_at`;
const PAYMENT_COLUMNS=`p.id,p.request_key,p.invoice_id,p.received_on::text AS received_on,p.amount::text AS amount,p.tax_withheld::text AS tax_withheld,p.reference,p.note,p.entered_at,eu.display_name AS entered_by_name,(r.payment_id IS NOT NULL) AS removed,r.reason AS removal_reason,r.removed_at,ru.display_name AS removed_by_name`;
const brandOf=(s:Settings)=>({signature:s.signature,footerAddress:s.footer_address,footerUan:s.footer_uan});
const safeError=(e:unknown)=>String((e as Error)?.message??'Sending failed.').replace(/[\r\n]+/g,' ').slice(0,480);
const interrupted='Sending was interrupted. Check the mailbox Sent folder before sending it again.';
const MAX_AUTO_ATTEMPTS=3;
// Gmail accepts 25 MB per email; base64 adds a third, so attachments stay under about 15 MB.
const MAX_ATTACHMENT_BYTES=15*1024*1024;

function sealSecret(value:string,secret:string){
 const key=createHash('sha256').update(secret).digest(),iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);
 const data=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);
 return ['v1',iv.toString('base64'),cipher.getAuthTag().toString('base64'),data.toString('base64')].join('.');
}
function unsealSecret(value:string,secret:string){
 const [version,iv,tag,data]=value.split('.');if(version!=='v1')throw new Error('Unknown password format');
 const decipher=createDecipheriv('aes-256-gcm',createHash('sha256').update(secret).digest(),Buffer.from(iv,'base64'));
 decipher.setAuthTag(Buffer.from(tag,'base64'));
 return Buffer.concat([decipher.update(Buffer.from(data,'base64')),decipher.final()]).toString('utf8');
}
function decodeUpload(file:z.infer<typeof upload>){
 const content=Buffer.from(file.base64,'base64');
 if(!content.length||content.length>15*1024*1024)throw new HttpError(400,'Choose a file up to 15 MB.');
 const magic=file.mediaType==='application/pdf'?content.subarray(0,5).toString('latin1')==='%PDF-':file.mediaType==='image/png'?content.subarray(0,4).equals(Buffer.from([0x89,0x50,0x4e,0x47])):content.subarray(0,3).equals(Buffer.from([0xff,0xd8,0xff]));
 if(!magic)throw new HttpError(400,'The file is not a readable PDF, JPEG or PNG.');
 return {content,sha256:createHash('sha256').update(content).digest('hex'),filename:file.filename.replace(/[\r\n\0/\\]/g,' ').trim()};
}

export interface BillingLookup {(actor:string):Promise<{rows:Record<string,any>[]}>}
/** Accounts → Billing rows for server work without a session (payments are read from here); null = none imported. */
export interface BillingRowsSource {():Promise<BillingRow[]|null>}
/** An item's payments come from Billing when it is linked or matched to one Billing row. */
const fromBilling=(state:string)=>state==='linked'||state==='matched';
type BillingSource={rows:BillingRow[]|null;receipts:BillingReceipt[];records:BillingPaymentRecord[]};
/** How invoiceRows gets Billing: read it now (outside a transaction), a copy read before the transaction
 * opened (Billing is read on its own connection, so never while a transaction holds this one), or skip it. */
type BillingRead='read'|'skip'|BillingSource;

export class MblInvoicesRepository {
 constructor(readonly pool:Pool,private options:{secretKey?:string;transport?:MailTransport;billing?:BillingLookup;billingRows?:BillingRowsSource;now?:()=>Date}={}){}
 private now(){return this.options.now?.()??new Date();}
 async access(actor:string,c:Db=this.pool){
  const u=(await c.query('SELECT role,active,display_name,email FROM users WHERE id=$1',[actor])).rows[0];
  if(!u?.active)throw new HttpError(401,'Your access has ended.');
  if(!mblRoles.includes(u.role))throw new HttpError(403,'Accounts access required.');
  return u as {role:string;display_name:string;email:string};
 }
 private async settingsRow(c:Db,lock=false):Promise<Settings>{
  return (await c.query(`SELECT *,holidays::text[] AS holidays FROM mbl_settings WHERE singleton${lock?' FOR UPDATE':''}`)).rows[0];
 }
 private async log(c:Db,invoiceId:string|null,actor:string|null,action:string,detail:Record<string,unknown>={}){
  await c.query('INSERT INTO mbl_invoice_activity(invoice_id,action,detail,actor) VALUES($1,$2,$3,$4)',[invoiceId,action,JSON.stringify(detail),actor]);
 }
 private async invoiceRows(c:Db,where='',params:unknown[]=[],read:BillingRead='read'){
  const invoices=(await c.query(`SELECT ${INVOICE_COLUMNS} FROM mbl_invoices i ${where} ORDER BY i.created_at DESC,i.id`,params)).rows;
  const ids=invoices.map(i=>i.id);
  const payments=ids.length?(await c.query(`SELECT ${PAYMENT_COLUMNS} FROM mbl_invoice_payments p JOIN users eu ON eu.id=p.entered_by LEFT JOIN mbl_invoice_payment_removals r ON r.payment_id=p.id LEFT JOIN users ru ON ru.id=r.removed_by WHERE p.invoice_id=ANY($1::uuid[]) ORDER BY p.received_on,p.entered_at`,[ids])).rows:[];
  const stamped=ids.length?(await c.query(`SELECT DISTINCT ON(invoice_id) invoice_id,id,filename FROM mbl_invoice_files WHERE kind='stamped' AND invoice_id=ANY($1::uuid[]) ORDER BY invoice_id,uploaded_at DESC`,[ids])).rows:[];
  const source:BillingSource=!ids.length||read==='skip'?{rows:[],receipts:[],records:[]}:read==='read'?await this.billingSource(this.pool):read;
  const linkedIds=ids.length?(await c.query('SELECT billing_row_id FROM mbl_invoices WHERE billing_row_id IS NOT NULL')).rows.map(r=>r.billing_row_id as string):[];
  const links=matchBilling(invoices,source.rows,mblBillingCustomer,linkedIds);
  return invoices.map(i=>{
   const link=links.get(i.id)!;
   const own=payments.filter(p=>p.invoice_id===i.id);
   const base={...i,stamped:stamped.find(f=>f.invoice_id===i.id)??null};
   const billing={state:link.state,note:link.note,rowId:link.row?.id??null,invoice:link.row?.invoice??null,site:link.row?.site??null,amount:link.row?.amount??null,pending:link.row?.pending??null,detail:null as string|null,notInBilling:null as string|null};
   if(!link.row||!fromBilling(link.state))return {...base,billing,payments:own.map(p=>({...p,source:'here'}))};
   // Billing counts the money: earlier copies of its payments are dropped, amounts typed here are shown but not
   // counted, and tax withheld typed here still counts (Billing does not hold it).
   const copies=new Set([...source.receipts.map(r=>r.id),...source.records.map(r=>r.id)]);
   const hand=own.filter(p=>!(p.request_key&&copies.has(p.request_key))).map(p=>({...p,source:'here',uncounted:!p.removed&&new Decimal(p.amount).gt(0)}));
   const tax=hand.filter(p=>!p.removed).reduce((n,p)=>n.plus(p.tax_withheld??0),new Decimal(0));
   const {entries,note}=billingEntries(i,link.row,rowRecords(link.row,source.receipts,source.records,receiptLedgerKey(link.row)),tax);
   const fromRow=entries.reduce((n,e)=>n.plus(e.amount),new Decimal(0)),typed=hand.filter(p=>p.uncounted).reduce((n,p)=>n.plus(p.amount),new Decimal(0));
   billing.detail=note;
   if(typed.gt(fromRow))billing.notInBilling=`PKR ${typed.minus(fromRow).toFixed(2)} entered here is not in Accounts → Billing, so it is not counted. Record that payment in Billing.`;
   const all=[...entries.map(e=>({...e,invoice_id:i.id,entered_by_name:'Accounts → Billing',removed:false})),...hand]
    .sort((a,b)=>(a.received_on??'').localeCompare(b.received_on??''));
   return {...base,billing,payments:all};
  });
 }
 /** Billing rows of every customer (matching needs the customer field) and this customer's receipts and
  * full-payment records. If Billing cannot be read, rows is null: items say so and keep hand entries. */
 private async billingSource(c:Db):Promise<BillingSource>{
  if(!this.options.billingRows)return {rows:[],receipts:[],records:[]};
  try{
   const rows=(await this.options.billingRows())??[];
   const own=rows.filter(r=>r.customer===mblBillingCustomer),rowIds=[...new Set(own.flatMap(r=>[r.id,r.legacyStageId]).filter(Boolean))];
   const receipts=(await c.query(`SELECT id,amount::text AS amount,payment_date::text AS payment_date,transaction_id,ledger_key,submission_id::text AS submission_id,invoice_reference FROM accounts_active_invoice_receipts WHERE customer=$1`,[mblBillingCustomer])).rows;
   const records=rowIds.length?(await c.query(`SELECT id,source_row_id,payment_date::text AS payment_date,transaction_id FROM accounts_payment_records WHERE source_row_id=ANY($1::text[])`,[rowIds])).rows:[];
   return {rows,receipts,records};
  }catch(error){
   console.error(JSON.stringify({event:'mbl_invoices.billing_unreadable',error:String((error as Error)?.message??error).slice(0,200)}));
   return {rows:null,receipts:[],records:[]};
  }
 }
 private decorate(i:any,today:string){
  const status=mblStatus(i,i.payments),days=daysWithMbl(i,i.payments,today);
  const live=i.payments.filter((p:any)=>!p.removed);
  return {...i,status,daysWithMbl:days,balance:balance(i,i.payments),paidTotal:received(i.payments).toFixed(2),taxWithheldTotal:live.reduce((n:Decimal,p:any)=>n.plus(p.tax_withheld),new Decimal(0)).toFixed(2)};
 }

 // ---------- Items ----------
 async list(actor:string){
  await this.access(actor);
  const today=pktDate(this.now()),settings=await this.settingsRow(this.pool);
  const items=(await this.invoiceRows(this.pool)).map(i=>this.decorate(i,today));
  const open=items.filter(i=>i.submitted_on&&i.status!=='Paid');
  const outbox=(await this.pool.query(`SELECT count(*) FILTER (WHERE status IN('queued','sending'))::int AS waiting,count(*) FILTER (WHERE status='failed')::int AS failed FROM mbl_email_log`)).rows[0];
  const summaries=(await this.pool.query('SELECT count(*)::int AS n FROM mbl_weekly_summaries')).rows[0].n;
  return {today,items,summaries,
   totals:{pending:open.reduce((n,i)=>i.balance==null?n:n.plus(i.balance),new Decimal(0)).toFixed(2),pendingCount:open.length,tbc:open.filter(i=>i.balance==null).length,over30:open.filter(i=>(i.daysWithMbl??0)>30).length,needsScan:items.filter(i=>i.submitted_on&&!i.stamped).length,
    notLinked:items.filter(i=>!i.invoice_pending&&i.status!=='Paid'&&!fromBilling(i.billing.state)).length,billingUnreadable:items.some(i=>i.billing.state==='unavailable')},
   outbox,mode:{send:settings.send_mode,delivery:settings.delivery_mode,contactsReady:mblContactsReady(settings),daily:settings.digest_enabled,weekly:settings.weekly_enabled}};
 }
 async detail(actor:string,id:string){
  await this.access(actor);
  const today=pktDate(this.now());
  const [row]=await this.invoiceRows(this.pool,'WHERE i.id=$1',[id]);
  if(!row)throw new HttpError(404,'MBL invoice not found.');
  const files=(await this.pool.query(`SELECT f.id,f.kind,f.filename,f.media_type,COALESCE(octet_length(f.content),(SELECT c.size FROM document_object_copies c WHERE c.source_table='mbl_invoice_files' AND c.source_column='content' AND c.source_id=f.id::text))::int AS size,f.uploaded_at,u.display_name AS uploaded_by_name FROM mbl_invoice_files f JOIN users u ON u.id=f.uploaded_by WHERE f.invoice_id=$1 ORDER BY f.uploaded_at DESC`,[id])).rows;
  const emails=(await this.pool.query(`SELECT e.id,e.kind,e.stage,e.mode,e.status,e.subject,e.to_addresses,e.cc_addresses,e.error,e.created_at,e.sent_at,u.display_name AS sent_by_name FROM mbl_email_log e LEFT JOIN users u ON u.id=e.sent_by WHERE e.invoice_id=$1 ORDER BY e.created_at DESC`,[id])).rows;
  const activity=(await this.pool.query(`SELECT a.id,a.action,a.detail,a.created_at,u.display_name AS actor_name FROM mbl_invoice_activity a LEFT JOIN users u ON u.id=a.actor WHERE a.invoice_id=$1 ORDER BY a.created_at DESC,a.id DESC`,[id])).rows;
  const settings=await this.settingsRow(this.pool);
  return {item:this.decorate(row,today),files,emails,activity,nextFollowUp:{reason:this.chasing(row,settings,today)}};
 }
 /** How the item appears in the emails to MBL (shown on its page). */
 private chasing(row:any,s:Settings,today:string){
  const status=mblStatus(row,row.payments);
  if(status==='Invoice pending')return 'Invoice pending: not in the emails to MBL until the invoice is raised.';
  if(status==='Paid')return 'Paid: no longer in the weekly status email.';
  if(!row.submitted_on)return 'Not submitted yet.';
  if(!row.stamped)return 'Upload the stamped scan first (Record submission). Until then it is not in the emails to MBL.';
  if(row.paused)return 'Paused: listed in the weekly status email, but its stamped copy is not attached.';
  const from=addDays(row.submitted_on,s.first_follow_up_days);
  return today>=from?'In the weekly status email, with its stamped copy attached.':`In the weekly status email; its stamped copy is attached from ${from} (${s.first_follow_up_days} days after the stamp date).`;
 }
 private async checkBilling(actor:string,billingRowId:string|null|undefined){
  if(!billingRowId)return;
  if(!this.options.billing)throw new HttpError(400,'Accounts → Billing is not available here.');
  const row=(await this.options.billing(actor)).rows.find(r=>r.id===billingRowId);
  if(!row||row.customer!=='Meezan Bank Limited')throw new HttpError(400,'That Accounts → Billing row is not a Meezan Bank invoice.');
 }
 async billingCandidates(actor:string){
  await this.access(actor);
  if(!this.options.billing)return {rows:[]};
  const linked=new Map((await this.pool.query('SELECT billing_row_id,id,invoice_number FROM mbl_invoices WHERE billing_row_id IS NOT NULL')).rows.map(r=>[r.billing_row_id,r]));
  const rows=(await this.options.billing(actor)).rows.filter(r=>r.customer==='Meezan Bank Limited');
  return {rows:rows.map(r=>({id:r.id,invoice:r.invoice??'',po:r.po??'',site:r.site??'',category:r.category??'',amount:r.amount??null,pending:r.pending??null,date:r.date??null,submission:r.submission??'',trackedBy:linked.get(r.id)??null}))};
 }
 async create(actor:string,input:z.infer<typeof invoiceInputSchema>){
  await this.access(actor);
  const clean=this.cleanInvoice(input);
  await this.checkBilling(actor,input.billingRowId);
  return transaction(this.pool,async c=>{
   const id=randomUUID();
   try{
    await c.query(`INSERT INTO mbl_invoices(id,invoice_number,po_reference,branch,description,amount,issue_date,invoice_pending,billing_row_id,created_by,updated_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10)`,
     [id,clean.invoiceNumber,clean.poReference,clean.branch,clean.description,clean.amount,clean.issueDate,clean.invoicePending,input.billingRowId??null,actor]);
   }catch(e){throw this.uniqueError(e);}
   await this.log(c,id,actor,'Created',{invoiceNumber:clean.invoiceNumber,invoicePending:clean.invoicePending});
   if(input.billingRowId)await this.log(c,id,actor,'Linked to Accounts → Billing',{billingRowId:input.billingRowId});
   return {id};
  });
 }
 private cleanInvoice(input:z.infer<typeof invoiceInputSchema>){
  const invoiceNumber=input.invoiceNumber?.trim()||null,amount=input.amount?.trim()||null;
  if(!input.invoicePending&&(!invoiceNumber||!amount))throw new HttpError(400,'Enter the invoice number and amount, or tick "Invoice pending".');
  if(amount&&new Decimal(amount).lte(0))throw new HttpError(400,'The amount must be more than zero.');
  return {...input,invoiceNumber,amount};
 }
 private uniqueError(e:unknown){
  const err=e as {code?:string;constraint?:string};
  if(err.code==='23505'&&err.constraint==='mbl_invoices_number')return new HttpError(409,'This invoice number is already tracked.');
  if(err.code==='23505'&&err.constraint==='mbl_invoices_billing_row')return new HttpError(409,'That Accounts → Billing row is already linked to another item.');
  return e;
 }
 private async lockInvoice(c:PoolClient,id:string,version?:number){
  const row=(await c.query(`SELECT ${INVOICE_COLUMNS} FROM mbl_invoices i WHERE i.id=$1 FOR UPDATE`,[id])).rows[0];
  if(!row)throw new HttpError(404,'MBL invoice not found.');
  if(version!==undefined&&row.version!==version)throw new HttpError(409,'Someone else changed this item. Refresh and try again.');
  return row;
 }
 async update(actor:string,id:string,input:z.infer<typeof invoiceUpdateSchema>){
  await this.access(actor);
  const clean=this.cleanInvoice(input);
  const before=(await this.pool.query('SELECT billing_row_id FROM mbl_invoices WHERE id=$1',[id])).rows[0];
  if(before&&(input.billingRowId??null)!==before.billing_row_id)await this.checkBilling(actor,input.billingRowId);
  return transaction(this.pool,async c=>{
   const row=await this.lockInvoice(c,id,input.version);
   const next={invoice_number:clean.invoiceNumber,po_reference:clean.poReference,branch:clean.branch,description:clean.description,amount:clean.amount==null?null:new Decimal(clean.amount).toFixed(2),issue_date:clean.issueDate,invoice_pending:clean.invoicePending,billing_row_id:input.billingRowId===undefined?row.billing_row_id:input.billingRowId};
   const changed=Object.entries(next).filter(([k,v])=>(row[k]??null)!==(v??null)).map(([k])=>k);
   if(!changed.length)return {id,version:row.version};
   try{
    await c.query(`UPDATE mbl_invoices SET invoice_number=$2,po_reference=$3,branch=$4,description=$5,amount=$6,issue_date=$7,invoice_pending=$8,billing_row_id=$9,version=version+1,updated_at=now(),updated_by=$10 WHERE id=$1`,
     [id,next.invoice_number,next.po_reference,next.branch,next.description,next.amount,next.issue_date,next.invoice_pending,next.billing_row_id,actor]);
   }catch(e){throw this.uniqueError(e);}
   if(row.invoice_pending&&!next.invoice_pending)await this.log(c,id,actor,'Invoice raised',{invoiceNumber:next.invoice_number,amount:next.amount});
   const other=changed.filter(k=>k!=='invoice_pending'&&k!=='billing_row_id');
   if(other.length)await this.log(c,id,actor,'Details changed',{fields:other});
   if(changed.includes('billing_row_id'))await this.log(c,id,actor,next.billing_row_id?'Linked to Accounts → Billing':'Accounts → Billing link removed',{billingRowId:next.billing_row_id});
   if(!row.invoice_pending&&next.invoice_pending)await this.log(c,id,actor,'Marked invoice pending');
   await this.discardStaleFollowUps(c,id,actor);
   return {id,version:row.version+1};
  });
 }
 private async saveFile(c:PoolClient,actor:string,invoiceId:string,kind:'stamped'|'invoice',file:z.infer<typeof upload>){
  const decoded=decodeUpload(file),id=randomUUID();
  const stored=await storeUpload('mbl_invoice_files','content',id,decoded.content,{media:file.mediaType,name:decoded.filename});
  await c.query('INSERT INTO mbl_invoice_files(id,invoice_id,kind,filename,media_type,content,sha256,uploaded_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[id,invoiceId,kind,decoded.filename,file.mediaType,stored.content,decoded.sha256,actor]);
  await stored.record(c);
  await this.log(c,invoiceId,actor,kind==='stamped'?'Stamped copy uploaded':'Invoice PDF uploaded',{filename:decoded.filename});
  return id;
 }
 async uploadFile(actor:string,id:string,input:z.infer<typeof fileSchema>){
  await this.access(actor);
  return transaction(this.pool,async c=>{await this.lockInvoice(c,id);return {id:await this.saveFile(c,actor,id,input.kind,input.file)};});
 }
 async file(actor:string,fileId:string){
  await this.access(actor);
  const f=(await this.pool.query(`SELECT f.filename,f.media_type,f.content,f.kind,i.invoice_number,i.branch FROM mbl_invoice_files f JOIN mbl_invoices i ON i.id=f.invoice_id WHERE f.id=$1`,[fileId])).rows[0];
  if(!f)throw new HttpError(404,'File not found.');
  await withStoredContent(this.pool,'mbl_invoice_files',f,{id:fileId});
  return f as {filename:string;media_type:string;content:Buffer;kind:string;invoice_number:string|null;branch:string};
 }
 /** "Record submission": the MBL stamp date and the stamped scan. The invoice goes in the next daily email. */
 async recordSubmission(actor:string,id:string,input:z.infer<typeof submissionSchema>){
  const user=await this.access(actor);
  if(input.submittedOn>pktDate(this.now()))throw new HttpError(400,'The stamp date cannot be in the future.');
  return transaction(this.pool,async c=>{
   const row=await this.lockInvoice(c,id,input.version);
   const hasStamped=(await c.query(`SELECT 1 FROM mbl_invoice_files WHERE invoice_id=$1 AND kind='stamped'`,[id])).rowCount;
   if(!input.stamped&&!hasStamped)throw new HttpError(400,'Upload the scan of the stamped copy.');
   if(input.stamped)await this.saveFile(c,actor,id,'stamped',input.stamped);
   await c.query(`UPDATE mbl_invoices SET submitted_on=$2,submitted_by=$3,submission_method=$4,submission_recorded_at=CASE WHEN invoice_pending THEN submission_recorded_at ELSE $6::timestamptz END,version=version+1,updated_at=now(),updated_by=$5 WHERE id=$1`,[id,input.submittedOn,input.submittedBy||user.display_name,input.method,actor,this.now()]);
   await this.log(c,id,actor,row.submitted_on?'Submission date changed':'Submission recorded',{submittedOn:input.submittedOn,previous:row.submitted_on,method:input.method});
   return {id,version:row.version+1,inDailyEmail:!row.invoice_pending};
  });
 }
 async setPaused(actor:string,id:string,input:z.infer<typeof pauseSchema>){
  await this.access(actor);
  return transaction(this.pool,async c=>{
   const row=await this.lockInvoice(c,id,input.version);
   if(row.paused===input.paused)return {id,version:row.version};
   await c.query('UPDATE mbl_invoices SET paused=$2,version=version+1,updated_at=now(),updated_by=$3 WHERE id=$1',[id,input.paused,actor]);
   await this.log(c,id,actor,input.paused?'Follow-ups paused':'Follow-ups resumed');
   await this.discardStaleFollowUps(c,id,actor);
   return {id,version:row.version+1};
  });
 }
 async addPayment(actor:string,id:string,input:z.infer<typeof paymentSchema>){
  await this.access(actor);
  if(input.receivedOn>pktDate(this.now()))throw new HttpError(400,'The date received cannot be in the future.');
  if(new Decimal(input.amount).plus(input.taxWithheld).lte(0))throw new HttpError(400,'Enter the amount received or the tax withheld.');
  const billing=await this.billingSource(this.pool);
  return transaction(this.pool,async c=>{
   const existing=(await c.query('SELECT id,invoice_id FROM mbl_invoice_payments WHERE request_key=$1',[input.requestKey])).rows[0];
   if(existing){if(existing.invoice_id!==id)throw new HttpError(409,'This request was already used.');return {id:existing.id};}
   const row=await this.lockInvoice(c,id);
   if(row.invoice_pending)throw new HttpError(400,'Raise the invoice (number and amount) before adding payments.');
   // Billing is the one place payments are recorded; here only tax withheld, or a payment for an item Billing does not have.
   const [current]=await this.invoiceRows(c,'WHERE i.id=$1',[id],billing);
   if(current.billing.state==='unavailable')throw new HttpError(503,'Accounts → Billing could not be read just now. Try again.');
   if(fromBilling(current.billing.state)&&new Decimal(input.amount).gt(0))throw new HttpError(400,'This invoice\'s payments come from Accounts → Billing. Record the payment there; only tax withheld is entered here.');
   const pid=randomUUID();
   await c.query('INSERT INTO mbl_invoice_payments(id,invoice_id,received_on,amount,tax_withheld,reference,note,request_key,entered_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',[pid,id,input.receivedOn,input.amount,input.taxWithheld,input.reference,input.note,input.requestKey,actor]);
   await this.log(c,id,actor,'Payment added',{receivedOn:input.receivedOn,amount:input.amount,taxWithheld:input.taxWithheld,reference:input.reference});
   await this.discardStaleFollowUps(c,id,actor);
   return {id:pid};
  });
 }
 async removePayment(actor:string,paymentId:string,input:z.infer<typeof paymentRemovalSchema>){
  await this.access(actor);
  return transaction(this.pool,async c=>{
   const p=(await c.query('SELECT p.invoice_id,p.amount::text AS amount,p.received_on::text AS received_on FROM mbl_invoice_payments p WHERE p.id=$1',[paymentId])).rows[0];
   if(!p)throw new HttpError(404,'Payment not found.');
   await this.lockInvoice(c,p.invoice_id);
   const done=await c.query('INSERT INTO mbl_invoice_payment_removals(payment_id,reason,removed_by) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[paymentId,input.reason,actor]);
   if(done.rowCount)await this.log(c,p.invoice_id,actor,'Payment removed',{amount:p.amount,receivedOn:p.received_on,reason:input.reason});
   return {id:paymentId};
  });
 }
 /** A follow-up waiting in the Outbox for an item that has since been paid, paused or set back to pending is discarded. */
 private async discardStaleFollowUps(c:Db,invoiceId:string,actor:string|null){
  // Inside a transaction: Billing is not read here; deliver() checks Paid with Billing before any follow-up is sent.
  const [row]=await this.invoiceRows(c,'WHERE i.id=$1',[invoiceId],'skip');
  if(!row)return;
  const status=mblStatus(row,row.payments);
  if(status!=='Paid'&&status!=='Invoice pending'&&!row.paused)return;
  const gone=await c.query(`UPDATE mbl_email_log SET status='discarded',discarded_at=$4,discarded_by=$2,error=$3 WHERE invoice_id=$1 AND kind='follow-up' AND status IN('queued','failed') RETURNING id`,[invoiceId,actor,`Not sent: the item is ${row.paused?'paused':status.toLowerCase()}.`,this.now()]);
  if(gone.rowCount)await this.log(c,invoiceId,actor,'Follow-up discarded',{reason:row.paused?'Paused':status});
 }

 // ---------- Emails ----------
 private async insertEmail(c:Db,e:{invoiceId:string|null;summaryId:string|null;kind:string;stage:number|null;key:string;subject:string;content:EmailContent;attachments:{type:string;id:string}[];settings:Settings;actor:string|null}){
  const rendered=renderMblEmail(e.content,brandOf(e.settings)),rcpt=mblRecipients(e.settings);
  const r=await c.query(`INSERT INTO mbl_email_log(id,invoice_id,summary_id,kind,stage,mode,dedupe_key,to_addresses,cc_addresses,subject,html,text_body,attachments,message_id,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) ON CONFLICT(dedupe_key) DO NOTHING RETURNING id`,
   [randomUUID(),e.invoiceId,e.summaryId,e.kind,e.stage,e.settings.delivery_mode,e.key,rcpt.to,rcpt.cc,e.subject,rendered.html,rendered.text,JSON.stringify(e.attachments),newMessageId(e.settings.sender_address),e.actor]);
  return r.rows[0]?.id as string|undefined;
 }
 async outbox(actor:string){
  await this.access(actor);
  const rows=(await this.pool.query(`SELECT e.id,e.invoice_id,e.summary_id,e.kind,e.stage,e.mode,e.status,e.subject,e.to_addresses,e.cc_addresses,e.error,e.attempts,e.created_at,e.sent_at,e.discarded_at,i.invoice_number,i.branch,su.display_name AS sent_by_name,du.display_name AS discarded_by_name
   FROM mbl_email_log e LEFT JOIN mbl_invoices i ON i.id=e.invoice_id LEFT JOIN users su ON su.id=e.sent_by LEFT JOIN users du ON du.id=e.discarded_by
   WHERE e.status IN('queued','sending','failed') OR e.created_at>now()-interval '60 days' ORDER BY (e.status IN('queued','sending','failed')) DESC,e.created_at DESC LIMIT 300`)).rows;
  const s=await this.settingsRow(this.pool);
  return {rows,mode:{send:s.send_mode,delivery:s.delivery_mode},passwordSet:!!s.smtp_password_sealed,inWindow:inFollowUpWindow(this.now())};
 }
 async preview(actor:string,id:string){
  await this.access(actor);
  const e=(await this.pool.query('SELECT html,subject,to_addresses,cc_addresses,attachments,mode,status FROM mbl_email_log WHERE id=$1',[id])).rows[0];
  if(!e)throw new HttpError(404,'Email not found.');
  const files=[];
  for(const a of e.attachments as {type:string;id:string}[]){
   files.push(a.type==='file'?(await this.pool.query('SELECT filename FROM mbl_invoice_files WHERE id=$1',[a.id])).rows[0]?.filename??'Missing file':`MBL weekly summary.pdf`);
  }
  return {subject:e.subject,to:e.to_addresses,cc:e.cc_addresses,mode:e.mode,status:e.status,attachments:files,html:withoutLogo(String(e.html))};
 }
 async discard(actor:string,id:string){
  await this.access(actor);
  return transaction(this.pool,async c=>{
   const r=(await c.query(`UPDATE mbl_email_log SET status='discarded',discarded_at=$3,discarded_by=$2 WHERE id=$1 AND status IN('queued','failed') RETURNING invoice_id,kind,stage`,[id,actor,this.now()])).rows[0];
   if(!r)throw new HttpError(409,'This email is no longer waiting in the Outbox.');
   if(r.invoice_id)await this.log(c,r.invoice_id,actor,`${r.kind==='follow-up'?'Follow-up '+r.stage:r.kind==='submission'?'Submission email':'Email'} discarded`);
   return {id};
  });
 }
 /** Manual Send from the Outbox (Review mode) or automatic sending (Auto mode). */
 async send(actor:string,id:string){await this.access(actor);return this.deliver(id,actor);}
 private async deliver(id:string,actor:string|null){
  const settings=await this.settingsRow(this.pool);
  const e=(await this.pool.query('SELECT * FROM mbl_email_log WHERE id=$1',[id])).rows[0];
  if(!e||!['queued','failed'].includes(e.status))throw new HttpError(409,'This email is no longer waiting in the Outbox.');
  if(e.mode!==settings.delivery_mode)throw new HttpError(409,'The delivery mode changed after this email was made. Refresh the Outbox.');
  if(e.kind==='follow-up'&&e.mode==='live'&&!inFollowUpWindow(this.now()))throw new HttpError(409,'Follow-ups go to MBL only Monday to Friday, 09:00 to 18:00 PKT. Send it then.');
  // Safety: Test mode never reaches an MBL address, whatever the Outbox row holds.
  const mbl=new Set([...settings.mbl_to,...settings.mbl_cc].map(a=>a.toLowerCase()));
  const rcpt=e.mode==='test'?mblRecipients(settings,'test'):{to:e.to_addresses as string[],cc:e.cc_addresses as string[]};
  if(e.mode==='test'&&[...rcpt.to,...rcpt.cc].some(a=>mbl.has(a.toLowerCase())))throw new HttpError(409,'Test mode cannot send to an MBL address.');
  if(!rcpt.to.length)throw new HttpError(409,e.mode==='test'?'Add our internal CC addresses in Settings first. In Test mode emails go only to them.':'Add the MBL To addresses in Settings first.');
  if(e.invoice_id&&['follow-up','submission'].includes(e.kind)){
   const [row]=await this.invoiceRows(this.pool,'WHERE i.id=$1',[e.invoice_id]);
   const status=mblStatus(row,row.payments);
   const reason=status==='Invoice pending'?'invoice pending':e.kind==='follow-up'&&status==='Paid'?'paid':e.kind==='follow-up'&&row.paused?'paused':null;
   if(reason){
    await this.pool.query(`UPDATE mbl_email_log SET status='discarded',discarded_at=$4,discarded_by=$2,error=$3 WHERE id=$1 AND status IN('queued','failed')`,[id,actor,`Not sent: the item is ${reason}.`,this.now()]);
    await this.log(this.pool,e.invoice_id,actor,'Email discarded',{reason});
    throw new HttpError(409,`This item is ${reason}, so the email was discarded instead of sent.`);
   }
  }
  const password=this.password(settings);
  const claimed=(await this.pool.query(`UPDATE mbl_email_log SET status='sending',sending_at=now(),attempts=attempts+1 WHERE id=$1 AND status IN('queued','failed') RETURNING id`,[id])).rowCount;
  if(!claimed)throw new HttpError(409,'This email is already being sent.');
  try{
   // One conversation per item for older per-item emails; one each for the daily and the weekly email.
   const thread=(e.invoice_id?(await this.pool.query(`SELECT message_id,subject FROM mbl_email_log WHERE invoice_id=$1 AND mode=$2 AND status IN('sent','test') AND id<>$3 ORDER BY sent_at`,[e.invoice_id,e.mode,id])):(await this.pool.query(`SELECT message_id,subject FROM mbl_email_log WHERE kind=$1 AND invoice_id IS NULL AND mode=$2 AND status IN('sent','test') AND id<>$3 ORDER BY sent_at`,[e.kind,e.mode,id]))).rows;
   const references=thread.map(t=>t.message_id),inReplyTo=references.at(-1)??null;
   const rootSubject=thread[0]?.subject?.replace(/^Re:\s*/i,'');
   const subject=rootSubject?`Re: ${rootSubject}`:e.subject;
   const attachments:MimeAttachment[]=[];
   for(const a of e.attachments as {type:string;id:string}[]){
    if(a.type==='file'){const f=(await this.pool.query('SELECT filename,media_type,content FROM mbl_invoice_files WHERE id=$1',[a.id])).rows[0];if(!f)throw new Error('An attachment is missing.');await withStoredContent(this.pool,'mbl_invoice_files',f,{id:a.id});attachments.push({filename:f.filename,contentType:f.media_type,content:f.content});}
    else{const s=(await this.pool.query('SELECT week_start::text AS week_start,week_end::text AS week_end,pdf FROM mbl_weekly_summaries WHERE id=$1',[a.id])).rows[0];if(!s)throw new Error('The summary PDF is missing.');await withStoredContent(this.pool,'mbl_weekly_summaries',s,{id:a.id,column:'pdf'});attachments.push({filename:`MBL weekly summary ${s.week_start} to ${s.week_end}.pdf`,contentType:'application/pdf',content:s.pdf});}
   }
   const mime=buildMime({fromName:settings.sender_name,fromAddress:settings.sender_address,to:rcpt.to,cc:rcpt.cc,subject,messageId:e.message_id,inReplyTo,references,text:e.text_body,html:withoutLogo(String(e.html)),attachments,date:this.now(),replyTo:settings.reply_to||null});
   await (this.options.transport??smtpTransport)({host:settings.smtp_host,port:settings.smtp_port,username:settings.sender_address,password},settings.sender_address,[...rcpt.to,...rcpt.cc],mime);
   await transaction(this.pool,async c=>{
    await c.query(`UPDATE mbl_email_log SET status=$2,sent_at=$9,sent_by=$3,error=NULL,subject=$4,in_reply_to=$5,reference_ids=$6,to_addresses=$7,cc_addresses=$8 WHERE id=$1`,[id,e.mode==='test'?'test':'sent',actor,subject,inReplyTo,references,rcpt.to,rcpt.cc,this.now()]);
    if(e.invoice_id)await this.log(c,e.invoice_id,actor,`${e.kind==='follow-up'?'Follow-up '+e.stage:'Submission email'} sent${e.mode==='test'?' (Test mode, internal only)':''}`,{automatic:!actor});
    for(const item of (await c.query('SELECT invoice_id FROM mbl_email_items WHERE email_id=$1',[id])).rows)await this.log(c,item.invoice_id,actor,`In the ${e.kind==='digest'?'daily submission':'weekly status'} email sent${e.mode==='test'?' (Test mode, internal only)':''}`,{automatic:!actor});
   });
   return {id,status:e.mode==='test'?'test':'sent'};
  }catch(error){
   const message=safeError(error);
   await this.pool.query(`UPDATE mbl_email_log SET status='failed',error=$2,next_attempt_at=now()+interval '15 minutes' WHERE id=$1`,[id,message]);
   if(e.invoice_id)await this.log(this.pool,e.invoice_id,actor,'Email failed',{error:message});
   throw new HttpError(502,`The email was not sent: ${message}`);
  }
 }
 private password(settings:Settings){
  if(!this.options.secretKey)throw new HttpError(409,'The server is not set up to store the mailbox password (MBL_EMAIL_SECRET_KEY is missing).');
  if(!settings.smtp_password_sealed)throw new HttpError(409,'Enter the mailbox app password in Settings first.');
  try{return unsealSecret(settings.smtp_password_sealed,this.options.secretKey);}
  catch{throw new HttpError(409,'The saved mailbox password cannot be read. Enter it again in Settings.');}
 }

 // ---------- Settings ----------
 async settings(actor:string){
  await this.access(actor);
  const s=(await this.pool.query('SELECT s.*,s.holidays::text[] AS holidays,u.display_name AS password_set_by_name FROM mbl_settings s LEFT JOIN users u ON u.id=s.password_set_by WHERE s.singleton')).rows[0];
  const {smtp_password_sealed,...rest}=s;
  return {...rest,passwordSet:!!smtp_password_sealed,secretKeyReady:!!this.options.secretKey,contactsReady:mblContactsReady(s)};
 }
 /** Saves settings. Starting Live emails to MBL asks first, listing what the first weekly status email will cover. */
 async saveSettings(actor:string,input:z.infer<typeof settingsSchema>){
  await this.access(actor);
  const billing=await this.billingSource(this.pool);
  return transaction(this.pool,async c=>{
   const before=await this.settingsRow(c,true);
   if(before.version!==input.version)throw new HttpError(409,'Someone else changed the settings. Refresh and try again.');
   const after={...before,mbl_to:input.mblTo,mbl_cc:input.mblCc,internal_cc:input.internalCc,delivery_mode:input.deliveryMode,weekly_enabled:input.weeklyEnabled,digest_enabled:input.digestEnabled,first_follow_up_days:input.firstFollowUpDays};
   const live=(x:Settings)=>x.delivery_mode==='live'&&(x.weekly_enabled||x.digest_enabled)&&mblContactsReady(x);
   if(!live(before)&&live(after)&&!input.acknowledgeQueue){
    return {saved:false,needsConfirmation:true,...await this.goLivePreview(c,after,billing)};
   }
   const senderChanged=before.sender_address.toLowerCase()!==input.senderAddress.toLowerCase();
   await c.query(`UPDATE mbl_settings SET mbl_to=$1,mbl_cc=$2,internal_cc=$3,signature=$4,first_follow_up_days=$5,follow_up_every_days=COALESCE($6,follow_up_every_days),follow_ups_enabled=COALESCE($7,follow_ups_enabled),weekly_enabled=$8,digest_enabled=$21,digest_time=$22,holidays=$23::date[],reply_to=$24,summary_weekday=$9,summary_time=$10,send_mode=$11,delivery_mode=$12,sender_name=$13,sender_address=$14,smtp_host=$15,smtp_port=$16,footer_address=$17,footer_uan=$18,
    smtp_password_sealed=CASE WHEN $19 THEN NULL ELSE smtp_password_sealed END,password_set_at=CASE WHEN $19 THEN NULL ELSE password_set_at END,password_set_by=CASE WHEN $19 THEN NULL ELSE password_set_by END,
    version=version+1,updated_at=now(),updated_by=$20 WHERE singleton`,
    [input.mblTo,input.mblCc,input.internalCc,input.signature,input.firstFollowUpDays,input.followUpEveryDays??null,input.followUpsEnabled??null,input.weeklyEnabled,input.summaryWeekday,input.summaryTime,input.sendMode,input.deliveryMode,input.senderName,input.senderAddress,input.smtpHost,input.smtpPort,input.footerAddress,input.footerUan,senderChanged,actor,input.digestEnabled,input.digestTime,[...new Set(input.holidays)].sort(),input.replyTo]);
   const changed=Object.entries({mblTo:[before.mbl_to,input.mblTo],mblCc:[before.mbl_cc,input.mblCc],internalCc:[before.internal_cc,input.internalCc],deliveryMode:[before.delivery_mode,input.deliveryMode],sendMode:[before.send_mode,input.sendMode],digestEnabled:[before.digest_enabled,input.digestEnabled],weeklyEnabled:[before.weekly_enabled,input.weeklyEnabled],replyTo:[before.reply_to,input.replyTo],senderAddress:[before.sender_address,input.senderAddress]}).filter(([,v])=>JSON.stringify(v[0])!==JSON.stringify(v[1])).map(([k])=>k);
   await this.log(c,null,actor,'Settings changed',{fields:changed,passwordCleared:senderChanged&&!!before.smtp_password_sealed});
   await this.readdressOutbox(c,actor,before.delivery_mode);
   return {saved:true,passwordCleared:senderChanged&&!!before.smtp_password_sealed};
  });
 }
 /** Unsent emails follow the current settings: new addresses, or a new mode (automatic ones are made again for it). */
 private async readdressOutbox(c:PoolClient,actor:string,previousMode:string){
  const s=await this.settingsRow(c),rcpt=mblRecipients(s);
  if(previousMode!==s.delivery_mode){
   await c.query(`UPDATE mbl_email_log SET status='discarded',discarded_at=$2,discarded_by=$1,error='Delivery mode changed; automatic emails are made again for the new mode.' WHERE kind IN('follow-up','weekly','digest') AND status IN('queued','failed')`,[actor,this.now()]);
   for(const e of (await c.query(`SELECT id,dedupe_key FROM mbl_email_log WHERE kind='submission' AND status IN('queued','failed')`)).rows){
    const key=e.dedupe_key.replace(/:(test|live)$/,':'+s.delivery_mode);
    const clash=(await c.query('SELECT 1 FROM mbl_email_log WHERE dedupe_key=$1',[key])).rowCount;
    if(clash)await c.query(`UPDATE mbl_email_log SET status='discarded',discarded_at=$3,discarded_by=$2,error='Delivery mode changed.' WHERE id=$1`,[e.id,actor,this.now()]);
    else await c.query('UPDATE mbl_email_log SET mode=$2,dedupe_key=$3 WHERE id=$1',[e.id,s.delivery_mode,key]);
   }
  }
  await c.query(`UPDATE mbl_email_log SET to_addresses=$1,cc_addresses=$2 WHERE kind<>'test' AND status IN('queued','failed') AND mode=$3`,[rcpt.to,rcpt.cc,s.delivery_mode]);
 }
 /** What the first Live emails will cover: unpaid items in the weekly status email, and items waiting for the daily email. */
 private async goLivePreview(c:Db,s:Settings,billing:BillingRead='read'){
  const today=pktDate(this.now());
  const items=(await this.invoiceRows(c,'WHERE i.submitted_on IS NOT NULL AND NOT i.invoice_pending',[],billing)).filter(i=>i.stamped&&mblStatus(i,i.payments)!=='Paid');
  const overdue=items.map(i=>({id:i.id,invoiceNumber:i.invoice_number,branch:i.branch,submittedOn:i.submitted_on,daysWithMbl:daysWithMbl(i,i.payments,today),attached:!i.paused&&today>=addDays(i.submitted_on,s.first_follow_up_days)}));
  const waiting=(await this.dailyItems(c,s)).length;
  return {overdue,waiting};
 }
 async setPassword(actor:string,input:z.infer<typeof passwordSchema>){
  await this.access(actor);
  if(!this.options.secretKey)throw new HttpError(409,'The server is not set up to store the mailbox password (MBL_EMAIL_SECRET_KEY is missing).');
  const sealed=sealSecret(input.password.replace(/\s+/g,''),this.options.secretKey);
  await transaction(this.pool,async c=>{
   await c.query('UPDATE mbl_settings SET smtp_password_sealed=$1,password_set_at=now(),password_set_by=$2,version=version+1,updated_at=now(),updated_by=$2 WHERE singleton',[sealed,actor]);
   await this.log(c,null,actor,'Mailbox password saved');
  });
  return {passwordSet:true};
 }
 async clearPassword(actor:string){
  await this.access(actor);
  await transaction(this.pool,async c=>{
   await c.query('UPDATE mbl_settings SET smtp_password_sealed=NULL,password_set_at=NULL,password_set_by=NULL,version=version+1,updated_at=now(),updated_by=$1 WHERE singleton',[actor]);
   await this.log(c,null,actor,'Mailbox password removed');
  });
  return {passwordSet:false};
 }
 async sendTest(actor:string,input:z.infer<typeof testEmailSchema>){
  await this.access(actor);
  const s=await this.settingsRow(this.pool),password=this.password(s);
  if([...s.mbl_to,...s.mbl_cc].some(a=>a.toLowerCase()===input.to.toLowerCase()))throw new HttpError(400,'Send the test email to one of our own mailboxes, not to MBL.');
  const content=renderMblEmail(testEmail(s.sender_address),brandOf(s)),id=randomUUID(),messageId=newMessageId(s.sender_address);
  await this.pool.query(`INSERT INTO mbl_email_log(id,kind,mode,dedupe_key,to_addresses,subject,html,text_body,status,message_id,created_by,sending_at,attempts) VALUES($1,'test','test',$2,$3,$4,$5,$6,'sending',$7,$8,now(),1)`,[id,'test:'+id,[input.to],'Test email from MBL invoice tracking',content.html,content.text,messageId,actor]);
  try{
   const mime=buildMime({fromName:s.sender_name,fromAddress:s.sender_address,to:[input.to],cc:[],replyTo:s.reply_to||null,subject:'Test email from MBL invoice tracking',messageId,text:content.text,html:content.html,attachments:[],date:this.now()});
   await (this.options.transport??smtpTransport)({host:s.smtp_host,port:s.smtp_port,username:s.sender_address,password},s.sender_address,[input.to],mime);
   await this.pool.query(`UPDATE mbl_email_log SET status='test',sent_at=now(),sent_by=$2 WHERE id=$1`,[id,actor]);
   return {sent:true};
  }catch(error){
   const message=safeError(error);
   await this.pool.query(`UPDATE mbl_email_log SET status='failed',error=$2,attempts=$3 WHERE id=$1`,[id,message,MAX_AUTO_ATTEMPTS]);
   throw new HttpError(502,`The test email was not sent: ${message}`);
  }
 }

 // ---------- Weekly summaries ----------
 private async weeklyData(c:Db,weekStart:string,weekEnd:string,billing:BillingRead='read'){
  const items=await this.invoiceRows(c,'',[],billing);
  // A summary with missing payments is worse than a late one: the sweep tries again at its next run.
  if(items.some(i=>i.billing.state==='unavailable'))throw new HttpError(503,'Accounts → Billing could not be read, so the summary was not made. Try again.');
  return weeklySummary(items as WeeklyInvoice[],weekStart,weekEnd);
 }
 private async makeSummary(c:Db,weekStart:string,weekEnd:string,automatic:boolean,actor:string|null,billing:BillingRead='read'){
  const data=await this.weeklyData(c,weekStart,weekEnd,billing);
  const pdf=weeklySummaryPdf(data,this.now());
  const totals={submittedCount:data.submitted.count,submittedTotal:data.submitted.total,submittedTbc:data.submitted.tbc,paymentsCount:data.payments.count,receivedTotal:data.payments.total,pendingCount:data.pending.count,pendingTotal:data.pending.total,pendingTbc:data.pending.tbc,over30:data.pending.over30};
  const id=randomUUID();
  // An automatic summary for this week already exists: stop before the PDF is sent to R2.
  if(automatic&&(await c.query('SELECT 1 FROM mbl_weekly_summaries WHERE automatic AND week_end=$1',[weekEnd])).rowCount)return null;
  const stored=await storeUpload('mbl_weekly_summaries','pdf',id,pdf,{media:'application/pdf'});
  const r=await c.query(`INSERT INTO mbl_weekly_summaries(id,week_start,week_end,automatic,totals,pdf,created_by) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING id`,[id,weekStart,weekEnd,automatic,JSON.stringify(totals),stored.content,actor]);
  if(r.rowCount)await stored.record(c);
  return r.rowCount?{id,data}:null;
 }
 async summaries(actor:string){
  await this.access(actor);
  const rows=(await this.pool.query(`SELECT w.id,w.week_start::text AS week_start,w.week_end::text AS week_end,w.automatic,w.totals,w.created_at,COALESCE(octet_length(w.pdf),(SELECT c.size FROM document_object_copies c WHERE c.source_table='mbl_weekly_summaries' AND c.source_column='pdf' AND c.source_id=w.id::text))::int AS size,u.display_name AS created_by_name,
   (SELECT json_build_object('id',e.id,'status',e.status,'mode',e.mode) FROM mbl_email_log e WHERE e.summary_id=w.id ORDER BY e.created_at DESC LIMIT 1) AS email
   FROM mbl_weekly_summaries w LEFT JOIN users u ON u.id=w.created_by ORDER BY w.week_end DESC,w.created_at DESC`)).rows;
  const s=await this.settingsRow(this.pool);
  return {rows,schedule:{weekday:s.summary_weekday,time:s.summary_time,emailEnabled:s.weekly_enabled,contactsReady:mblContactsReady(s)}};
 }
 /** "Make it now": the 7 days ending today (PKT). Kept alongside the automatic ones. */
 async makeNow(actor:string){
  await this.access(actor);
  const end=pktDate(this.now()),start=addDays(end,-6);
  const billing=await this.billingSource(this.pool);
  return transaction(this.pool,async c=>{const made=await this.makeSummary(c,start,end,false,actor,billing);await this.log(c,null,actor,'Weekly summary made',{weekStart:start,weekEnd:end});return {id:made!.id};});
 }
 async summaryPdf(actor:string,id:string){
  await this.access(actor);
  const s=(await this.pool.query('SELECT week_start::text AS week_start,week_end::text AS week_end,pdf FROM mbl_weekly_summaries WHERE id=$1',[id])).rows[0];
  if(!s)throw new HttpError(404,'Summary not found.');
  await withStoredContent(this.pool,'mbl_weekly_summaries',s,{id,column:'pdf'});
  return s as {week_start:string;week_end:string;pdf:Buffer};
 }
 async queueSummaryEmail(actor:string,id:string){
  await this.access(actor);
  const billing=await this.billingSource(this.pool);
  return transaction(this.pool,async c=>{
   const s=await this.settingsRow(c);
   if(!mblContactsReady(s))throw new HttpError(409,s.delivery_mode==='live'?'Add the MBL To addresses in Settings first.':'Add our internal CC addresses in Settings first.');
   const w=(await c.query('SELECT id,automatic,week_start::text AS week_start,week_end::text AS week_end FROM mbl_weekly_summaries WHERE id=$1',[id])).rows[0];
   if(!w)throw new HttpError(404,'Summary not found.');
   // An automatic summary has one email per week and mode, whether queued by the schedule or by hand.
   const queued=await this.queueWeekly(c,w,s,actor,`weekly:${w.automatic?w.week_end:w.id}:${s.delivery_mode}`,billing);
   if(!queued)throw new HttpError(409,'This summary is already in the Outbox or sent.');
   return {queued};
  });
 }
 private async queueWeekly(c:Db,w:{id:string;week_start:string;week_end:string},s:Settings,actor:string|null,key:string,billing:BillingRead='read'){
  const data=await this.weeklyData(c,w.week_start,w.week_end,billing),today=pktDate(this.now());
  // Stamped copies only for raised, unpaused items with MBL for the configured number of days, oldest first.
  const chased=data.pending.rows.filter(r=>!r.invoice.invoice_pending&&!r.invoice.paused&&today>=addDays(r.invoice.submitted_on!,s.first_follow_up_days)).map(r=>r.invoice.id);
  const files=await this.stampedCopies(c,chased);
  const pdf=`MBL weekly summary ${w.week_start} to ${w.week_end}.pdf`;
  const note=`Attached: the weekly summary (${pdf})${files.attached.length?` and our MBL-stamped copies of the ${files.attached.length} ${files.attached.length===1?'invoice':'invoices'} with MBL for ${s.first_follow_up_days} days or more`:''}.${files.left?` ${files.left} more stamped ${files.left===1?'copy is':'copies are'} available on request.`:''}`;
  const id=await this.insertEmail(c,{invoiceId:null,summaryId:w.id,kind:'weekly',stage:null,key,subject:'Power Zone invoices with MBL | Weekly status',content:weeklyEmail(data,note),attachments:[{type:'summary',id:w.id},...files.attached.map(f=>({type:'file',id:f.id}))],settings:s,actor});
  if(id)for(const f of files.attached)await c.query('INSERT INTO mbl_email_items(email_id,invoice_id,submitted_on) SELECT $1,id,submitted_on FROM mbl_invoices WHERE id=$2',[id,f.invoice_id]);
  return id;
 }
 /** The newest stamped scan of each item, in the given order, within a size that every mailbox accepts. */
 private async stampedCopies(c:Db,invoiceIds:string[]){
  if(!invoiceIds.length)return {attached:[] as {id:string;invoice_id:string}[],left:0};
  const files=(await c.query(`SELECT DISTINCT ON(invoice_id) id,invoice_id,COALESCE(octet_length(content),(SELECT c.size FROM document_object_copies c WHERE c.source_table='mbl_invoice_files' AND c.source_column='content' AND c.source_id=mbl_invoice_files.id::text))::int AS size FROM mbl_invoice_files WHERE kind='stamped' AND invoice_id=ANY($1::uuid[]) ORDER BY invoice_id,uploaded_at DESC`,[invoiceIds])).rows;
  const ordered=invoiceIds.map(id=>files.find(f=>f.invoice_id===id)).filter(Boolean) as {id:string;invoice_id:string;size:number}[];
  const attached:{id:string;invoice_id:string}[]=[];let total=0;
  for(const f of ordered){if(total+Number(f.size)>MAX_ATTACHMENT_BYTES)break;total+=Number(f.size);attached.push({id:f.id,invoice_id:f.invoice_id});}
  return {attached,left:ordered.length-attached.length};
 }
 /** Items for the daily email: submission recorded in the window (by default the last 7 days) with its stamped scan, not yet in a daily email of this mode. */
 private async dailyItems(c:Db,s:Settings,window:{from:Date;until:Date|null}={from:new Date(this.now().getTime()-7*86400000),until:null}){
  return (await c.query(`SELECT i.id,i.invoice_number,i.po_reference,i.branch,i.description,i.amount::text AS amount,i.submitted_on::text AS submitted_on FROM mbl_invoices i
   WHERE NOT i.invoice_pending AND i.submitted_on IS NOT NULL AND i.submission_recorded_at>=$2::timestamptz AND ($3::timestamptz IS NULL OR i.submission_recorded_at<$3::timestamptz)
    AND EXISTS(SELECT 1 FROM mbl_invoice_files f WHERE f.invoice_id=i.id AND f.kind='stamped')
    AND NOT EXISTS(SELECT 1 FROM mbl_email_items x JOIN mbl_email_log e ON e.id=x.email_id WHERE x.invoice_id=i.id AND x.submitted_on=i.submitted_on AND e.kind='digest' AND e.mode=$1 AND NOT(e.status='discarded' AND e.error IS NOT NULL))
   ORDER BY i.submitted_on,i.invoice_number`,[s.delivery_mode,window.from,window.until])).rows;
 }
 private async queueDaily(c:Db,s:Settings,date:string){
  const rows=await this.dailyItems(c,s,dailyEmailWindow(date,s.digest_time,s.holidays??[]));
  if(!rows.length)return undefined;
  const files=await this.stampedCopies(c,rows.map(r=>r.id));
  const note=`Attached: our MBL-stamped ${files.attached.length===1?'copy':'copies'} of ${files.attached.length===rows.length?'these invoices':`${files.attached.length} of these invoices; the rest are available on request`}.`;
  const id=await this.insertEmail(c,{invoiceId:null,summaryId:null,kind:'digest',stage:null,key:`digest:${date}:${s.delivery_mode}`,subject:'Power Zone invoices submitted to MBL',content:digestEmail(rows,date,note),attachments:files.attached.map(f=>({type:'file',id:f.id})),settings:s,actor:null});
  if(id)for(const r of rows){await c.query('INSERT INTO mbl_email_items(email_id,invoice_id,submitted_on) VALUES($1,$2,$3)',[id,r.id,r.submitted_on]);await this.log(c,r.id,null,'In the daily submission email (Outbox)',{date,mode:s.delivery_mode});}
  return id;
 }

 // ---------- Background sweep ----------
 /** One sweep, serialised across app instances: interrupted sends, the weekly status email (with catch-up),
  * the daily submission email, then — only in Auto mode — sending. In Review mode nothing is sent here. */
 async sweep(){
  const c=await this.pool.connect();let locked=false;
  try{
   locked=(await c.query("SELECT pg_try_advisory_lock(hashtext('mbl-invoice-email-worker')) AS locked")).rows[0].locked;
   if(!locked)return {skipped:true};
   const now=this.now();
   await c.query(`UPDATE mbl_email_log SET status='failed',error=$1,attempts=GREATEST(attempts,$2) WHERE status='sending' AND sending_at<now()-interval '10 minutes'`,[interrupted,MAX_AUTO_ATTEMPTS]);
   const s=await this.settingsRow(c);
   // Weekly status: the summary PDF is made every week and kept; the email when switched on and someone safe can receive it.
   const holidays=s.holidays??[];
   const automatic=new Set<string>((await c.query(`SELECT week_end::text AS week_end FROM mbl_weekly_summaries WHERE automatic AND week_end>=$1::date-14`,[pktDate(now)])).rows.map(r=>r.week_end));
   const due=weeklyStatusDue(now,s.summary_weekday,s.summary_time,holidays,automatic);
   let summaryError=false;
   if(due)await this.makeSummary(c,due.weekStart,due.weekEnd,true,null).catch(e=>{summaryError=true;console.error(JSON.stringify({event:'mbl_invoices.weekly_summary_waiting',error:safeError(e)}));});
   const current=weeklyStatusDue(now,s.summary_weekday,s.summary_time,holidays,new Set());
   if(current&&s.weekly_enabled&&mblContactsReady(s)){
    const w=(await c.query(`SELECT id,week_start::text AS week_start,week_end::text AS week_end FROM mbl_weekly_summaries WHERE automatic AND week_end=$1`,[current.weekEnd])).rows[0];
    if(w&&!summaryError)await this.queueWeekly(c,w,s,null,`weekly:${w.week_end}:${s.delivery_mode}`).catch(e=>console.error(JSON.stringify({event:'mbl_invoices.weekly_email_waiting',error:safeError(e)})));
   }
   // Daily email: once a working day from its time, only for submissions recorded before that time.
   const day=dailyEmailDue(now,s.digest_time,holidays);
   let daily=false;
   if(day&&s.digest_enabled&&mblContactsReady(s))daily=!!await this.queueDaily(c,s,day);
   let sent=0,failed=0;
   if(s.send_mode==='auto'&&s.smtp_password_sealed&&this.options.secretKey){
    const ready=(await c.query(`SELECT id,kind FROM mbl_email_log WHERE mode=$1 AND kind<>'test' AND (status='queued' OR (status='failed' AND attempts<$2)) AND next_attempt_at<=now() ORDER BY created_at LIMIT 10`,[s.delivery_mode,MAX_AUTO_ATTEMPTS])).rows;
    for(const e of ready){
     if(e.kind==='follow-up'&&!inFollowUpWindow(now))continue;
     try{await this.deliver(e.id,null);sent++;}catch{failed++;}
    }
   }
   return {summary:due?.weekEnd??null,daily,sent,failed};
  }finally{
   if(locked)await c.query("SELECT pg_advisory_unlock(hashtext('mbl-invoice-email-worker'))").catch(()=>{});
   c.release();
  }
 }

 // ---------- Import ----------
 /** CSV import of existing items (Muaz's export). Dry run first: shows what would be created, skipped or linked to Billing. */
 async importCsv(actor:string,input:z.infer<typeof importSchema>){
  await this.access(actor);
  const existing=(await this.pool.query('SELECT invoice_number,po_reference,branch,description,invoice_pending FROM mbl_invoices')).rows;
  let billing:Record<string,any>[]=[],billingNote:string|null=null;
  try{billing=this.options.billing?(await this.options.billing(actor)).rows.filter(r=>r.customer==='Meezan Bank Limited'):[];}catch{billingNote='Accounts → Billing could not be read, so no rows were linked. Link them on each item later.';}
  const linked=new Set((await this.pool.query('SELECT billing_row_id FROM mbl_invoices WHERE billing_row_id IS NOT NULL')).rows.map(r=>r.billing_row_id));
  const plan=planImport(input.csv,existing,billing.filter(r=>!linked.has(r.id)),pktDate(this.now()));
  if(input.dryRun||plan.errors.length)return {...plan,billingNote,applied:false};
  const created:(ImportPlanRow&{id:string})[]=[];
  await transaction(this.pool,async c=>{
   for(const row of plan.rows.filter(r=>r.action==='create')){
    const id=randomUUID(),v=row.values;
    await c.query(`INSERT INTO mbl_invoices(id,invoice_number,po_reference,branch,description,amount,issue_date,invoice_pending,submitted_on,submitted_by,submission_method,paused,billing_row_id,created_by,updated_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$14)`,
     [id,v.invoiceNumber,v.poReference,v.branch,v.description,v.amount,v.issueDate,v.invoicePending,v.submittedOn,v.submittedBy,v.method,v.paused,row.billingRowId,actor]);
    await this.log(c,id,actor,'Imported from CSV',{line:row.line,billingRowId:row.billingRowId});
    created.push({...row,id});
   }
  });
  return {...plan,billingNote,applied:true,created:created.map(r=>({id:r.id,line:r.line,invoiceNumber:r.values.invoiceNumber,stampedFile:r.values.stampedFile,invoiceFile:r.values.invoiceFile}))};
 }
}
