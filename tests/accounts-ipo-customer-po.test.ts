import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {testDatabase} from './database.js';
import {ProjectWorkflowRepository} from '../server/project-workflow/repository.js';
import {AccountsRepository} from '../server/accounts/repository.js';
import {ipoCustomerPos,resolveCustomerPo} from '../server/accounts/ipo-customer-po.js';
import {latePoFileKind} from '../server/project-workflow/late-customer-po.js';
import {customerPoDescription} from '../shared/accounts-customer-po.js';

const pdf=(text:string)=>Buffer.from('%PDF-1.4 '+text).toString('base64');

// Owner request, 29 Nov 2026: Accounts sees and opens the site's customer PO next to its IPO.
test('Accounts gets the customer PO, Email approval or WhatsApp approval file next to each IPO',async()=>{
 const previous=process.env.ENABLE_DEFERRED_UPS_WORKFLOW;process.env.ENABLE_DEFERRED_UPS_WORKFLOW='true';
 const db=await testDatabase();
 try{
  const atif=randomUUID(),salaas=randomUUID(),hamza=randomUUID();
  await db.pool.query("INSERT INTO users(id,email,display_name,role,password_hash) VALUES($1,$2,'Coordinator PO test','Coordinator','isolated-only'),($3,$4,'Accounts PO test','Accounts','isolated-only'),($5,$6,'Operations PO test','Operations','isolated-only')",[atif,atif+'@test.invalid',salaas,salaas+'@test.invalid',hamza,hamza+'@test.invalid']);
  const repo=new ProjectWorkflowRepository(db.pool),accounts=new AccountsRepository(db.pool);
  const f=(await db.pool.query("SELECT * FROM project_framework_current WHERE configuration_key='UBL-UPS-6-10'")).rows[0];
  async function issue(code:string,type:string,extra:Record<string,unknown>={}){
   const record=await repo.create(atif,{requestKey:randomUUID(),customerId:f.customer_id,siteName:'Accounts PO branch '+code,siteCode:code,route:'direct-framework',frameworkId:f.id,notes:'Isolated Accounts customer PO test'});
   const file=await repo.attach(atif,record.id,{kind:'PO / confirmation',filename:'po-'+code+'.pdf',mime:'application/pdf',base64:pdf('customer PO '+code)});
   const detail=await repo.detail(atif,record.id);
   await repo.action(atif,record.id,{version:detail.record.version,requestKey:randomUUID(),action:'receipt',input:{reference:'REF-'+code,date:'2026-11-20',evidenceId:file.id,basisType:'framework',frameworkId:f.id,ipoNumber:'CHP-APO-'+code,confirmationType:type,saleDetails:{orderNumber:'',invoiceCompany:'PZES (PVT Ltd)',salesPerson:'Waqas ul Haq',evidenceNotes:'Customer document received'},reviewed:true,notes:'Customer confirmed the branch',...extra}});
   const ipo=(await db.pool.query('SELECT id,number FROM internal_purchase_orders WHERE number=$1',['CHP-APO-'+code])).rows[0];
   return {record,ipo};
  }
  const basis=async(id:string)=>(await db.pool.query('SELECT data FROM project_workflow_records WHERE id=$1',[id])).rows[0].data.basis.comparison;
  // 1. Confirmed on a customer PO: the uploaded PO file is the PO.
  const draft=await repo.create(atif,{requestKey:randomUUID(),customerId:f.customer_id,siteName:'probe',siteCode:'APO-PROBE',route:'direct-framework',frameworkId:f.id,notes:'probe for comparison basis'});
  const withPo=await issue('APO-1','Customer PO',{reference:'UBL-PO-9001',actual:await basis(draft.id)});
  // 2. Confirmed on email approval / WhatsApp approval, PO not attached yet: Accounts sees the approval itself (owner request, 30 Nov 2026).
  const approval=await issue('APO-2','Email approval',{poToFollow:true});
  const whatsapp=await issue('APO-4','WhatsApp approval',{poToFollow:true});
  // 3. Confirmed on email approval, PO attached later by Coordination.
  const late=await issue('APO-3','Email approval',{poToFollow:true});
  const lateFile=await repo.attach(atif,late.record.id,{kind:latePoFileKind,filename:'late-po.pdf',mime:'application/pdf',base64:pdf('late PO')});
  const lateDetail=await repo.detail(atif,late.record.id);
  await repo.action(atif,late.record.id,{version:lateDetail.record.version,requestKey:randomUUID(),action:'attach-late-po',input:{fileId:lateFile.id,poNumber:'4500777',poDate:'2026-11-27',notes:'Formal PO received'}});

  const pos=await ipoCustomerPos(db.pool,[withPo.ipo.id,approval.ipo.id,late.ipo.id,whatsapp.ipo.id]);
  assert.deepEqual(pos.get(withPo.ipo.id),{documentType:'Customer PO',reference:'UBL-PO-9001',date:'2026-11-20',filename:'po-APO-1.pdf',available:true,url:`/api/accounts-workspace/ipos/${withPo.ipo.id}/customer-po`});
  assert.deepEqual(pos.get(approval.ipo.id),{documentType:'Email approval',reference:'REF-APO-2',date:'2026-11-20',filename:'po-APO-2.pdf',available:true,url:`/api/accounts-workspace/ipos/${approval.ipo.id}/customer-po`});
  assert.equal(customerPoDescription(pos.get(approval.ipo.id)),'Ref REF-APO-2 · 20 Nov 2026 · customer PO to follow');
  assert.equal(pos.get(whatsapp.ipo.id)?.documentType,'WhatsApp approval');assert.equal(pos.get(whatsapp.ipo.id)?.available,true);
  assert.equal(pos.get(late.ipo.id)?.documentType,'Customer PO','A PO attached later replaces the approval');assert.equal(pos.get(late.ipo.id)?.reference,'4500777');assert.equal(pos.get(late.ipo.id)?.filename,'late-po.pdf');
  assert.equal(customerPoDescription(pos.get(late.ipo.id)),'PO 4500777 · 27 Nov 2026');

  // The IPO review carries the PO, and Accounts can open the file (view only).
  assert.equal((await accounts.comparison(salaas,withPo.ipo.id)).customerPo?.reference,'UBL-PO-9001');
  const file=await accounts.customerPoFile(salaas,withPo.ipo.id);
  assert.equal(file.filename,'po-APO-1.pdf');assert.equal(file.mime,'application/pdf');assert.match(file.content.toString(),/customer PO APO-1/);
  assert.equal((await accounts.customerPoFile(salaas,late.ipo.id)).filename,'late-po.pdf');
  assert.equal((await accounts.customerPoFile(salaas,approval.ipo.id)).filename,'po-APO-2.pdf');
  assert.equal((await accounts.customerPoFile(salaas,whatsapp.ipo.id)).filename,'po-APO-4.pdf');
  await assert.rejects(accounts.customerPoFile(hamza,withPo.ipo.id),/Accounts access required/);
  await assert.rejects(accounts.customerPoFile(salaas,randomUUID()),/not received by Accounts/);
 }finally{await db.close();if(previous===undefined)delete process.env.ENABLE_DEFERRED_UPS_WORKFLOW;else process.env.ENABLE_DEFERRED_UPS_WORKFLOW=previous;}
});

test('an IPO from the older order screen uses its customer PO document; no file shows the note',()=>{
 const base={id:randomUUID(),record_id:null,ipo_po_number:'PO-OLD-1',ipo_po_date:'2026-10-02',ipo_evidence_type:null,late_number:null,late_date:null,late_file:null,late_filename:null,late_record:null,receipt_reference:null,receipt_date:null,receipt_type:null,receipt_file:null,receipt_filename:null,receipt_record:null,order_number:'PO-OLD-1',order_file:null,order_filename:null};
 const doc=randomUUID();
 const withDoc=resolveCustomerPo({...base,order_file:doc,order_filename:'old-po.pdf'});
 assert.deepEqual(withDoc.source,{kind:'order',fileId:doc});
 assert.equal(customerPoDescription(withDoc.po),'PO PO-OLD-1 · 2 Oct 2026');
 const none=resolveCustomerPo(base);
 assert.equal(none.source,null);assert.equal(none.po.available,false);
 assert.equal(customerPoDescription(none.po),'PO not uploaded · PO PO-OLD-1','The PO number stays visible even without a file');
 assert.equal(customerPoDescription(undefined),'PO not uploaded');
 const noFile=resolveCustomerPo({...base,ipo_evidence_type:'WhatsApp approval',receipt_type:'WhatsApp approval',receipt_reference:'WA-1'});
 assert.equal(noFile.po.documentType,'WhatsApp approval');
 assert.equal(customerPoDescription(noFile.po),'WhatsApp approval not uploaded · Ref WA-1');
});
