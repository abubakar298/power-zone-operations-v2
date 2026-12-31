import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {testDatabase} from './database.js';
import {AccountsSourceRegisters} from '../server/accounts/source-registers.js';
import {paymentRegister} from '../server/accounts/payment-records.js';
import {recordInvoiceReceipt} from '../server/accounts/invoice-receipts.js';
import {correctInvoice} from '../server/accounts/invoice-corrections.js';
import {requestReceiptReversal,pendingReceiptReversals,decideReceiptReversal} from '../server/accounts/payment-reversals.js';
import {managementProgrammes} from '../server/director/management-programmes.js';

async function fixture(){
 const db=await testDatabase(),ids:Record<string,string>={};
 for(const role of ['Admin','Accounts','Management','Inventory']){const id=ids[role]=randomUUID();await db.pool.query('INSERT INTO users(id,email,display_name,role,password_hash) VALUES($1,$2,$3,$3,$4)',[id,id+'@example.test',role,'isolated']);}
 const solar=(n:number,outstandingAmount:string)=>({key:'UBL:SOLAR:'+n,kind:'Solar / BESS',program:'Solar 70',customer:'UBL',ipo:'CHP-'+n,site:'Fictional solar '+n,delivered:true,installed:false,invoiceReferences:['27-9000'+n],advance:{invoiceAmount:outstandingAmount,outstandingAmount,submitted:true,received:false,submissionEvidence:'2026-10-21'},completion:{invoiceAmount:null,outstandingAmount:null,submitted:false,received:false}});
 const snapshot={sourceDate:'2026-10-29',manifest:[{name:'Isolated source',sha256:'a'.repeat(64)}],registers:[{rows:[solar(1,'107221')]}],cables:{rows:[{key:'cable-2',program:'UPS 250',sites:[{site:'Fictional cable site',ipo:'CHP-9'}],invoice:'27-90002',invoicedAmount:'143700',pendingAmount:null,submission:'Submitted',notes:[]}]},internet:{rows:[]},sites:{rows:[]},evidence:{rows:[],cableStageAdjustments:[]}};
 const source=new AccountsSourceRegisters(db.pool);await source.import(ids.Admin,snapshot,0);
 const register=()=>paymentRegister(db.pool,ids.Accounts);
 const invoice=async(n:number)=>(await register()).invoices.find(r=>r.invoice==='27-9000'+n&&!r.id.endsWith(':completion'))!;
 const waiting=async(n:number)=>(await register()).awaiting.some(r=>r.invoice==='27-9000'+n&&!r.id.endsWith(':completion'));
 const pay=async(n:number,amount:string,transactionId:string,extra:object={})=>{const row=await invoice(n);return recordInvoiceReceipt(db.pool,ids.Accounts,{sourceRowId:row.id,sourceVersion:1,receiptVersion:row.receiptVersion??0,amount,paymentDate:'2026-12-30',transactionId,requestKey:randomUUID(),...extra},new Date('2026-12-31T08:00:00Z'));};
 const ask=(receiptId:string,extra:object={})=>requestReceiptReversal(db.pool,ids.Accounts,{receiptId,reason:'Recorded by mistake on 30 Dec',requestKey:randomUUID(),...extra});
 const decide=(id:string,decision='Approved',notes='')=>decideReceiptReversal(db.pool,ids.Management,id,{decision,notes});
 return {...db,ids,source,register,invoice,waiting,pay,ask,decide};
}

test('the balance returns only after Management approves, and the payment stays as history',async()=>{
 const f=await fixture();try{
  const before=await f.invoice(1);assert.equal(before.pending,'107221.00');
  const receipt=await f.pay(1,'107221','CHQ-1');
  assert.equal((await f.invoice(1)).pending,'0.00');assert.equal(await f.waiting(1),false);
  assert.deepEqual((await f.invoice(1)).receiptIds,[receipt.id]);
  const saved=(await f.pool.query('SELECT * FROM accounts_invoice_receipts')).rows;

  const request=await f.ask(receipt.id);
  assert.equal((await f.invoice(1)).pending,'0.00','nothing changes while it waits');
  const [row]=await pendingReceiptReversals(f.pool,f.ids.Management);
  assert.equal(row.amount,'107221.00');assert.equal(row.outstandingNow,'0.00');assert.equal(Number(row.outstandingAfter),107221);
  assert.equal(row.requestedBy,'Accounts');assert.equal(row.reason,'Recorded by mistake on 30 Dec');
  await assert.rejects(f.ask(receipt.id),/already waiting/);

  await f.decide(request.id);
  const after=await f.invoice(1);
  assert.equal(after.pending,before.pending);assert.equal(after.amount,before.amount);assert.equal(after.date,before.date);assert.equal(after.submission,'Submitted');
  assert.equal(await f.waiting(1),true);assert.deepEqual(after.receiptIds,[]);
  assert.equal((await f.source.billing(f.ids.Management)).rows.find(r=>r.id==='UBL:SOLAR:1:advance')!.pending,before.pending);
  assert.ok(await managementProgrammes(f.pool,f.ids.Management));
  assert.deepEqual((await f.pool.query('SELECT * FROM accounts_invoice_receipts')).rows,saved,'the payment row is untouched');
  const register=await f.register();assert.equal(register.receipts[0].reversed,true);assert.equal(register.reversals[0].status,'Approved');
  assert.deepEqual(await pendingReceiptReversals(f.pool,f.ids.Management),[]);
  await assert.rejects(f.decide(request.id),/already decided/);await assert.rejects(f.ask(receipt.id),/already reversed/);

  // The same payment reference can be recorded again once the first one no longer counts, but not twice.
  await f.pay(1,'7221','CHQ-1');assert.equal((await f.invoice(1)).pending,'100000.00');
  await assert.rejects(f.pay(1,'1',' chq-1 '),/already recorded/);
 }finally{await f.close();}
});

test('a returned request changes nothing and can be asked again; one of two payments can be taken back',async()=>{
 const f=await fixture();try{
  const first=await f.pay(1,'50000','A'),second=await f.pay(1,'57221','B');
  const returned=await f.ask(first.id);
  await assert.rejects(f.decide(returned.id,'Returned','no'),/reason/);
  await f.decide(returned.id,'Returned','The bank shows this payment');
  assert.equal((await f.invoice(1)).pending,'0.00');
  await f.decide((await f.ask(first.id)).id);
  const row=await f.invoice(1);assert.equal(row.pending,'50000.00');assert.deepEqual(row.receiptIds,[second.id]);assert.equal(row.receiptHold,undefined);
  await f.pay(1,'50000','C');assert.equal((await f.invoice(1)).pending,'0.00');
 }finally{await f.close();}
});

test('a balance typed with the payment comes back too, and can then be paid or corrected',async()=>{
 const f=await fixture();try{
  assert.equal((await f.invoice(2)).pending,null);
  const receipt=await f.pay(2,'143700','CHQ-2',{outstandingBefore:'143700'});
  await f.decide((await f.ask(receipt.id)).id);
  let row=await f.invoice(2);assert.equal(row.pending,'143700.00');assert.equal(await f.waiting(2),true);
  await f.pay(2,'43700','CHQ-3');row=await f.invoice(2);assert.equal(row.pending,'100000.00');assert.equal(row.receiptHold,undefined);
  await f.decide((await f.ask(row.receiptIds[0])).id);
  row=await f.invoice(2);assert.equal(row.pending,'143700.00');
  await correctInvoice(f.pool,f.ids.Accounts,{sourceRowId:row.id,sourceVersion:1,version:row.correctionVersion,invoiceReference:row.invoice,submissionDate:row.date??null,reason:'Amount from PT',confirmedAmount:'143700',requestKey:randomUUID()});
  row=await f.invoice(2);assert.equal(row.invoiceCorrectionHold,undefined);assert.equal(row.amount,'143700.00');assert.equal(row.pending,'143700.00');
 }finally{await f.close();}
});

test('Accounts asks, only Management decides, and saved requests and decisions are locked',async()=>{
 const f=await fixture();try{
  const receipt=await f.pay(1,'107221','CHQ-1'),body={receiptId:receipt.id,reason:'Wrong invoice',requestKey:randomUUID()};
  for(const role of ['Management','Inventory'])await assert.rejects(requestReceiptReversal(f.pool,f.ids[role],body),/Accounts/);
  await assert.rejects(f.ask(receipt.id,{reason:' '}));await assert.rejects(f.ask(randomUUID()),/not found/);
  const request=await requestReceiptReversal(f.pool,f.ids.Accounts,body);
  assert.equal((await requestReceiptReversal(f.pool,f.ids.Accounts,body)).id,request.id,'a repeated click saves once');
  for(const role of ['Accounts','Admin','Inventory']){await assert.rejects(decideReceiptReversal(f.pool,f.ids[role],request.id,{decision:'Approved'}),/Management|access/);await assert.rejects(pendingReceiptReversals(f.pool,f.ids[role]),/Management|access/);}
  await f.decide(request.id);
  for(const table of ['accounts_receipt_reversal_requests','accounts_receipt_reversal_decisions','accounts_invoice_receipts'])await assert.rejects(f.pool.query('DELETE FROM '+table));
 }finally{await f.close();}
});
