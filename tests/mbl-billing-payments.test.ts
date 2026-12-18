import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {testDatabase} from './database.js';
import {MblInvoicesRepository} from '../server/mbl-invoices/repository.js';
import {billingEntries,invoiceKey,matchBilling} from '../server/mbl-invoices/billing-payments.js';
import {mblStatus,balance,weeklySummary} from '../shared/mbl-invoices.js';

const MBL='Meezan Bank Limited';
const row=(invoice:string,extra:Record<string,unknown>={})=>({id:'system:'+MBL+':'+invoice,customer:MBL,invoice,site:'Branch '+invoice,amount:'660000.00',pending:'660000.00',...extra});
const none={receipts:[],records:[]};
const item={amount:'660000.00',invoice_pending:false};

test('invoice numbers match however they were typed',()=>{
 assert.equal(invoiceKey('27-20145'),'27-20145');
 assert.equal(invoiceKey(' 27 - 20145 '),'27-20145');
 assert.equal(invoiceKey('Inv 27-20145 (rev)'),'27-20145');
 assert.equal(invoiceKey('27-201450'),'27-201450','a longer number is a different invoice');
 assert.equal(invoiceKey(''),null);
});

test('matching: the linked row, else exactly one unlinked row of the same customer; nothing is guessed',()=>{
 const rows=[row('27-20145'),row('27-20146'),{...row('27-20147'),id:'a'},{...row('27-20147'),id:'b'},{...row('27-20148'),customer:'United Bank Limited'},row('27-20149 / 27-20150')];
 const items=[
  {id:'linked',invoice_number:'whatever',billing_row_id:'system:'+MBL+':27-20146'},
  {id:'typed',invoice_number:'27 -20145',billing_row_id:null},
  {id:'two',invoice_number:'27-20147',billing_row_id:null},
  {id:'other-bank',invoice_number:'27-20148',billing_row_id:null},
  {id:'taken',invoice_number:'27-20146',billing_row_id:null},
  {id:'shared-row',invoice_number:'27-20150',billing_row_id:null},
  {id:'gone',invoice_number:'27-1',billing_row_id:'system:old'},
  {id:'pending',invoice_number:null,billing_row_id:null},
 ];
 const m=matchBilling(items,rows,MBL);
 assert.deepEqual(Object.fromEntries([...m].map(([k,v])=>[k,v.state])),{linked:'linked',typed:'matched',two:'ambiguous','other-bank':'not-found',taken:'not-found','shared-row':'matched',gone:'missing',pending:'no-number'});
 assert.match(m.get('two')!.note,/Not linked to Billing: 2 Billing rows/);
 assert.equal(matchBilling(items,null,MBL).get('typed')!.state,'unavailable');
 assert.equal(matchBilling([items[1]],rows,MBL,['system:'+MBL+':27-20145']).get('typed')!.state,'not-found','a row linked to another item is not matched again');
});

test('received amount and status come from Billing, past payments included',()=>{
 const status=(entries:{amount:string}[],tax='0')=>{const p=[...entries,...(tax!=='0'?[{amount:'0',tax_withheld:tax}]:[])];return [mblStatus({...item,submitted_on:'2026-11-01'},p),balance(item,p)];};
 // Paid in Billing before any payment record existed (the source register shows nothing outstanding).
 let r=billingEntries(item,row('27-20145',{pending:'0',receiptConfirmed:true}),none);
 assert.deepEqual(r.entries.map(e=>[e.received_on,e.amount]),[[null,'660000.00']]);
 assert.deepEqual(status(r.entries),['Paid','0.00']);
 // Paid in full with transaction details: dated.
 r=billingEntries(item,row('27-20145',{pending:'0'}),{receipts:[],records:[{id:'r1',source_row_id:'x',payment_date:'2026-12-15',transaction_id:'TT-9'}]});
 assert.deepEqual(r.entries.map(e=>[e.received_on,e.amount,e.reference]),[['2026-12-15','660000.00','TT-9']]);
 // Part paid in the source register (balance only), then a receipt recorded in Billing.
 r=billingEntries(item,row('27-20145',{pending:'160000.00'}),{receipts:[{id:'c1',amount:'200000.00',payment_date:'2026-12-16',transaction_id:'TT-1'}],records:[]});
 assert.deepEqual(r.entries.map(e=>[e.received_on,e.amount]),[['2026-12-16','200000.00'],[null,'300000.00']]);
 assert.deepEqual(status(r.entries),['Part paid','160000.00']);
 // Tax withheld entered here: paid in full means the amount less that tax was received.
 r=billingEntries(item,row('27-20145',{pending:'0'}),none,'30000');
 assert.deepEqual(r.entries.map(e=>e.amount),['630000.00']);
 assert.deepEqual(status(r.entries,'30000'),['Paid','0.00']);
 // Not paid, nothing received: no entries.
 assert.deepEqual(billingEntries(item,row('27-20145'),none).entries,[]);
 // One row for two invoices: part payments are not split; fully paid, each item is paid.
 r=billingEntries(item,row('27-20149 / 27-20150',{amount:'1320000.00',pending:'500000.00'}),none);
 assert.deepEqual(r.entries,[]);assert.match(r.note!,/several invoices/);
 assert.deepEqual(billingEntries(item,row('27-20149 / 27-20150',{pending:'0'}),none).entries.map(e=>e.amount),['660000.00']);
 // Never more than the item's amount; nothing for an item still invoice pending.
 assert.deepEqual(billingEntries(item,row('27-20145',{amount:'900000.00',pending:'0'}),none).entries.map(e=>e.amount),['660000.00']);
 assert.deepEqual(billingEntries({amount:null,invoice_pending:true},row('27-20145',{pending:'0'}),none).entries,[]);
});

test('weekly summary: dated Billing payments are this week\'s payments; undated and not-counted ones only settle balances',()=>{
 const base={invoice_pending:false,amount:'660000.00',submitted_on:'2026-11-01',po_reference:'',branch:'B',description:''};
 const s=weeklySummary([
  {...base,id:'1',invoice_number:'27-1',payments:[{amount:'660000.00',received_on:null}]},
  {...base,id:'2',invoice_number:'27-2',payments:[{amount:'660000.00',received_on:'2026-12-16'}]},
  {...base,id:'3',invoice_number:'27-3',payments:[{amount:'100000.00',received_on:'2026-12-16',uncounted:true}]},
 ],'2026-12-12','2026-12-18');
 assert.equal(s.payments.count,1);assert.equal(s.payments.total,'660000.00');
 assert.deepEqual(s.pending.rows.map(r=>[r.invoice.invoice_number,r.balance]),[['27-3','660000.00']]);
});

async function setup(rows:()=>Promise<any[]|null>){
 const db=await testDatabase();
 const ids:Record<string,string>={};
 for(const role of ['Accounts']){ids[role]=randomUUID();await db.pool.query('INSERT INTO users(id,email,display_name,role,password_hash) VALUES($1,$2,$3,$3,$4)',[ids[role],ids[role]+'@example.test',role,'isolated']);}
 const repo=new MblInvoicesRepository(db.pool,{now:()=>new Date('2026-12-18T06:00:00Z'),billingRows:rows});
 const add=async(number:string)=>{
  const {id}=await repo.create(ids.Accounts,{invoiceNumber:number,poReference:'',branch:'Branch',description:'',amount:'660000',issueDate:null,invoicePending:false});
  await db.pool.query(`UPDATE mbl_invoices SET submitted_on='2026-11-10' WHERE id=$1`,[id]);
  return id;
 };
 return {db,repo,actor:ids.Accounts,add};
}

test('Accounts records a payment once, in Billing: no hand entry, no double counting',async()=>{
 let rows:any[]|null=[row('27-90145',{pending:'0',receiptConfirmed:true}),row('27-90146',{pending:'260000.00'})];
 let fail=false;
 const {db,repo,actor,add}=await setup(async()=>{if(fail)throw new Error('down');return rows;});
 try{
  const paid=await add('27 - 90145'),part=await add('27-90146'),alone=await add('27-90999');
  // An amount typed here before (or copied earlier) is shown but not counted: Billing already counts it.
  await db.pool.query(`INSERT INTO mbl_invoice_payments(id,invoice_id,received_on,amount,tax_withheld,reference,note,request_key,entered_by) VALUES($1,$2,'2026-12-01',660000,0,'TT','',$3,$4)`,[randomUUID(),paid,randomUUID(),actor]);
  let list=await repo.list(actor);
  const by=(id:string)=>list.items.find((i:any)=>i.id===id);
  assert.equal(by(paid).status,'Paid');assert.equal(by(paid).balance,'0.00');assert.equal(by(paid).paidTotal,'660000.00','counted once');
  assert.equal(by(paid).billing.state,'matched');
  assert.equal(by(part).status,'Part paid');assert.equal(by(part).balance,'260000.00');
  assert.equal(by(alone).billing.state,'not-found');assert.equal(by(alone).status,'With MBL');
  assert.equal(list.totals.notLinked,1,'items Billing does not have are counted for Accounts');
  assert.equal(list.totals.pending,'920000.00');
  // A payment amount cannot be typed for an item whose payments come from Billing; tax withheld can.
  await assert.rejects(repo.addPayment(actor,part,{receivedOn:'2026-12-17',amount:'100',taxWithheld:'0',reference:'',note:'',requestKey:randomUUID()}),/come from Accounts → Billing/);
  await repo.addPayment(actor,part,{receivedOn:'2026-12-17',amount:'0',taxWithheld:'60000',reference:'',note:'Tax',requestKey:randomUUID()});
  // An item Billing does not have keeps the hand entry.
  await repo.addPayment(actor,alone,{receivedOn:'2026-12-17',amount:'660000',taxWithheld:'0',reference:'',note:'',requestKey:randomUUID()});
  list=await repo.list(actor);
  assert.equal(by(part).balance,'200000.00');assert.equal(by(alone).status,'Paid');
  // Once Accounts records the rest in Billing, the item is paid: no step in MBL invoices.
  rows=[rows![0],row('27-90146',{pending:'0'})];
  list=await repo.list(actor);
  assert.equal(by(part).status,'Paid');assert.equal(by(part).paidTotal,'600000.00','amount less the tax withheld');
  // Billing unreadable: shown, and no weekly summary is made with missing payments.
  fail=true;
  list=await repo.list(actor);
  assert.equal(list.totals.billingUnreadable,true);
  await assert.rejects(repo.makeNow(actor),/could not be read/);
  assert.equal((await db.pool.query('SELECT count(*)::int n FROM mbl_weekly_summaries')).rows[0].n,0);
  fail=false;
  const made=await repo.makeNow(actor);
  const totals=(await db.pool.query('SELECT totals FROM mbl_weekly_summaries WHERE id=$1',[made.id])).rows[0].totals;
  assert.equal(totals.pendingCount,0);assert.equal(totals.pendingTotal,'0.00');
 }finally{await db.close();}
});
