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

/** Payments are no longer copied from Billing at the moment they are recorded: the tracker reads Billing's
 * payment records each time (user request, 18 December 2026; see server/accounts/billing-payments.ts). Copies made between
 * 1 and 18 December 2026 stay in mbl_invoice_payments as history and are not counted twice. */
