import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {testDatabase} from './database.js';
import {giveSitesParentDo} from './site-delivery-do-fixture.js';
import {workflowSiteSchema,siteBucket,completeUpsJob,completeQcStage} from '../server/operations-board/workflow.js';
import {undoCompletion} from '../server/operations-board/undo-completion.js';
import {OperationsBoardRepository} from '../server/operations-board/repository.js';
import {commandSchema} from '../server/operations-board/schema.js';

const now='2026-12-17T08:00:00.000Z';
const file=(name:string,mediaType='application/pdf')=>({id:randomUUID(),name,mediaType});
const delivered=(projectType:'ups'|'solar-bess')=>workflowSiteSchema.parse({id:'site-'+projectType,ipo:'CHP-163 · 5/250',name:'I8 Blue Area',stage:'delivered',installation:true,projectType,deliveryDate:'2026-12-01'});
const completion=()=>({date:'2026-12-02',evidence:file('photo.png','image/png'),additionalEvidence:[],acknowledgement:file('ack.pdf'),variableSignoff:file('vso.pdf')});
const upsDone=()=>completeUpsJob(delivered('ups'),{...completion(),stagePictures:{mounting:[file('m.png','image/png')],electrical:[file('e.png','image/png')],testingTraining:[file('t.png','image/png')]},checks:{mounting:true,electrical:true,testingTraining:true,signoff:true}},now);

test('undo completion: a UPS job goes back to delivered, QC pending, without its completion documents or Accounts entry',()=>{
 const done=upsDone();
 assert.equal(siteBucket(done),'completed');
 const undone=undoCompletion(done,{name:'Sajid',reason:'Wrong documents uploaded'},now);
 assert.equal(siteBucket(undone),'delivered');assert.equal(undone.completed,false);assert.equal(undone.qcJob,undefined);
 assert.equal(undone.documents?.some(d=>d.id===done.id+':completion-documents'),false);
 assert.equal(undone.accounts.some(e=>e.id===done.id+':installation-complete'),false);
 assert.equal(undone.deliveryDate,'2026-12-01','delivery stays');
 assert.match(undone.history.at(-1)!.description,/Sajid undid the installation completion \(UPS job\)\. Reason: Wrong documents uploaded/);
 workflowSiteSchema.parse(undone);
 // QC can then record the job again with the right documents.
 assert.equal(siteBucket(completeUpsJob(undone,{...completion(),stagePictures:done.qcJob!.stagePictures,checks:{mounting:true,electrical:true,testingTraining:true,signoff:true}},now)),'completed');
});

test('undo completion: Solar/BESS removes only the final stage; earlier QC stages stay',()=>{
 let site=delivered('solar-bess');
 for(const stage of ['civil','electrical','testing','signoff'])site=completeQcStage(site,stage,completion(),now);
 assert.equal(siteBucket(site),'completed');
 const undone=undoCompletion(site,{name:'Sajid',reason:'Wrong sign-off'},now);
 assert.equal(siteBucket(undone),'delivered');assert.deepEqual(Object.keys(undone.qc??{}).sort(),['civil','electrical','testing']);
});

test('undo completion is refused when there is nothing QC recorded to undo, or Accounts already holds the documents',()=>{
 assert.throws(()=>undoCompletion(delivered('ups'),{name:'S',reason:'x'},now),/not recorded as completed/);
 const historical=workflowSiteSchema.parse({id:'old',ipo:'I',name:'Bankers Avenue',stage:'completed',completed:true,installation:true,projectType:'ups'});
 assert.throws(()=>undoCompletion(historical,{name:'S',reason:'x'},now),/nothing to undo/);
 const done=upsDone(),handed={...done,documents:done.documents!.map(d=>d.id===done.id+':completion-documents'?{...d,location:'Submitted to Accounts' as const}:d)};
 assert.throws(()=>undoCompletion(handed,{name:'S',reason:'x'},now),/Accounts already holds/);
 const delivery=workflowSiteSchema.parse({id:'d',ipo:'I',name:'D',stage:'delivered',installation:false,projectType:'delivery-only',completed:true});
 assert.throws(()=>undoCompletion(delivery,{name:'S',reason:'x'},now),/installation sites only/);
});

test('undo completion through the site screen: QC only, reason required, refused once Accounts acted',async()=>{
 const db=await testDatabase();try{
  const users:Record<string,string>={};
  for(const [name,role] of [['owner','Admin'],['head','Operations'],['lead','Operations'],['qc','Operations']]){const id=users[name]=randomUUID();await db.pool.query('INSERT INTO users(id,email,display_name,role,password_hash) VALUES($1,$2,$3,$4,$5)',[id,id+'@example.test',name,role,'isolated']);}
  for(const [name,kind,team] of [['head','head',null],['lead','lead','central'],['qc','qc','central']])await db.pool.query('INSERT INTO operations_board_access(user_id,kind,team,granted_by) VALUES($1,$2,$3,$4)',[users[name!],kind,team,users.owner]);
  const repo=new OperationsBoardRepository(db.pool);
  await repo.importSource(users.owner,{sourceSha256:'c'.repeat(64),rows:['blue','other'].map(id=>({id,ipo:'IPO-'+id,name:'Site '+id,stage:'received' as const,installation:true,projectType:'ups' as const,completed:false}))});
  await giveSitesParentDo(db.pool,users.owner,['blue','other']);
  const command=async(name:string,id:string,value:Record<string,unknown>)=>repo.command(users[name],id,commandSchema.parse({version:(await repo.site(users.owner,id)).version,requestKey:randomUUID(),...value}));
  const vendor=await repo.saveVendor(users.lead,{version:0,requestKey:randomUUID(),kind:'vendor',name:'Vendor',phone:'',roles:['electrical','delivery'],active:true,reason:''});
  const complete=async(id:string)=>{
   await command('head',id,{action:'assign-team',team:'central',warehouse:'Lahore warehouse'});
   await command('lead',id,{action:'plan',dispatchDate:'2026-01-01',assignments:{electrical:'pz-team',delivery:vendor.id}});
   const pdf=await repo.upload(users.qc,id,{filename:'signed.pdf',mediaType:'application/pdf',base64:Buffer.from('%PDF-1.7\nfixture '+id).toString('base64')});
   const photo=await repo.upload(users.qc,id,{filename:'photo.png',mediaType:'image/png',base64:Buffer.from([137,80,78,71,13,10,26,10,0]).toString('base64')});
   await command('qc',id,{action:'delivery',deliveryDate:'2026-01-02',signedDoId:pdf.id,materialPhotoId:photo.id});
   return command('qc',id,{action:'ups-job',date:'2026-01-03',evidenceIds:[photo.id],acknowledgementId:pdf.id,noVariableItemsUsed:true,stagePictureIds:{mounting:[photo.id],electrical:[photo.id],testingTraining:[photo.id]},checks:{mounting:true,electrical:true,testingTraining:true,signoff:true}});
  };
  assert.equal((await complete('blue')).completed,true);
  assert.throws(()=>commandSchema.parse({version:1,requestKey:randomUUID(),action:'undo-completion',reason:''}),/reason/);
  await assert.rejects(command('lead','blue',{action:'undo-completion',reason:'Wrong documents'}),/QC team/);
  const undone=await command('qc','blue',{action:'undo-completion',reason:'Wrong documents uploaded'});
  assert.equal(undone.completed,false);assert.equal(undone.qcJob,undefined);
  const event=(await db.pool.query("SELECT kind,audiences FROM operations_board_events WHERE site_id='blue' ORDER BY site_version DESC LIMIT 1")).rows[0];
  assert.equal(event.kind,'Installation completion undone');assert.deepEqual(event.audiences,['accounts','operations-head','management']);
  await assert.rejects(command('qc','blue',{action:'undo-completion',reason:'Again'}),/not recorded as completed/);

  await complete('other');
  await db.pool.query('INSERT INTO accounts_original_receipts(id,site_id,item_key,document_id,document_type,received_on,site_version,snapshot,request,request_key,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',[randomUUID(),'other','other:completion-documents:Customer acknowledgment','other:completion-documents','Customer acknowledgment','2026-01-05',1,{},{},randomUUID(),users.owner]);
  await db.pool.query("INSERT INTO accounts_invoice_entries(id,source_kind,site_key,source_version,milestone,pt_reference,entry_date,notes,snapshot,request,request_key,created_by) VALUES($1,'Operations','other',1,'completion','27-1','2026-01-06','',$2,$3,$4,$5)",[randomUUID(),{},{},randomUUID(),users.owner]);
  await assert.rejects(command('head','other',{action:'undo-completion',reason:'Wrong documents'}),/confirmed receipt of the completion originals; Accounts has recorded a completion invoice/);
  assert.equal((await repo.site(users.owner,'other')).completed,true,'nothing changed');
 }finally{await db.close();}
});
