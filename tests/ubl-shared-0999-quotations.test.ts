import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {testDatabase} from './database.js';
import {surveySchema} from '../server/boq/schema.js';
import {BoqRepository} from '../server/boq/repository.js';
import {CommercialRepository} from '../server/commercial/repository.js';
import {pricingSchema,quotationSchema} from '../server/commercial/schema.js';
import {ProjectWorkflowRepository} from '../server/project-workflow/repository.js';

// 0999 is UBL's shared code for branches without a code yet. Confirm Sale on one branch's quotation used to open
// another branch's record and stop ("linked to a different quotation"; Pajagai Branch, 23 December 2026).
test('UBL branches sharing code 0999 confirm their own quotations; the same branch and every other code stay unique',async()=>{
 const db=await testDatabase();
 try{
  const employee=randomUUID(),manager=randomUUID();
  for(const [id,role] of [[employee,'Coordinator'],[manager,'Management']])await db.pool.query('INSERT INTO users(id,email,display_name,password_hash,role) VALUES($1,$2,$3,$4,$5)',[id,`${id}@example.test`,'Fixture','not-a-login-hash',role]);
  const ubl=(await db.pool.query("SELECT id FROM customers WHERE short_code='UBL'")).rows[0].id as number,mbl=(await db.pool.query("SELECT id FROM customers WHERE short_code='MBL'")).rows[0].id as number;
  const boqs=new BoqRepository(db.pool),commercial=new CommercialRepository(db.pool),workflow=new ProjectWorkflowRepository(db.pool);
  const quote=async(customerId:number,siteName:string,siteCode:string)=>{
   const survey=surveySchema.parse({family:'direct-product',customerId,siteName,siteCode,location:'',panelQty:0,panelWattage:'0',structure:'L1',dcMetres:'0',earth25:'0',earth6:'0',earth10:'0',inverter:'Products',batteryKwh:0,brands:{},smartMeter:false,genset:false,preparedBy:'Fixture',directProducts:[{kind:'item',key:'Extra Smart Meter',qty:'3'}]});
   const draft=await boqs.draft(employee,undefined,0,survey),boq=await boqs.save(employee,draft.id,draft.version,(await boqs.preview(survey)).fingerprint);
   const pricing=pricingSchema.parse({boqRevisionId:boq.id,discountMode:'Custom',discountPercent:'0',presentation:'Full Breakup',taxMode:'Show Sales Tax Separately',preparedBy:'Fixture'});
   const priced=await commercial.pricingSave(employee,pricing,(await commercial.pricingPreview(employee,pricing)).fingerprint,randomUUID());
   const input=quotationSchema.parse({pricingId:priced.id,quotedDate:'2026-12-01',validity:'7 days',proposedBy:'Fixture'});
   const saved=await commercial.quotationSave(employee,input,(await commercial.quotationPreview(employee,input)).fingerprint,randomUUID());
   await db.pool.query("INSERT INTO coordination_events(id,quotation_id,kind,notes,created_by) VALUES($1,$2,'Submitted','Isolated fixture',$3)",[randomUUID(),saved.id,employee]);
   const approved=await commercial.managementFinalQuotation(manager,saved.id,'0','Fixture approval');
   await db.pool.query("INSERT INTO quotation_dispatch_records(id,quotation_id,recipient,notes,created_by) VALUES($1,$2,'Customer','Isolated fixture',$3)",[randomUUID(),approved.id,employee]);
   return {boqRevisionId:boq.id as string,quotationId:approved.id as string};
  };
  const adopt=async(q:{boqRevisionId:string})=>(await workflow.adopt(employee,{boqRevisionId:q.boqRevisionId})).id as string;
  const record=async(id:string)=>(await workflow.detail(employee,id)).record;

  const first=await quote(ubl,'First new branch','0999'),pajagai=await quote(ubl,'Pajagai  Branch','0999');
  // A record opened before this change has no marker and carries the shared site entry's name.
  const firstId=await adopt(first);
  await db.pool.query("UPDATE project_workflow_records SET site_name='Pajagai Branch',data=data-'sharedConstructionBranch' WHERE id=$1",[firstId]);
  const pajagaiId=await adopt(pajagai);
  assert.notEqual(pajagaiId,firstId);
  assert.equal((await record(firstId)).quotation.id,first.quotationId);
  const opened=await record(pajagaiId);
  assert.equal(opened.quotation.id,pajagai.quotationId);assert.equal(opened.site,'Pajagai Branch');assert.equal(opened.siteCode,'0999');
  assert.equal(await adopt(pajagai),pajagaiId,'Opening it again never makes a second record');
  assert.equal(await adopt(first),firstId);

  // The same branch keeps one open order, whatever the spelling of spaces and capitals; the database refuses a second one too.
  const repeat=await quote(ubl,'PAJAGAI BRANCH','0999');assert.equal(await adopt(repeat),pajagaiId);
  await assert.rejects(db.pool.query("INSERT INTO project_workflow_records(id,customer_id,site_name,site_code,route,stage,coordinator_id,data,request_key,created_by) SELECT $1,customer_id,site_name,site_code,route,stage,coordinator_id,data,$2,created_by FROM project_workflow_records WHERE id=$3",[randomUUID(),randomUUID(),pajagaiId]),/project_workflow_active_shared_quotation/);

  // Both sales reach their own IPO, with their own branch name.
  const confirm=async(id:string,quotationId:string,reference:string)=>{
   const evidence=await workflow.attach(employee,id,{kind:'PO / confirmation',filename:'approval.pdf',mime:'application/pdf',base64:Buffer.from('%PDF-1.4\n% Disposable approval\n%%EOF').toString('base64')});
   await workflow.action(employee,id,{version:(await record(id)).version,requestKey:randomUUID(),action:'receipt',input:{reference,date:'2026-12-23',evidenceId:evidence.id,basisType:'quotation',quotationId,confirmationType:'WhatsApp approval',reviewed:true,notes:'Customer approval; disposable test.',saleDetails:{invoiceCompany:'PZES (PVT Ltd)',salesPerson:'Fixture',poNumber:''}}});
   const issued=await record(id);assert.equal(issued.stage,'issued');
   return (await db.pool.query('SELECT number,snapshot FROM internal_purchase_orders WHERE id=$1',[issued.data.ipoId])).rows[0];
  };
  const ipo=await confirm(pajagaiId,pajagai.quotationId,'WA-0999-B');
  assert.equal(ipo.snapshot.siteName,'Pajagai Branch');assert.equal(ipo.snapshot.quotationId,pajagai.quotationId);
  assert.equal((await record(firstId)).quotation.id,first.quotationId,'The other branch is untouched');
  const other=await confirm(firstId,first.quotationId,'WA-0999-A');
  assert.equal(other.snapshot.quotationId,first.quotationId);assert.notEqual(other.number,ipo.number);

  // Another UBL code, and 0999 at another customer, still identify one site.
  for(const [customer,code] of [[ubl,'0777'],[mbl,'0999']] as const){
   const a=await quote(customer,'Branch A '+code,code),b=await quote(customer,'Branch B '+code,code);
   assert.equal(await adopt(b),await adopt(a));
  }
 }finally{await db.close();}
});
