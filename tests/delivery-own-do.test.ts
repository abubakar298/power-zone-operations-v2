import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {testDatabase} from './database.js';
import {giveSitesParentDo} from './site-delivery-do-fixture.js';
import {OperationsBoardRepository} from '../server/operations-board/repository.js';
import {commandSchema} from '../server/operations-board/schema.js';
import {siteReference} from '../server/inventory/dispatch-document-status.js';
import {groupDispatchDocumentSites,type DispatchDocumentRow} from '../shared/dispatch-document-status.js';

test('Inventory DO rows show the order, PO and where Operations recorded the delivery',()=>{
 const doSite={siteId:'ipo-278',siteName:'Gari Pani',ipo:'CHP-163'};
 const board={ipo:'CHP-163 · 278/250',name:'Gari Pani, Muzaffarabad Region',customerPo:'POF262716723',deliveries:[{dispatchId:'do-1',deliveryDate:'2026-12-06'},{dispatchId:'do-2',deliveryDate:'2026-12-09'}]};
 assert.deepEqual(siteReference(doSite,board,'do-1'),{ipo:'CHP-163 · 278/250',po:'POF262716723',deliveryRecorded:{dates:['2026-12-06'],site:'Gari Pani, Muzaffarabad Region · CHP-163 · 278/250'}});
 assert.deepEqual(siteReference(doSite,{...board,deliveries:[]},'do-1'),{ipo:'CHP-163 · 278/250',po:'POF262716723'},'No delivery recorded against this DO yet.');
 assert.deepEqual(siteReference({...doSite,orderNumber:'278/250'},undefined,'do-1'),{ipo:'CHP-163 · 278/250'},'Without an Operations site the DO keeps its own IPO and order.');
 assert.deepEqual(siteReference(doSite,{ipo:'CHP-999 · 1/2'},'do-1'),{ipo:'CHP-163'},'A board label for another IPO is never shown.');
 const row={id:'do-1',number:'CPZ-DO-1',draftId:'d',warehouse:'Lahore warehouse',createdAt:'2026-12-05T00:00:00Z',parent:false,status:'awaiting',reconciliationStatus:'open',
  sites:[{siteId:'ipo-278',registeredSiteId:'live-ipo:278',name:'Gari Pani',customer:'UBL',...siteReference(doSite,board,'do-1'),documents:[]}]} as unknown as DispatchDocumentRow;
 const [site]=groupDispatchDocumentSites([row]);
 assert.equal(site.ipo,'CHP-163 · 278/250');assert.equal(site.po,'POF262716723');
});

test('a new delivery is recorded only when the site has its own DO from Inventory',async()=>{
 const db=await testDatabase();try{
  const owner=randomUUID(),qc=randomUUID();
  for(const [id,role] of [[owner,'Admin'],[qc,'Operations']])await db.pool.query('INSERT INTO users(id,email,display_name,role,password_hash) VALUES($1,$2,$3,$4,$5)',[id,id+'@example.test',role,role,'isolated']);
  await db.pool.query("INSERT INTO operations_board_access(user_id,kind,team,granted_by) VALUES($1,'qc','central',$2)",[qc,owner]);
  const repo=new OperationsBoardRepository(db.pool);
  await repo.importSource(owner,{sourceSha256:'b'.repeat(64),rows:['real','duplicate'].map(id=>({id,ipo:'CHP-163 · '+id,name:'Gari Pani',stage:'awaiting' as const,installation:true,projectType:'ups' as const,operationsTeam:'central' as const,dispatchDate:'2026-12-05'}))});
  const files=async(id:string)=>({signedDoId:(await repo.upload(qc,id,{filename:'do.jpeg',mediaType:'image/jpeg',base64:Buffer.from([255,216,255,0]).toString('base64')})).id,
   materialPhotoId:(await repo.upload(qc,id,{filename:'photo.png',mediaType:'image/png',base64:Buffer.from([137,80,78,71,13,10,26,10,1]).toString('base64')})).id});
  const deliver=async(id:string)=>repo.command(qc,id,commandSchema.parse({action:'delivery',version:(await repo.site(owner,id)).version,requestKey:randomUUID(),deliveryDate:'2026-12-06',...await files(id)}));
  // Only the real site has a DO from Inventory.
  await giveSitesParentDo(db.pool,owner,['real']);
  await assert.rejects(deliver('duplicate'),/Inventory has not issued a DO for this site/);
  assert.equal((await repo.site(owner,'duplicate')).stage,'awaiting','Nothing is saved on the refused site.');
  assert.deepEqual((await repo.deliveryDispatches(qc,'duplicate')).ownDocument,false);
  assert.deepEqual((await repo.deliveryDispatches(qc,'real')).ownDocument,true);
  const delivered=await deliver('real');
  assert.equal(delivered.stage,'delivered');
 }finally{await db.close();}
});
