import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {testDatabase} from './database.js';
import {readWorkflowSite} from './operations-snapshot.js';
import {siteInvoiceTerms} from '../server/accounts/invoice-milestones.js';
import {invoiceRegister,recordInvoiceEntry,recordInvoiceSubmission} from '../server/accounts/invoice-entries.js';
import {deliveryOnlyDocumentsAtKarachi} from '../server/operations-board/batch-documents.js';
import {OperationsBoardRepository} from '../server/operations-board/repository.js';
import {batchSchema} from '../server/operations-board/schema.js';

// 1 Jan 2027, CHP-376 and CHP-377: delivery-only sales whose IPO says "invoice at installation completion" were
// delivered with a signed DO, but appeared in no Accounts invoice list and never left Batch planning.
const ipo=(invoiceTerms:string,more:object={})=>({input:{invoiceTerms},solutionId:'DIRECT-PRODUCT',...more});

test('only a delivery-only site stops waiting for an installation; C&I and every other term are unchanged',()=>{
 const only={installation:false,projectType:'delivery-only'},installed={installation:true,projectType:'ups'};
 for(const terms of ['completion','advance-received-balance-at-completion']){
  assert.equal(siteInvoiceTerms(only,ipo(terms)),'delivery');
  assert.equal(siteInvoiceTerms(installed,ipo(terms)),terms);
  assert.equal(siteInvoiceTerms({installation:null},ipo(terms)),terms,'scope not known');
  assert.equal(siteInvoiceTerms(only,ipo(terms,{cniProposalId:randomUUID()})),terms,'C&I cabinet');
 }
 for(const terms of ['delivery','delivery-and-completion','partial-delivery-and-completion'])assert.equal(siteInvoiceTerms(only,ipo(terms)),terms);
 assert.equal(siteInvoiceTerms(only,undefined),undefined);
});

test('a delivery-only site leaves its batch only when fully delivered and every signed DO arrived',()=>{
 const doc=(n:number,location:string)=>({id:'s:delivery-document:'+n,location});
 const site=(documents:object[],more:object={})=>({installation:false,stage:'delivered',completed:true,deliveries:documents.map((_,n)=>({documentId:'s:delivery-document:'+(n+1)})),documents,...more});
 const karachi='Received at Karachi office';
 assert.equal(deliveryOnlyDocumentsAtKarachi('s',site([doc(1,karachi)])),true);
 assert.equal(deliveryOnlyDocumentsAtKarachi('s',site([doc(1,'Submitted to Accounts')])),true);
 assert.equal(deliveryOnlyDocumentsAtKarachi('s',site([doc(1,'At site')])),false);
 assert.equal(deliveryOnlyDocumentsAtKarachi('s',site([doc(1,'Received at Lahore head office')])),false);
 assert.equal(deliveryOnlyDocumentsAtKarachi('s',site([doc(1,'Received at Lahore head office')]),new Set(['s:delivery-document:1'])),true,'Accounts confirmed it');
 assert.equal(deliveryOnlyDocumentsAtKarachi('s',site([doc(1,karachi),doc(2,'At site')])),false,'second DO still out');
 assert.equal(deliveryOnlyDocumentsAtKarachi('s',site([doc(1,karachi)],{stage:'awaiting',completed:false,partial:true})),false,'part delivered');
 assert.equal(deliveryOnlyDocumentsAtKarachi('s',site([doc(1,karachi)],{installation:true})),false,'installation site');
 assert.equal(deliveryOnlyDocumentsAtKarachi('s',{installation:false,stage:'delivered',completed:true}),false);
 assert.equal(deliveryOnlyDocumentsAtKarachi('s',undefined),false);
});

test('saved sites: signed delivery opens one invoice in Accounts and clears the batch stop; C&I stays as it was',async()=>{
 const db=await testDatabase();try{
  const admin=randomUUID(),accounts=randomUUID(),q=db.pool.query.bind(db.pool);
  for(const [id,role] of [[admin,'Admin'],[accounts,'Accounts']])await q('INSERT INTO users(id,email,display_name,role,password_hash) VALUES($1,$2,$3,$3,$4)',[id,id+'@example.test',role,'isolated']);
  const customer=(await q('SELECT id FROM customers ORDER BY id LIMIT 1')).rows[0].id,repo=new OperationsBoardRepository(db.pool);
  const saveIpo=async(number:string,snapshot:object)=>{const id=randomUUID(),po=randomUUID();
   await q("INSERT INTO customer_purchase_orders(id,customer_id,po_number,input,created_by) VALUES($1,$2,$3,'{}',$4)",[po,customer,'PO-'+number,admin]);
   await q('INSERT INTO internal_purchase_orders(id,customer_po_id,number,snapshot,fingerprint,request_key,created_by) VALUES($1,$2,$3,$4,$5,$6,$7)',[id,po,number,snapshot,'a'.repeat(64),randomUUID(),admin]);return id;};
  const ipos:Record<string,string>={direct:await saveIpo('T-1',ipo('completion')),unsigned:await saveIpo('T-2',ipo('completion')),cabinet:await saveIpo('T-3',ipo('completion',{cniProposalId:randomUUID()}))};
  const ids=Object.keys(ipos);
  await repo.importSource(admin,{sourceSha256:'e'.repeat(64),rows:ids.map(id=>({id,ipo:id,name:id,stage:'received',projectType:'delivery-only',installation:false,operationsTeam:'central'}))});
  const batch=await repo.saveBatch(admin,batchSchema.parse({version:0,requestKey:randomUUID(),team:'central',kind:'delivery',deliveryDate:'2026-12-20',vehicle:'V-1',driver:'D',stops:await Promise.all(ids.map(async(siteId,n)=>({siteId,siteVersion:(await readWorkflowSite(repo,admin,siteId)).version,order:n+1,plannedDate:'2026-12-20'})))}));
  const save=async(site:string,change:object)=>{const last=(await q('SELECT version,snapshot FROM operations_board_versions WHERE site_id=$1 ORDER BY version DESC LIMIT 1',[site])).rows[0];
   await q("INSERT INTO operations_board_versions(site_id,version,snapshot,action,reason,request_key,created_by) VALUES($1,$2,$3,'Fixture','Fixture',$4,$5)",[site,last.version+1,{...last.snapshot,origin:{ipoId:ipos[site]},...change},randomUUID(),admin]);return last.version+1;};
  const versions:Record<string,number>={};
  for(const site of ids){const file=randomUUID(),documentId=site+':delivery-document:1';
   if(site!=='unsigned')await q("INSERT INTO operations_board_files(id,site_id,filename,media_type,sha256,content,created_by) VALUES($1,$2,'do.pdf','application/pdf',encode(sha256($3::bytea),'hex'),$3,$4)",[file,site,Buffer.from(site),admin]);
   versions[site]=await save(site,{stage:'delivered',completed:true,partial:false,deliveryDate:'2026-12-21',deliveries:[{deliveryDate:'2026-12-21',signedDo:{id:file},documentId}],documents:[{id:documentId,label:'Delivery DO',location:site==='unsigned'?'At site':'Received at Karachi office',evidence:[],history:[]}]});}
  const queues=async()=>(await invoiceRegister(db.pool,accounts)).submissionQueues as Record<string,any[]>;
  const open=await queues();
  assert.deepEqual(open.deliveryOnly.map(r=>[r.key,r.milestone]),[['direct','delivery']],'no signed DO file and C&I stay closed');
  assert.deepEqual([...open.delivery,...open.completion],[]);
  const stops=Object.fromEntries((await repo.batches(admin)).batches.find(b=>b.id===batch.id)!.stops.map((s:any)=>[s.siteId,s.installationDocumentsAtKarachi]));
  assert.deepEqual(stops,{direct:true,unsigned:false,cabinet:false});
  // The opened invoice can be recorded and submitted, once.
  const key={sourceKind:'Operations' as const,siteKey:'direct',sourceVersion:versions.direct,milestone:'delivery' as const};
  await assert.rejects(recordInvoiceEntry(db.pool,accounts,{...key,milestone:'completion',ptReference:'27-90001',entryDate:'2026-12-22',notes:'',requestKey:randomUUID()}),/changed/);
  const entry=await recordInvoiceEntry(db.pool,accounts,{...key,ptReference:'27-90001',entryDate:'2026-12-22',notes:'',requestKey:randomUUID()});
  await recordInvoiceSubmission(db.pool,accounts,{...key,submissionDate:'2026-12-23',invoiceEntryId:entry.id,requestKey:randomUUID()});
  assert.equal((await queues()).deliveryOnly.length,0);
 }finally{await db.close();}
});
