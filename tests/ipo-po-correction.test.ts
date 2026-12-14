import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {testDatabase} from './database.js';
import {ProjectWorkflowRepository} from '../server/project-workflow/repository.js';
import {ipoCustomerPos} from '../server/accounts/ipo-customer-po.js';
import {computeSupply} from '../server/procurement/supply.js';
import {correctedPoNumber} from '../server/orders/corrected-po.js';

const pdf=(text:string)=>Buffer.from('%PDF-1.4 '+text).toString('base64');
const digest=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex');

// User request, 14 Dec 2026: after a Management "IPO site identity correction" of the bank PO,
// the department list, Accounts' customer PO and Procurement supply show the corrected PO.
test('corrected bank PO is read only from a valid Management correction note',()=>{
 const ipoSnapshot={siteCode:'1391',siteName:'Branch',input:{poNumber:'PO-A',orderNumber:'262/250'}};
 const note=(over:any={})=>({id:'d',role:'Management',savedPoReference:'PO-A',ipoSnapshot,snapshot:{ipoId:'ipo',originalFingerprint:digest(ipoSnapshot),previousSiteCode:'1391',siteCode:'1391',previousPoNumber:'PO-A',previousSavedPoReference:'PO-A',poNumber:'PO-B'},...over});
 assert.equal(correctedPoNumber(note()),'PO-B');
 assert.equal(correctedPoNumber(null),null);
 assert.equal(correctedPoNumber(note({role:'Coordinator'})),null,'only Admin or Management notes count');
 assert.equal(correctedPoNumber(note({savedPoReference:'PO-X'})),null,'the saved customer PO must still be the one the note replaced');
 assert.equal(correctedPoNumber(note({snapshot:{...note().snapshot,originalFingerprint:'stale'}})),null,'a note for a different IPO version is ignored');
 const siteCodeOnly=note();delete (siteCodeOnly.snapshot as any).poNumber;
 assert.equal(correctedPoNumber(siteCodeOnly),null,'a site code correction leaves the PO alone');
});

test('department list, Accounts customer PO and Procurement supply show the corrected PO',async()=>{
 const previous=process.env.ENABLE_DEFERRED_UPS_WORKFLOW;process.env.ENABLE_DEFERRED_UPS_WORKFLOW='true';
 const db=await testDatabase();
 try{
  const atif=randomUUID(),owner=randomUUID();
  await db.pool.query("INSERT INTO users(id,email,display_name,role,password_hash) VALUES($1,$2,'Coordinator PO correction test','Coordinator','isolated-only'),($3,$4,'Management PO correction test','Management','isolated-only')",[atif,atif+'@test.invalid',owner,owner+'@test.invalid']);
  const repo=new ProjectWorkflowRepository(db.pool);
  const f=(await db.pool.query("SELECT * FROM project_framework_current WHERE configuration_key='UBL-UPS-6-10'")).rows[0];
  const probe=await repo.create(atif,{requestKey:randomUUID(),customerId:f.customer_id,siteName:'probe',siteCode:'POC-PROBE',route:'direct-framework',frameworkId:f.id,notes:'probe for comparison basis'});
  const actual=(await db.pool.query('SELECT data FROM project_workflow_records WHERE id=$1',[probe.id])).rows[0].data.basis.comparison;
  const record=await repo.create(atif,{requestKey:randomUUID(),customerId:f.customer_id,siteName:'PO correction branch',siteCode:'POC-1',route:'direct-framework',frameworkId:f.id,notes:'Isolated PO correction test'});
  const file=await repo.attach(atif,record.id,{kind:'PO / confirmation',filename:'po.pdf',mime:'application/pdf',base64:pdf('customer PO')});
  const detail=await repo.detail(atif,record.id);
  await repo.action(atif,record.id,{version:detail.record.version,requestKey:randomUUID(),action:'receipt',input:{reference:'UBL-PO-OLD',date:'2026-11-27',evidenceId:file.id,basisType:'framework',frameworkId:f.id,ipoNumber:'CHP-POC-1',confirmationType:'Customer PO',saleDetails:{orderNumber:'',invoiceCompany:'PZES (PVT Ltd)',salesPerson:'Waqas ul Haq',evidenceNotes:'Customer PO received'},reviewed:true,notes:'Customer confirmed the branch',actual}});
  const ipo=(await db.pool.query('SELECT i.id,i.snapshot,p.po_number FROM internal_purchase_orders i JOIN customer_purchase_orders p ON p.id=i.customer_po_id WHERE i.number=$1',['CHP-POC-1'])).rows[0];
  assert.equal(ipo.snapshot.input.poNumber,'UBL-PO-OLD');

  const listPo=async()=>(await repo.list(atif,'coordination','mine')).records.find((r:any)=>r.id===record.id)?.data?.sharedPoReference;
  const detailPo=async()=>(await repo.detail(atif,record.id)).record.data.sharedPoReference;
  const accountsPo=async()=>(await ipoCustomerPos(db.pool,[ipo.id])).get(ipo.id)?.reference;
  const supplyPo=async()=>{const c=await db.pool.connect();try{return (await computeSupply(db.pool,c)).receivedPOs.find(p=>p.ipoNumber==='CHP-POC-1')?.poNumber;}finally{c.release();}};
  const all=async()=>[await listPo(),await detailPo(),await accountsPo(),await supplyPo()];

  // Before any correction every screen shows the PO saved at Confirm Sale.
  assert.deepEqual(await all(),['UBL-PO-OLD','UBL-PO-OLD','UBL-PO-OLD','UBL-PO-OLD']);

  const r=(await db.pool.query('SELECT * FROM project_workflow_records WHERE id=$1',[record.id])).rows[0];
  const note=async(by:string,fingerprint:string)=>{const c=await db.pool.connect();try{await repo.document(c,r,by,'IPO site identity correction',{ipoId:ipo.id,originalFingerprint:fingerprint,previousSiteCode:ipo.snapshot.siteCode,siteCode:ipo.snapshot.siteCode,previousPoNumber:'UBL-PO-OLD',previousSavedPoReference:ipo.po_number,poNumber:'UBL-PO-NEW',reason:'Bank swapped the PO numbers'});}finally{c.release();}};

  // A note that does not match the issued IPO is ignored; the screens keep working.
  await note(owner,'stale');
  assert.deepEqual(await all(),['UBL-PO-OLD','UBL-PO-OLD','UBL-PO-OLD','UBL-PO-OLD']);

  await note(owner,digest(ipo.snapshot));
  assert.deepEqual(await all(),['UBL-PO-NEW','UBL-PO-NEW','UBL-PO-NEW','UBL-PO-NEW']);
  const after=(await db.pool.query('SELECT snapshot FROM internal_purchase_orders WHERE id=$1',[ipo.id])).rows[0].snapshot;
  assert.equal(after.input.poNumber,'UBL-PO-OLD','the issued IPO itself never changes');
 }finally{
  await db.close();
  if(previous===undefined)delete process.env.ENABLE_DEFERRED_UPS_WORKFLOW;else process.env.ENABLE_DEFERRED_UPS_WORKFLOW=previous;
 }
});
