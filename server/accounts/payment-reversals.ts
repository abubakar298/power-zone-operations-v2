import {randomUUID} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {z} from 'zod';
import {transaction} from '../db/transaction.js';
import {lockActiveActor} from '../auth/actor-lock.js';
import {HttpError} from '../http/errors.js';
import {invoiceType} from '../../shared/accounts-invoice-display.js';
import {AccountsRepository} from './repository.js';
import {receiptMatchesRow} from './invoice-receipt-state.js';
import {loadPaymentRegister,projectPaymentRegister} from './payment-records.js';

export const reversalRequestSchema=z.object({receiptId:z.uuid(),reason:z.string().trim().min(3,'Enter why this payment must be reversed.').max(1000),requestKey:z.uuid()}).strict();
export const reversalDecisionSchema=z.object({decision:z.enum(['Approved','Returned']),notes:z.string().trim().max(1000).default('')}).strict();
const registerLock="SELECT pg_advisory_xact_lock(hashtextextended('accounts.source-register',0))";

/** Every reversal request with its decision, newest first. */
export async function receiptReversals(db:Pool|PoolClient){return (await db.query(`SELECT q.id,q.receipt_id,q.reason,q.created_at AS requested_at,u.display_name AS requested_by,
  coalesce(d.decision,'Awaiting Management') AS status,d.notes,d.created_at AS decided_at,m.display_name AS decided_by
 FROM accounts_receipt_reversal_requests q JOIN users u ON u.id=q.requested_by
 LEFT JOIN accounts_receipt_reversal_decisions d ON d.request_id=q.id LEFT JOIN users m ON m.id=d.decided_by
 ORDER BY q.created_at DESC,q.id`)).rows;}

/** Accounts asks to take back one recorded payment. The balance does not change until Management approves. */
export async function requestReceiptReversal(pool:Pool,actor:string,raw:unknown){
 const input=reversalRequestSchema.parse(raw);
 return transaction(pool,async c=>{
  await lockActiveActor(c,actor);
  if(!['Admin','Accounts'].includes(await new AccountsRepository(pool).access(actor,c)))throw new HttpError(403,'Only Accounts can ask for a payment to be reversed.');
  await c.query(registerLock);
  const replay=(await c.query('SELECT * FROM accounts_receipt_reversal_requests WHERE request_key=$1',[input.requestKey])).rows[0];
  if(replay){if(replay.requested_by===actor&&replay.receipt_id===input.receiptId&&replay.reason===input.reason)return replay;throw new HttpError(409,'This request key belongs to another reversal.');}
  if(!(await c.query('SELECT 1 FROM accounts_invoice_receipts WHERE id=$1',[input.receiptId])).rowCount)throw new HttpError(404,'Recorded payment not found.');
  if(!(await c.query('SELECT 1 FROM accounts_active_invoice_receipts WHERE id=$1',[input.receiptId])).rowCount)throw new HttpError(409,'This payment is already reversed.');
  if((await c.query('SELECT 1 FROM accounts_receipt_reversal_requests q WHERE q.receipt_id=$1 AND NOT EXISTS(SELECT 1 FROM accounts_receipt_reversal_decisions d WHERE d.request_id=q.id)',[input.receiptId])).rowCount)throw new HttpError(409,'A reversal of this payment is already waiting for Management.');
  const saved=(await c.query('INSERT INTO accounts_receipt_reversal_requests(id,receipt_id,reason,request_key,requested_by) VALUES($1,$2,$3,$4,$5) RETURNING *',[randomUUID(),input.receiptId,input.reason,input.requestKey,actor])).rows[0];
  await c.query('INSERT INTO audit_log(user_id,action) VALUES($1,$2)',[actor,'accounts.payment-reversal-requested:'+saved.id]);
  return saved;
 });
}

/** Management's queue, with the balance now and the balance each approval would bring back. */
export async function pendingReceiptReversals(pool:Pool,actor:string){
 if(await new AccountsRepository(pool).access(actor)!=='Management')throw new HttpError(403,'Only Management approves payment reversals.');
 const waiting=(await receiptReversals(pool)).filter(r=>r.status==='Awaiting Management').reverse();
 if(!waiting.length)return [];
 const loaded=await loadPaymentRegister(pool),now=projectPaymentRegister(loaded).invoices;
 return waiting.map(request=>{
  const receipt=loaded.receipts.find(r=>r.id===request.receipt_id)!,find=(rows:any[])=>rows.find(r=>receiptMatchesRow(receipt,r));
  const row=find(now),after=find(projectPaymentRegister({...loaded,receipts:loaded.receipts.map(r=>r.id===receipt.id?{...r,reversed:true}:r)}).invoices);
  return {id:request.id,reason:request.reason,requestedBy:request.requested_by,requestedAt:request.requested_at,invoice:row?.invoice??receipt.invoice_reference,site:receipt.snapshot.site,ipo:receipt.snapshot.ipo,customer:receipt.customer,
   invoiceType:row?invoiceType(row):null,amount:receipt.amount,transactionId:receipt.transaction_id,paymentDate:receipt.payment_date,recordedAt:receipt.created_at,outstandingNow:row?.pending??null,outstandingAfter:after?.pending??null};
 });
}

/** Management approves (the payment stops counting) or returns the request with a reason (nothing changes). */
export async function decideReceiptReversal(pool:Pool,actor:string,id:string,raw:unknown){
 const input=reversalDecisionSchema.parse(raw);
 if(input.decision==='Returned'&&input.notes.length<3)throw new HttpError(422,'Enter a reason for returning the request.');
 return transaction(pool,async c=>{
  await lockActiveActor(c,actor);
  if(await new AccountsRepository(pool).access(actor,c)!=='Management')throw new HttpError(403,'Only Management approves payment reversals.');
  await c.query(registerLock);
  const request=(await c.query('SELECT id FROM accounts_receipt_reversal_requests WHERE id=$1',[id])).rows[0];
  if(!request)throw new HttpError(404,'Reversal request not found.');
  if((await c.query('SELECT 1 FROM accounts_receipt_reversal_decisions WHERE request_id=$1',[id])).rowCount)throw new HttpError(409,'This reversal was already decided. Refresh the list.');
  const saved=(await c.query('INSERT INTO accounts_receipt_reversal_decisions(request_id,decision,notes,decided_by) VALUES($1,$2,$3,$4) RETURNING *',[id,input.decision,input.notes,actor])).rows[0];
  await c.query('INSERT INTO audit_log(user_id,action) VALUES($1,$2)',[actor,`accounts.payment-reversal-${input.decision.toLowerCase()}:`+id]);
  return saved;
 });
}
