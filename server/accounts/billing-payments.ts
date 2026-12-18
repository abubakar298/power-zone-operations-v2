import {Decimal} from 'decimal.js';

/** Payments received come straight from Accounts → Billing (user request, 18 December 2026: "all payments
 * received, not just MBL"): Accounts records a payment once, in Billing, and every other view reads it here —
 * MBL invoice tracking and the Management UPS register. Nothing is copied: Billing is read each time.
 *
 * Kept general for more banks later (user, 18 December 2026: "for now it's just MBL"): every function takes
 * the Billing customer name, so another bank's tracker only passes its own. */
export type BillingRow=Record<string,any>;
export interface BillingReceipt {id:string;amount:string;payment_date:string;transaction_id:string;ledger_key?:string;submission_id?:string|null;invoice_reference?:string}
export interface BillingPaymentRecord {id:string;source_row_id:string;payment_date:string;transaction_id:string}
export type BillingLinkState='linked'|'matched'|'ambiguous'|'not-found'|'missing'|'no-number'|'unavailable';
export interface BillingLink {state:BillingLinkState;row:BillingRow|null;note:string}
export interface BillingEntry {id:string;received_on:string|null;amount:string;tax_withheld:string;reference:string;note:string;source:'billing'}

/** Invoice numbers compared the same way everywhere: "27-20145", " 27 - 20145 ", "Inv 27-20145 (rev)" and
 * "27-20145/A" all give 27-20145; anything without that pattern is compared as upper-case letters and digits. */
export function invoiceKey(value:unknown){
 const s=String(value??'').toUpperCase().replace(/\s*-\s*/g,'-').trim();
 const m=s.match(/(?<!\d)(\d{2}-\d{4,})(?!\d)/);
 if(m)return m[1];
 const plain=s.replace(/[^A-Z0-9]/g,'');
 return plain||null;
}
/** Every invoice number a Billing row stands for ("27-1 / 27-2" stands for two). */
export function billingReferences(row:BillingRow){
 const raw=[...String(row.invoice??'').split('/'),...(row.invoiceReferenceAliases??[]),row.originalInvoice];
 return [...new Set(raw.map(invoiceKey).filter((k):k is string=>!!k))];
}

interface ItemLike {id:string;invoice_number:string|null;billing_row_id:string|null}
/** Finds each item's Billing row: the linked row, else the one row of this customer with the same invoice
 * number that no other item is linked to. Nothing is guessed when two rows share the number. */
export function matchBilling(items:ItemLike[],rows:BillingRow[]|null,customer:string,linkedIds:Iterable<string>=[]):Map<string,BillingLink>{
 const result=new Map<string,BillingLink>();
 if(!rows){for(const i of items)result.set(i.id,{state:'unavailable',row:null,note:'Accounts → Billing could not be read just now.'});return result;}
 const own=rows.filter(r=>r.customer===customer),byId=new Map(own.map(r=>[r.id,r]));
 const linkedElsewhere=new Set([...linkedIds,...items.map(i=>i.billing_row_id).filter((v):v is string=>!!v)]);
 for(const item of items){
  if(item.billing_row_id){
   const row=byId.get(item.billing_row_id);
   result.set(item.id,row?{state:'linked',row,note:'Linked to Accounts → Billing.'}:{state:'missing',row:null,note:'The linked Accounts → Billing row is no longer there. Link the item again.'});
   continue;
  }
  const key=invoiceKey(item.invoice_number);
  if(!key){result.set(item.id,{state:'no-number',row:null,note:'Not linked to Billing: no invoice number yet.'});continue;}
  const hits=own.filter(r=>!linkedElsewhere.has(r.id)&&billingReferences(r).includes(key));
  if(hits.length===1)result.set(item.id,{state:'matched',row:hits[0],note:'Matched to Accounts → Billing by invoice number.'});
  else if(hits.length>1)result.set(item.id,{state:'ambiguous',row:null,note:`Not linked to Billing: ${hits.length} Billing rows have this invoice number. Link the right one on the item.`});
  else result.set(item.id,{state:'not-found',row:null,note:'Not linked to Billing: this invoice number is not in Accounts → Billing.'});
 }
 return result;
}

/** The Billing records of one row: part payments (receipts) and the transaction details of a full payment. */
export function rowRecords(row:BillingRow,receipts:BillingReceipt[],records:BillingPaymentRecord[],ledgerKey:string){
 return {
  receipts:receipts.filter(e=>e.ledger_key===ledgerKey||(!!e.submission_id&&e.submission_id===row.submissionId&&e.invoice_reference===row.invoice)).sort((a,b)=>a.payment_date.localeCompare(b.payment_date)||a.id.localeCompare(b.id)),
  records:records.filter(r=>r.source_row_id===row.id||(!!row.legacyStageId&&r.source_row_id===row.legacyStageId)).sort((a,b)=>a.payment_date.localeCompare(b.payment_date)||a.id.localeCompare(b.id)),
 };
}

const zero=new Decimal(0);
/** Billing shows nothing outstanding on this row (and no receipt hold). */
export function billingPaidInFull(row:BillingRow){
 const pending=row.pending==null||row.pending===''?null:new Decimal(row.pending);
 return !row.receiptHold&&((pending!=null&&pending.lte(0))||(pending==null&&row.receiptConfirmed===true));
}
/** The payments Billing shows for one item.
 * - Billing shows nothing outstanding: the item is paid in full (its amount less any tax withheld entered here).
 * - Otherwise what Billing has received: its invoice amount less its outstanding balance, at least its receipts.
 * Dated receipts come first, then the full-payment transaction details; money Billing shows as received
 * without a dated record is one line "per Billing balance" with no date (it counts for the balance and status,
 * not for "payments received this week").
 * A row that stands for several invoices is used only once it is fully paid: part payments cannot be split. */
export function billingEntries(item:{amount:string|null;invoice_pending:boolean},row:BillingRow,found:{receipts:BillingReceipt[];records:BillingPaymentRecord[]},taxWithheld:Decimal|string='0'):{entries:BillingEntry[];note:string|null}{
 if(item.invoice_pending||item.amount==null)return {entries:[],note:null};
 const limit=Decimal.max(0,new Decimal(item.amount).minus(taxWithheld));
 const receiptTotal=found.receipts.reduce((n,r)=>n.plus(r.amount),zero);
 const pending=row.pending==null||row.pending===''?null:new Decimal(row.pending);
 const paidInFull=billingPaidInFull(row);
 const several=billingReferences(row).length>1;
 let target:Decimal;
 if(paidInFull)target=limit;
 else if(several)return {entries:[],note:'This Billing row covers several invoices; its part payments are not split between them. The item shows Paid once Billing shows the row paid.'};
 else if(row.receiptHold)target=receiptTotal;
 else if(pending!=null&&row.amount!=null)target=Decimal.max(receiptTotal,new Decimal(row.amount).minus(pending));
 else target=receiptTotal;
 target=Decimal.min(target,limit);
 const entries:BillingEntry[]=[];let left=target;
 const add=(id:string,date:string|null,amount:Decimal,reference:string,note:string)=>{
  const take=Decimal.min(left,amount);if(take.lte(0))return;
  entries.push({id,received_on:date,amount:take.toFixed(2),tax_withheld:'0.00',reference:reference.slice(0,120),note,source:'billing'});left=left.minus(take);
 };
 if(!several||!paidInFull)for(const r of found.receipts)add('billing-receipt:'+r.id,r.payment_date,new Decimal(r.amount),r.transaction_id,'Accounts → Billing');
 const record=found.records[0];
 if(record)add('billing-record:'+record.id,record.payment_date,left,record.transaction_id,'Accounts → Billing (paid in full)');
 add('billing-balance:'+row.id,null,left,'','Accounts → Billing balance (no payment date recorded)');
 return {entries,note:row.receiptHold?`Accounts → Billing: ${row.receiptHold}`:null};
}
