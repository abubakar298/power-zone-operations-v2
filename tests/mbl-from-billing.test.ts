import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {testDatabase} from './database.js';
import {AccountsSourceRegisters} from '../server/accounts/source-registers.js';
import {recordInvoiceSubmission} from '../server/accounts/invoice-entries.js';
import {recordInvoiceReceipt} from '../server/accounts/invoice-receipts.js';
import {paymentRegisterData} from '../server/accounts/payment-records.js';
import {MblInvoicesRepository,type MailTransport} from '../server/mbl-invoices/repository.js';

const pkt=(date:string,time:string)=>new Date(Date.parse(`${date}T${time}:00+05:00`));
const scan={filename:'stamped.pdf',mediaType:'application/pdf' as const,base64:Buffer.from('%PDF-1.4 isolated scan').toString('base64')};

test('a Meezan submission recorded in Billing appears in MBL invoices, waiting for its stamped scan',async()=>{
 const db=await testDatabase();try{
  const ids:Record<string,string>={};
  for(const role of ['Admin','Accounts']){ids[role]=randomUUID();await db.pool.query('INSERT INTO users(id,email,display_name,role,password_hash) VALUES($1,$2,$3,$3,$4)',[ids[role],ids[role]+'@example.test',role,'isolated']);}
  const mbl={key:'MBL:CHP-900:60-site order:11/60',kind:'UPS',program:'CHP-900',customer:'MBL',ipo:'CHP-900',orderNumber:'11/60',site:'Fictional Meezan branch',po:'1219999001',delivered:true,installed:true,singleInvoiceSubmitted:false,singlePaymentReceived:false,invoiceReferences:['27-90145']};
  const ubl={key:'UBL:UPS:1/250',kind:'UPS',program:'UPS 250',customer:'UBL',ipo:'CHP-163',orderNumber:'1/250',site:'Fictional UBL site',delivered:true,installed:true,singleInvoiceSubmitted:false,singlePaymentReceived:false,invoiceReferences:['27-10001'],actualInvoiceAmount:'1000.25'};
  await new AccountsSourceRegisters(db.pool).import(ids.Admin,{sourceDate:'2026-11-30',manifest:[{name:'Isolated source',sha256:'c'.repeat(64)}],registers:[{rows:[mbl,ubl]}],cables:{rows:[]},internet:{rows:[]},sites:{rows:[]},evidence:{rows:[],cableStageAdjustments:[]}},0);
  const submit=(siteKey:string)=>recordInvoiceSubmission(db.pool,ids.Accounts,{sourceKind:'Source register',siteKey,sourceVersion:1,milestone:'completion',submissionDate:'2026-11-02',requestKey:randomUUID()},new Date('2026-11-30T05:00:00Z'));

  await submit(ubl.key);
  assert.equal((await db.pool.query('SELECT count(*)::int n FROM mbl_invoices')).rows[0].n,0,'other banks are not copied');
  await submit(mbl.key);
  const item=(await db.pool.query(`SELECT invoice_number,po_reference,branch,amount::text,invoice_pending,submitted_on::text,billing_row_id,submitted_by FROM mbl_invoices`)).rows;
  assert.deepEqual(item,[{invoice_number:'27-90145',po_reference:'1219999001',branch:'Fictional Meezan branch',amount:'660000.00',invoice_pending:false,submitted_on:'2026-11-02',billing_row_id:'system:Meezan Bank Limited:27-90145',submitted_by:'Accounts'}]);
  assert.equal((await db.pool.query(`SELECT action FROM mbl_invoice_activity`)).rows[0].action,'Created from Accounts → Billing submission');
  assert.equal((await db.pool.query('SELECT count(*)::int n FROM mbl_email_log')).rows[0].n,0,'no email without the stamped scan');

  // The daily email waits for the scan, even when switched on and due.
  let clock=pkt('2026-11-30','10:00');const sent:string[][]=[];
  const transport:MailTransport=async(_s,_f,r)=>{sent.push(r);return '250 ok';};
  const repo=new MblInvoicesRepository(db.pool,{secretKey:'isolated-mbl-test-secret-'+'x'.repeat(20),transport,now:()=>clock,billingRows:async()=>(await new AccountsSourceRegisters(db.pool).billingForSystem())?.rows??null});
  const s=await repo.settings(ids.Accounts);
  await repo.saveSettings(ids.Accounts,{version:s.version,mblTo:[],mblCc:[],internalCc:['accounts@pz.example'],signature:s.signature,firstFollowUpDays:15,weeklyEnabled:false,digestEnabled:true,digestTime:'10:00',holidays:[],replyTo:'',summaryWeekday:5,summaryTime:'16:00',sendMode:'review',deliveryMode:'test',senderName:s.sender_name,senderAddress:s.sender_address,smtpHost:s.smtp_host,smtpPort:s.smtp_port,footerAddress:s.footer_address,footerUan:s.footer_uan});
  await repo.sweep();
  assert.equal((await db.pool.query('SELECT count(*)::int n FROM mbl_email_log')).rows[0].n,0);
  const list=await repo.list(ids.Accounts);assert.equal(list.totals.needsScan,1);
  const {id}=list.items[0],d=await repo.detail(ids.Accounts,id);
  assert.match(String(d.nextFollowUp.reason),/stamped scan/);
  // Accounts uploads the scan: the invoice goes in the daily submission email.
  await repo.recordSubmission(ids.Accounts,id,{version:d.item.version,submittedOn:'2026-11-02',submittedBy:'',method:'By hand',stamped:scan});
  clock=pkt('2026-11-30','10:05');await repo.sweep();
  assert.equal((await db.pool.query('SELECT count(*)::int n FROM mbl_email_log')).rows[0].n,0,'recorded after the 10:00 cut-off: it waits for the next working day');
  clock=pkt('2026-12-01','10:00');await repo.sweep();
  assert.deepEqual((await db.pool.query(`SELECT kind FROM mbl_email_log ORDER BY created_at`)).rows.map(r=>r.kind),['digest']);
  assert.equal((await repo.list(ids.Accounts)).totals.needsScan,0);
  assert.equal(sent.length,0,'Review mode still sends nothing by itself');

  // Payments recorded in Billing are read live by the MBL invoice: part paid, then paid. Nothing is copied.
  const receipt=async(amount:string,transactionId:string,paymentDate:string)=>{
   const row=(await paymentRegisterData(db.pool)).awaiting.find(r=>r.id==='system:Meezan Bank Limited:27-90145')!;
   return recordInvoiceReceipt(db.pool,ids.Accounts,{sourceRowId:row.id,sourceVersion:1,receiptVersion:row.receiptVersion,amount,paymentDate,transactionId,requestKey:randomUUID()},new Date('2026-11-30T05:00:00Z'));
  };
  await receipt('300000','FICTIONAL-TRANSFER-1','2026-11-28');
  let item2=(await repo.detail(ids.Accounts,id)).item;
  assert.equal(item2.status,'Part paid');assert.equal(item2.balance,'360000.00');
  assert.deepEqual(item2.payments.map((p:any)=>[p.received_on,p.amount,p.reference,p.source]),[['2026-11-28','300000.00','FICTIONAL-TRANSFER-1','billing']]);
  assert.equal((await db.pool.query('SELECT count(*)::int n FROM mbl_invoice_payments')).rows[0].n,0,'nothing is copied into MBL payments');
  await receipt('360000','FICTIONAL-TRANSFER-2','2026-11-29');
  item2=(await repo.detail(ids.Accounts,id)).item;
  assert.equal(item2.status,'Paid');
    clock=pkt('2026-12-30','10:00');await repo.sweep();
  assert.equal((await db.pool.query(`SELECT count(*)::int n FROM mbl_email_log WHERE kind IN('submission','follow-up')`)).rows[0].n,0,'never per-invoice emails');
 }finally{await db.close();}
});
