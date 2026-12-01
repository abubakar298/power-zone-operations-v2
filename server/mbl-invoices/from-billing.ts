import {randomUUID} from 'node:crypto';
import type {PoolClient} from 'pg';
import {Decimal} from 'decimal.js';

/** When Accounts marks a Meezan invoice submitted in Accounts → Billing, the same invoice appears in
 * MBL invoices without typing it again (user request, 1 December 2026). Only new submissions are copied,
 * never the existing Billing history. The item still needs its stamped scan: no email is made until
 * someone records the submission with the scan, and follow-ups wait for it.
 * Runs inside the Billing transaction behind a savepoint, so it can never block a Billing submission. */
export interface BillingSubmission {
 customer:string;
 references:string[];
 submittedOn:string;
 po:string|null|undefined;
 site:string|null|undefined;
 invoiceDate:string|null|undefined;
 label:string|null|undefined;
 billingIds:string[];
 /** Amount of this invoice when known: the saved invoice record, else the Billing row. */
 amount:string|null|undefined;
}
export async function trackMeezanSubmission(c:PoolClient,actor:string,s:BillingSubmission){
 if(s.customer!=='Meezan Bank Limited')return {created:0};
 await c.query('SAVEPOINT mbl_from_billing');
 try{
  let created=0;
  const references=[...new Set(s.references.map(r=>r.trim()).filter(Boolean))];
  for(const reference of references){
   // One Billing row for one invoice is linked; with several invoices on one row the link is left to Accounts.
   const billingRowId=references.length===1&&s.billingIds.length===1?s.billingIds[0]:null;
   const amount=references.length===1&&s.amount&&new Decimal(s.amount).gt(0)?new Decimal(s.amount).toFixed(2):null;
   const id=randomUUID();
   // Without a known amount the item waits as "invoice pending" (no emails) until Accounts enters it.
   const r=await c.query(`INSERT INTO mbl_invoices(id,invoice_number,po_reference,branch,description,amount,issue_date,invoice_pending,submitted_on,submitted_by,submission_method,billing_row_id,created_by,updated_by)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,(SELECT display_name FROM users WHERE id=$10),'By hand',$11,$10,$10) ON CONFLICT DO NOTHING RETURNING id`,
    [id,reference,(s.po??'').slice(0,120),(s.site??'').slice(0,200),(s.label??'').slice(0,1000),amount,s.invoiceDate||null,amount==null,s.submittedOn,actor,billingRowId]);
   if(!r.rowCount)continue;
   created++;
   await c.query('INSERT INTO mbl_invoice_activity(invoice_id,action,detail,actor) VALUES($1,$2,$3,$4)',[id,'Created from Accounts → Billing submission',JSON.stringify({submittedOn:s.submittedOn,billingRowId,amountFound:amount!=null}),actor]);
  }
  await c.query('RELEASE SAVEPOINT mbl_from_billing');
  return {created};
 }catch{
  await c.query('ROLLBACK TO SAVEPOINT mbl_from_billing');
  console.error(JSON.stringify({event:'mbl_invoices.from_billing.skipped'}));
  return {created:0};
 }
}

/** A payment recorded in Accounts → Billing for a Meezan invoice is added to the matching MBL item, so its
 * balance and follow-ups follow Billing (user request, 1 December 2026). The item is the one linked to the
 * Billing row, else the one with the same invoice number. `amount` null means "paid in full" (Billing's
 * transaction details for an invoice already known to be paid): the item's remaining balance is used.
 * A payment already entered by hand with the same date, amount and reference is not added again. */
export interface BillingPayment {
 billingRecordId:string;
 billingRowId:string;
 customer:string;
 invoice:string|null|undefined;
 amount:string|null;
 paidOn:string;
 reference:string;
}
export async function copyMeezanPayment(c:PoolClient,actor:string,p:BillingPayment){
 if(p.customer!=='Meezan Bank Limited')return {copied:false};
 await c.query('SAVEPOINT mbl_payment_from_billing');
 try{
  const numbers=String(p.invoice??'').split(/\s*\/\s*/).map(n=>n.trim().toLowerCase()).filter(Boolean);
  const items=(await c.query(`SELECT id,amount::text AS amount,invoice_pending FROM mbl_invoices WHERE billing_row_id=$1
   UNION SELECT id,amount::text,invoice_pending FROM mbl_invoices WHERE billing_row_id IS NULL AND lower(btrim(invoice_number))=ANY($2::text[])`,[p.billingRowId,numbers])).rows;
  if(items.length!==1||items[0].invoice_pending||items[0].amount==null){await c.query('RELEASE SAVEPOINT mbl_payment_from_billing');return {copied:false};}
  const item=items[0];
  await c.query('SELECT id FROM mbl_invoices WHERE id=$1 FOR UPDATE',[item.id]);
  const settled=new Decimal((await c.query(`SELECT COALESCE(sum(p.amount+p.tax_withheld),0)::text AS s FROM mbl_invoice_payments p LEFT JOIN mbl_invoice_payment_removals r ON r.payment_id=p.id WHERE p.invoice_id=$1 AND r.payment_id IS NULL`,[item.id])).rows[0].s);
  const amount=p.amount==null?Decimal.max(0,new Decimal(item.amount).minus(settled)):new Decimal(p.amount);
  const reference=p.reference.trim().slice(0,120);
  const same=(await c.query(`SELECT 1 FROM mbl_invoice_payments p LEFT JOIN mbl_invoice_payment_removals r ON r.payment_id=p.id WHERE p.invoice_id=$1 AND r.payment_id IS NULL AND p.received_on=$2 AND p.amount=$3 AND lower(btrim(p.reference))=lower($4)`,[item.id,p.paidOn,amount.toFixed(2),reference])).rowCount;
  if(amount.lte(0)||same){await c.query('RELEASE SAVEPOINT mbl_payment_from_billing');return {copied:false};}
  // The Billing record's own id is the request key: one Billing payment is copied once.
  const done=await c.query(`INSERT INTO mbl_invoice_payments(id,invoice_id,received_on,amount,tax_withheld,reference,note,request_key,entered_by) VALUES($1,$2,$3,$4,0,$5,'Recorded in Accounts → Billing',$6,$7) ON CONFLICT(request_key) DO NOTHING`,
   [randomUUID(),item.id,p.paidOn,amount.toFixed(2),reference,p.billingRecordId,actor]);
  if(done.rowCount){
   await c.query('INSERT INTO mbl_invoice_activity(invoice_id,action,detail,actor) VALUES($1,$2,$3,$4)',[item.id,'Payment added from Accounts → Billing',JSON.stringify({receivedOn:p.paidOn,amount:amount.toFixed(2),reference}),actor]);
   if(settled.plus(amount).gte(item.amount)){
    const gone=await c.query(`UPDATE mbl_email_log SET status='discarded',discarded_at=now(),discarded_by=$2,error='Not sent: the item is paid.' WHERE invoice_id=$1 AND kind='follow-up' AND status IN('queued','failed')`,[item.id,actor]);
    if(gone.rowCount)await c.query('INSERT INTO mbl_invoice_activity(invoice_id,action,detail,actor) VALUES($1,$2,$3,$4)',[item.id,'Follow-up discarded',JSON.stringify({reason:'Paid'}),actor]);
   }
  }
  await c.query('RELEASE SAVEPOINT mbl_payment_from_billing');
  return {copied:!!done.rowCount};
 }catch{
  await c.query('ROLLBACK TO SAVEPOINT mbl_payment_from_billing');
  console.error(JSON.stringify({event:'mbl_invoices.payment_from_billing.skipped'}));
  return {copied:false};
 }
}
