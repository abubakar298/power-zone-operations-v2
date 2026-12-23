import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {testDatabase} from './database.js';
import {AccountsSourceRegisters} from '../server/accounts/source-registers.js';
import {invoiceRegister,invoiceSubmissionRows,pendingSubmission,recordInvoiceEntry,recordInvoiceSubmission} from '../server/accounts/invoice-entries.js';
import {paymentRegisterData} from '../server/accounts/payment-records.js';

// A completion submitted as a whole milestone (no separate invoice record), then an
// extra-cable invoice recorded on the same milestone (27-10625, Walton Road, Dec 2026).
test('an extra invoice recorded after a milestone-level submission waits in Invoices to Submit and is submitted on its own',async()=>{
 const db=await testDatabase();try{
  const ids:Record<string,string>={};
  for(const role of ['Admin','Accounts']){const id=ids[role]=randomUUID();await db.pool.query('INSERT INTO users(id,email,display_name,role,password_hash) VALUES($1,$2,$3,$3,$4)',[id,id+'@example.test',role,'isolated']);}
  const solar={key:'UBL:SOLAR:7',kind:'Solar / BESS',program:'Solar 70',customer:'UBL',ipo:'CHP-7',site:'Fictional solar',delivered:true,installed:true,invoiceReferences:['27-30001'],advance:{invoiceAmount:'700',outstandingAmount:'0',submitted:true,received:true,submissionEvidence:'2026-10-20'},completion:{invoiceAmount:'300',outstandingAmount:'300',submitted:false,received:false}};
  await new AccountsSourceRegisters(db.pool).import(ids.Admin,{sourceDate:'2026-10-29',manifest:[{name:'Isolated solar',sha256:'d'.repeat(64)}],registers:[{rows:[solar]}],cables:{rows:[]},internet:{rows:[]},sites:{rows:[]},evidence:{rows:[],cableStageAdjustments:[]}},0);
  const base={sourceKind:'Source register' as const,siteKey:solar.key,sourceVersion:1,milestone:'completion' as const};
  const queued=async()=>(await invoiceRegister(db.pool,ids.Accounts)).submissionQueues.completion.find((r:any)=>r.key===solar.key);
  const payments=async()=>(await paymentRegisterData(db.pool)).awaiting.filter((r:any)=>r.site===solar.site).map((r:any)=>[r.invoice,r.pending]).sort();
  const whole={...base,submissionDate:'2026-10-27'};
  await recordInvoiceSubmission(db.pool,ids.Accounts,{...whole,requestKey:randomUUID()});
  assert.equal(await queued(),undefined,'a fully submitted milestone stays out of the queue');
  assert.deepEqual(await payments(),[['27-30001','300.00']]);

  const extra=await recordInvoiceEntry(db.pool,ids.Accounts,{...base,ptReference:'27-30011',invoiceStage:'extra-cable',invoiceLabel:'Extra Cable',amount:'50',entryDate:'2026-10-28',notes:'',requestKey:randomUUID()});
  const row=await queued();
  assert.ok(row,'the extra invoice is listed in Invoices to Submit');
  assert.deepEqual(row.invoices.map((i:any)=>[i.reference,i.submittedOn]),[['27-30011',null]]);
  assert.deepEqual((await invoiceRegister(db.pool,ids.Accounts)).entries.find((e:any)=>e.id===extra.id).submissions,[]);
  assert.deepEqual(await payments(),[['27-30001','300.00']],'not a receivable until it is submitted');

  const own={...base,invoiceEntryId:extra.id,submissionDate:'2026-10-29'};
  await recordInvoiceSubmission(db.pool,ids.Accounts,{...own,requestKey:randomUUID()});
  assert.equal(await queued(),undefined);
  assert.deepEqual(await payments(),[['27-30001','300.00'],['27-30011','50.00']],'each invoice counted once');
  await assert.rejects(recordInvoiceSubmission(db.pool,ids.Accounts,{...own,requestKey:randomUUID()}),/already marked submitted/);
 }finally{await db.close();}
});

test('a milestone-level submission still covers invoices saved before it and numbers it names',()=>{
 const site={key:'UBL:SOLAR:7',sourceKind:'Source register',sourceVersion:1,ipo:'CHP-7',site:'Fictional solar',milestone:'completion'};
 const submission={id:'s',invoice_entry_id:null,source_key:site.key,milestone:'completion',invoice_reference:'27-30001-39/70 27-30001-S-39/70',submitted_on:'2026-10-27',created_at:new Date('2026-10-30T06:00:00Z'),snapshot:{invoiceReferences:['27-30001-39/70 27-30001-S-39/70']}};
 const pending=(reference:string,createdAt?:string)=>{
  const entry={id:'e',source_kind:site.sourceKind,site_key:site.key,milestone:'completion',pt_reference:reference,entry_date:'2026-10-20',created_at:createdAt?new Date(createdAt):undefined,snapshot:site};
  return invoiceSubmissionRows([],[site],[entry],[submission],[]).some(r=>pendingSubmission(r,[submission]));
 };
 assert.equal(pending('27-30009','2026-10-29T06:00:00Z'),false,'saved before the submission');
 assert.equal(pending('27-30001','2026-12-07T06:00:00Z'),false,'same invoice recorded later');
 assert.equal(pending('27-30001-S','2026-12-07T06:00:00Z'),false,'second number in the same reference');
 assert.equal(pending('27-30009','2026-12-07T06:00:00Z'),true,'a different invoice saved later');
 assert.equal(pending('27-3000','2026-12-07T06:00:00Z'),true,'a shorter number is not the same invoice');
});
