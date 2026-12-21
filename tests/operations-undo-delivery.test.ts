import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {testDatabase} from './database.js';
import {giveSitesParentDo} from './site-delivery-do-fixture.js';
import {workflowSiteSchema,siteBucket,confirmDelivery,completeUpsJob} from '../server/operations-board/workflow.js';
import {undoDelivery} from '../server/operations-board/undo-delivery.js';
import {OperationsBoardRepository} from '../server/operations-board/repository.js';
import {commandSchema} from '../server/operations-board/schema.js';

// User request, 18 Dec 2026: Sajid recorded Margala's signed DO and photos on I8 Blue Area (CHP-163 · 5/250), which
// has no DO of its own. Undo delivery takes the latest delivery back; files and earlier versions stay as history.
const now='2026-12-18T08:00:00.000Z';
const file=(name:string,mediaType='application/pdf')=>({id:randomUUID(),name,mediaType});
const awaiting=(extra:Record<string,unknown>={})=>workflowSiteSchema.parse({id:'blue',ipo:'CHP-163 · 5/250',name:'I8 Blue Area',stage:'awaiting',installation:true,projectType:'ups',dispatchDate:'2026-07-20',...extra});
const deliver=(site:ReturnType<typeof awaiting>,date:string,partial=false,extra:Record<string,unknown>={})=>confirmDelivery(site,{deliveryDate:date,signedDo:file('margala-do.jpg','image/jpeg'),materialPhoto:file('margala-photo.jpg','image/jpeg'),partial,...extra} as any,now);

test('undo delivery: the site goes back to awaiting delivery without the delivery document or Accounts entry',()=>{
 const before=awaiting(),done=deliver(before,'2026-07-25');
 assert.equal(siteBucket(done),'delivered');
 const undone=undoDelivery(done,{name:'Moaz',reason:'Margala documents uploaded on the wrong site'},now);
 assert.equal(undone.stage,'awaiting');assert.equal(undone.completed,false);assert.deepEqual(undone.deliveries,[]);
 for(const key of ['deliveryDate','signedDo','materialPhoto','partial','deliveryRecordedAt'])assert.equal((undone as any)[key],undefined,key);
 assert.equal(undone.documents?.some(d=>d.id==='blue:delivery-document:1'),false);
 assert.equal(undone.accounts.some(e=>e.id==='blue:delivery:1'),false);
 assert.equal(undone.dispatchDate,'2026-07-20','the dispatch plan stays');
 assert.match(undone.history.at(-1)!.description,/Moaz undid the delivery of 2026-07-25 \(signed DO margala-do\.jpg\)\. Reason: Margala documents uploaded on the wrong site/);
 workflowSiteSchema.parse(undone);
 // The right delivery can then be recorded again.
 assert.equal(siteBucket(deliver(undone,'2026-07-26')),'delivered');
});

test('undo delivery: an earlier partial delivery stays; a delivery-only site is no longer complete; a batch site returns to its batch',()=>{
 const partial=deliver(awaiting(),'2026-07-20',true),both=deliver(partial,'2026-07-25');
 const undone=undoDelivery(both,{name:'Moaz',reason:'Wrong final DO'},now);
 assert.equal(undone.stage,'awaiting');assert.equal(undone.deliveries?.length,1);assert.equal(undone.deliveryDate,'2026-07-20');assert.equal(undone.partial,true);
 assert.equal((undone.signedDo as {id?:string}|undefined)?.id,partial.deliveries![0].signedDo.id);
 assert.ok(undone.documents?.some(d=>d.id==='blue:delivery-document:1'));assert.equal(undone.documents?.some(d=>d.id==='blue:delivery-document:2'),false);
 const deliveryOnly=deliver(awaiting({installation:false,projectType:'delivery-only'}),'2026-07-25');
 assert.equal(deliveryOnly.completed,true);assert.equal(undoDelivery(deliveryOnly,{name:'M',reason:'x'},now).completed,false);
 const batch={id:'b1',kind:'delivery',deliveryDate:'2026-07-25',stops:[{siteId:'blue',kind:'delivery',plannedDate:'2026-07-25',start:'09:00',end:'17:00'}]};
 const batched=deliver(awaiting({stage:'received',dispatchDate:undefined,operationsTeam:'central',planningBatches:[{...batch,team:'central'}]}),'2026-07-25');
 assert.equal(undoDelivery(batched,{name:'M',reason:'x'},now).stage,'received');
});

test('undo delivery is refused with no delivery, after QC, for an Inventory DO delivery, or once its documents moved',()=>{
 assert.throws(()=>undoDelivery(awaiting(),{name:'M',reason:'x'},now),/no recorded delivery/);
 const done=deliver(awaiting(),'2026-07-25');
 const qc=completeUpsJob(done,{date:'2026-07-26',evidence:file('p.png','image/png'),additionalEvidence:[],acknowledgement:file('a.pdf'),noVariableItemsUsed:true,stagePictures:{mounting:[file('m.png','image/png')],electrical:[file('e.png','image/png')],testingTraining:[file('t.png','image/png')]},checks:{mounting:true,electrical:true,testingTraining:true,signoff:true}} as any,now);
 assert.throws(()=>undoDelivery(qc,{name:'M',reason:'x'},now),/Undo the completion first/);
 assert.throws(()=>undoDelivery(deliver(awaiting(),'2026-07-25',false,{dispatchId:randomUUID()}),{name:'M',reason:'x'},now),/linked to a DO from Inventory/);
 const moved={...done,documents:done.documents!.map(d=>({...d,location:'Received at Karachi office' as const}))};
 assert.throws(()=>undoDelivery(moved,{name:'M',reason:'x'},now),/already been moved \(Received at Karachi office\)/);
});

test('undo delivery: a location change only to "Location not recorded" or "At site" is not a move (user, 21 Dec 2026)',()=>{
 const done=deliver(awaiting(),'2026-07-25');
 const step=(location:string)=>({location,date:'2026-08-01',tracking:'',carrier:''});
 const unknown={...done,documents:done.documents!.map(d=>({...d,location:'Location not recorded' as const,history:[step('Location not recorded')]}))};
 assert.equal(undoDelivery(unknown,{name:'M',reason:'Other site documents attached'},now).stage,'awaiting');
 const backAtSite={...done,documents:done.documents!.map(d=>({...d,history:[step('At site')]}))};
 assert.equal(undoDelivery(backAtSite,{name:'M',reason:'x'},now).stage,'awaiting');
 // Papers that once went to an office stay blocked, even if their location now reads "At site".
 const returned={...done,documents:done.documents!.map(d=>({...d,history:[step('TCS to Karachi office'),step('At site')]}))};
 assert.throws(()=>undoDelivery(returned,{name:'M',reason:'x'},now),/already been moved/);
});

test('undo delivery through the site screen: Moaz or Management only, reason required, refused once Accounts invoiced',async()=>{
 const db=await testDatabase();try{
  const users:Record<string,string>={};
  for(const [name,role] of [['owner','Admin'],['head','Operations'],['lead','Operations'],['qc','Operations']]){const id=users[name]=randomUUID();await db.pool.query('INSERT INTO users(id,email,display_name,role,password_hash) VALUES($1,$2,$3,$4,$5)',[id,id+'@example.test',name,role,'isolated']);}
  for(const [name,kind,team] of [['head','head',null],['lead','lead','central'],['qc','qc','central']])await db.pool.query('INSERT INTO operations_board_access(user_id,kind,team,granted_by) VALUES($1,$2,$3,$4)',[users[name!],kind,team,users.owner]);
  const repo=new OperationsBoardRepository(db.pool);
  await repo.importSource(users.owner,{sourceSha256:'e'.repeat(64),rows:['blue','other','nodo'].map(id=>({id,ipo:'IPO-'+id,name:'Site '+id,stage:'received' as const,installation:true,projectType:'ups' as const,completed:false}))});
  await giveSitesParentDo(db.pool,users.owner,['blue','other']);
  const command=async(name:string,id:string,value:Record<string,unknown>)=>repo.command(users[name],id,commandSchema.parse({version:(await repo.site(users.owner,id)).version,requestKey:randomUUID(),...value}));
  const vendor=await repo.saveVendor(users.lead,{version:0,requestKey:randomUUID(),kind:'vendor',name:'Vendor',phone:'',roles:['electrical','delivery'],active:true,reason:''});
  const deliverSite=async(id:string)=>{
   await command('head',id,{action:'assign-team',team:'central',warehouse:'Lahore warehouse'});
   await command('lead',id,{action:'plan',dispatchDate:'2026-01-01',assignments:{electrical:'pz-team',delivery:vendor.id}});
   const pdf=await repo.upload(users.qc,id,{filename:'margala-do.pdf',mediaType:'application/pdf',base64:Buffer.from('%PDF-1.7\nfixture '+id).toString('base64')});
   const photo=await repo.upload(users.qc,id,{filename:'photo.png',mediaType:'image/png',base64:Buffer.from([137,80,78,71,13,10,26,10,0]).toString('base64')});
   return {site:await command('qc',id,{action:'delivery',deliveryDate:'2026-01-02',signedDoId:pdf.id,materialPhotoId:photo.id}),pdf,photo};
  };
  const {pdf,photo}=await deliverSite('blue');
  assert.throws(()=>commandSchema.parse({version:1,requestKey:randomUUID(),action:'undo-delivery',reason:''}),/reason/);
  for(const who of ['lead','qc'])await assert.rejects(command(who,'blue',{action:'undo-delivery',reason:'Wrong site'}),/Operations head or Management/);
  const undone=await command('head','blue',{action:'undo-delivery',reason:'Margala documents uploaded on the wrong site'});
  assert.equal(undone.stage,'awaiting');assert.deepEqual(undone.deliveries,[]);assert.equal(undone.signedDo,undefined);
  const event=(await db.pool.query("SELECT kind,audiences FROM operations_board_events WHERE site_id='blue' ORDER BY site_version DESC LIMIT 1")).rows[0];
  assert.equal(event.kind,'Delivery undone');assert.deepEqual(event.audiences,['accounts','operations-head','management']);
  await assert.rejects(command('head','blue',{action:'undo-delivery',reason:'Again'}),/no recorded delivery/);
  // The right delivery can be recorded again; the earlier files stay available on the site.
  assert.equal((await command('qc','blue',{action:'delivery',deliveryDate:'2026-01-03',signedDoId:pdf.id,materialPhotoId:photo.id})).stage,'delivered');

  await deliverSite('other');
  await db.pool.query("INSERT INTO accounts_invoice_entries(id,source_kind,site_key,source_version,milestone,pt_reference,entry_date,notes,snapshot,request,request_key,created_by) VALUES($1,'Operations','other',1,'delivery','27-1','2026-01-06','',$2,$3,$4,$5)",[randomUUID(),{},{},randomUUID(),users.owner]);
  await assert.rejects(command('head','other',{action:'undo-delivery',reason:'Wrong site'}),/Accounts has recorded a delivery invoice/);
  assert.equal((await repo.site(users.owner,'other')).stage,'delivered','nothing changed');
 }finally{await db.close();}
});
