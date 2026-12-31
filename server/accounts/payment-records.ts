import {withAccountsIpo} from '../../shared/accounts-site-reference.js';
import {applySeparatedInvoiceEvents} from './invoice-components.js';
import{invoiceCorrections,applyInvoiceCorrections}from'./invoice-correction-state.js';
import{applyMeezanInvoiceValues}from'./meezan-invoice-values.js';
import{invoiceSubmissions,applyInvoiceSubmissionBilling}from'./invoice-submission-state.js';
import{invoiceReceipts,applyInvoiceReceipts,awaitingInvoicePayments,receiptMatchesRow}from'./invoice-receipt-state.js';
import{receiptReversals}from'./payment-reversals.js';
import {randomUUID} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {z} from 'zod';
import {AccountsRepository} from './repository.js';
import {billingRows} from './billing-model.js';
import {paymentQueue} from '../../shared/accounts-payment-queue.js';
import {transaction} from '../db/transaction.js';
import {lockActiveActor} from '../auth/actor-lock.js';
import {HttpError} from '../http/errors.js';

export const paymentRecordSchema=z.object({sourceRowId:z.string().min(1).max(500),sourceVersion:z.number().int().positive(),transactionId:z.string().trim().min(1).max(200),paymentDate:z.iso.date(),requestKey:z.uuid()}).strict();
export async function loadPaymentRegister(db:Pool|PoolClient){
 const source=(await db.query('SELECT version,snapshot FROM accounts_source_registers ORDER BY version DESC LIMIT 1')).rows[0];
 const entries=(await db.query('SELECT *,payment_date::text AS payment_date FROM accounts_payment_records ORDER BY created_at DESC')).rows;
 return {source,entries,corrections:await invoiceCorrections(db),receipts:await invoiceReceipts(db),submissions:await invoiceSubmissions(db)};
}
/** The payment lists from data already loaded; `receipts` may be changed first to see the balances a reversal would give. */
export function projectPaymentRegister({source,entries,corrections,receipts,submissions}:Awaited<ReturnType<typeof loadPaymentRegister>>){
 const s=source?.snapshot;
 const rows=s?billingRows(s.registers,s.cables,s.internet,s.evidence):[];
 const submitted=applyInvoiceSubmissionBilling(rows,submissions),corrected=applyInvoiceCorrections(submitted,corrections),legacyCurrent=applyMeezanInvoiceValues(applyInvoiceReceipts(corrected,receipts)),current=applySeparatedInvoiceEvents(legacyCurrent,s?.evidence.invoiceComponents??[],corrections,receipts),pending=paymentQueue(applySeparatedInvoiceEvents(applyMeezanInvoiceValues(corrected),s?.evidence.invoiceComponents??[],corrections,[]),entries);
 return {unallocatedCredits:s?.evidence.unallocatedCredits??[],sourceVersion:source?.version??0,pending,awaiting:awaitingInvoicePayments(current,pending),internet:current.filter(r=>r.category==='Internet'),invoices:current,entries,receipts};
}
export async function paymentRegisterData(db:Pool|PoolClient){return projectPaymentRegister(await loadPaymentRegister(db));}
export async function paymentRegister(pool:Pool,actor:string){
 const role=await new AccountsRepository(pool).access(actor);
 const data=await paymentRegisterData(pool),reversals=await receiptReversals(pool);
 // Payments of an invoice that can still be reversed, including ones recorded on its stage before the invoices were separated.
 const counted=data.receipts.filter(e=>!e.reversed),reversible=(r:any)=>counted.filter(e=>receiptMatchesRow(e,r)||!!r.legacyStageId&&e.source_row_id===r.legacyStageId).map(e=>e.id);
 const shown=(rows:any[])=>rows.map(r=>({...withAccountsIpo(r),receiptIds:reversible(r)}));
 // Display only; corrections and receipts read paymentRegisterData with saved labels.
 return {...data,reversals,pending:shown(data.pending),awaiting:shown(data.awaiting),internet:shown(data.internet),invoices:shown(data.invoices),canConsolidate:['Admin','Management'].includes(role),canRecord:['Admin','Accounts'].includes(role)};
}
export async function recordPayment(pool:Pool,actor:string,input:z.infer<typeof paymentRecordSchema>){
 return transaction(pool,async db=>{
  await lockActiveActor(db,actor);
  const role=await new AccountsRepository(pool).access(actor,db);
  if(!['Admin','Accounts'].includes(role))throw new HttpError(403,'Accounts payment recording access required.');
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended('accounts.source-register',0))");
  const previous=(await db.query('SELECT * FROM accounts_payment_records WHERE request_key=$1',[input.requestKey])).rows[0];
  if(previous){
   if(previous.created_by===actor&&Object.entries(input).every(([k,v])=>previous.request[k]===v))return previous;
   throw new HttpError(409,'Request key already used.');
  }
  const register=await paymentRegisterData(db),source=register.pending.find(r=>r.id===input.sourceRowId);
  if(!source||register.sourceVersion!==input.sourceVersion)throw new HttpError(409,'Payment source changed or transaction details were already recorded. Refresh the queue.');
  const row=(await db.query('INSERT INTO accounts_payment_records(id,source_row_id,source_version,transaction_id,payment_date,snapshot,request,request_key,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *',
   [randomUUID(),input.sourceRowId,input.sourceVersion,input.transactionId,input.paymentDate,source,input,input.requestKey,actor])).rows[0];
  await db.query('INSERT INTO audit_log(user_id,action) VALUES($1,$2)',[actor,'accounts.payment-record:'+row.id]);
  return row;
 });
}

