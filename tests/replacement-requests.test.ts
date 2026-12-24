import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes} from 'node:crypto';
import request from 'supertest';
import {testDatabase} from './database.js';
import {materialStockFixture} from './material-stock-fixture.js';
import {signDispatch,receiveSigned} from './signed-dispatch-fixture.js';
import {createApp} from '../server/app.js';
import {readConfig} from '../server/config.js';
import {digest} from '../server/auth/crypto.js';
import {WarehouseAuthorityRepository,warehousePosition} from '../server/inventory/warehouse-ledger.js';
import {MaterialReplacementsRepository} from '../server/inventory/material-replacements.js';
import {MaterialStockRepository} from '../server/inventory/material-stock.js';
import {GatePassRepository} from '../server/inventory/gate-passes.js';
import {OperationsBoardRepository} from '../server/operations-board/repository.js';
import {ReplacementRequestsRepository} from '../server/replacements/repository.js';
import {replacementStage,timeBetween} from '../shared/replacement-requests.js';

const status=(code:number)=>(e:unknown)=>(e as {status?:number}).status===code;
test('stage follows the real records; warranty age is counted in whole months',()=>{
 const none={cancelled:false,kind:null,warranty:null,job:null};
 assert.equal(replacementStage(none),'check');assert.equal(replacementStage({...none,cancelled:true}),'cancelled');
 const w={sent:true,customerSigned:true,oldReturned:false,notReturned:false};
 assert.equal(replacementStage({...none,kind:'warranty'}),'send');
 assert.equal(replacementStage({...none,kind:'warranty',warranty:w}),'return');
 assert.equal(replacementStage({...none,kind:'warranty',warranty:{...w,oldReturned:true}}),'finished');
 assert.equal(replacementStage({...none,kind:'warranty',warranty:{...w,notReturned:true}}),'finished');
 assert.equal(replacementStage({...none,kind:'warranty',warranty:{...w,oldReturned:true,customerSigned:false}}),'return');
 assert.equal(replacementStage({...none,kind:'paid'}),'job');
 assert.equal(replacementStage({...none,kind:'paid',job:{completed:false,cancelled:true}}),'job');
 assert.equal(replacementStage({...none,kind:'paid',job:{completed:false,cancelled:false}}),'progress');
 assert.equal(replacementStage({...none,kind:'paid',job:{completed:true,cancelled:false}}),'finished');
 assert.equal(timeBetween('2024-01-31','2026-04-30'),'2 years 2 months');assert.equal(timeBetween('2026-12-01','2026-12-24'),'less than 1 month');assert.equal(timeBetween('2026-12-24','2026-12-01'),'');
});

test('a failed device at a finished site goes the warranty or the paid way without changing the finished site',async()=>{
 const db=await testDatabase();try{
  const itemId='CH-CBL-AC-16MM/4C-PK',f=await materialStockFixture(db.pool,itemId),repo=new ReplacementRequestsRepository(db.pool),board=new OperationsBoardRepository(db.pool);
  const add=async(role:string,name:string)=>{const id=randomUUID();await db.pool.query("INSERT INTO users(id,email,display_name,role,password_hash) VALUES($1,$2,$3,$4,'isolated')",[id,id+'@example.test',name,role]);return id;};
  const atif=await add('Coordinator','Coordinator'),head=await add('Operations','Head'),lead=await add('Operations','South lead'),accounts=await add('Accounts','Accounts'),boss=await add('Management','Management');
  await db.pool.query("INSERT INTO operations_board_access(user_id,kind,team,granted_by) VALUES($1,'head',NULL,$3),($2,'lead','south',$3)",[head,lead,boss]);
  await db.pool.query("INSERT INTO inventory_material_access(user_id,warehouse,capability,granted_by) VALUES($1,'Lahore warehouse','dispatcher',$2)",[f.reviewer,f.owner]);
  await new WarehouseAuthorityRepository(db.pool).command(f.owner,{warehouse:'Lahore warehouse',version:0,sourceSha256:f.stockSha,state:'active',reason:'Isolated reviewed source',requestKey:randomUUID()});
  // A committed original DO of 2 m for one site, without its own stock movement (only its record matters here).
  const oldDispatch=async(siteName:string)=>{const draft=randomUUID(),id=randomUUID(),lineKey=randomUUID(),siteId=randomUUID(),snapshot={kind:'fixed',parent:false,warehouse:'Lahore warehouse',sites:[{siteId,ipo:'CHP-345',siteName,installation:true,status:'Completed',items:[]}],lines:[{key:lineKey,itemId,unit:'m',description:'Old device',out:'2',sites:[siteId]}],transport:{issuedTo:'Engineer',driver:'Driver',vehicle:'TEST',driverIdentity:''}};
   await db.pool.query('INSERT INTO inventory_material_drafts(id,created_by) VALUES($1,$2)',[draft,f.reviewer]);
   await db.pool.query('INSERT INTO inventory_material_draft_versions(draft_id,version,snapshot,request_key,request_fingerprint,created_by) VALUES($1,1,$2,$3,$4,$5)',[draft,snapshot,randomUUID(),'a'.repeat(64),f.reviewer]);
   await db.pool.query("INSERT INTO inventory_material_dispatches(id,number,draft_id,draft_version,source_sha256,warehouse,snapshot,request_key,request_fingerprint,created_by) VALUES($1,$2,$3,1,$4,'Lahore warehouse',$5,$6,$7,$8)",[id,'FICTIONAL-'+id,draft,f.stockSha,snapshot,randomUUID(),'b'.repeat(64),f.reviewer]);
   await db.pool.query("INSERT INTO inventory_material_dispatch_lines(dispatch_id,line_key,source_sha256,ledger_key,item_id,unit,description,quantity) VALUES($1,$2,$3,$4,$5,'m','Old device','2')",[id,lineKey,f.stockSha,f.key,itemId]);return {id,lineKey};};
  const site=async(id:string,extra:object)=>{await db.pool.query('INSERT INTO operations_board_sites(id,created_by) VALUES($1,$2)',[id,boss]);await version(id,1,extra);};
  const version=(id:string,n:number,extra:object)=>db.pool.query("INSERT INTO operations_board_versions(site_id,version,snapshot,action,reason,request_key,created_by) VALUES($1,$2,$3,'Source imported','',$4,$5)",[id,n,{id,name:'Finished Branch',ipo:'CHP-345',customer:'UBL',stage:'completed',completed:true,installation:true,operationsTeam:'central',documents:[],qcJob:{date:'2025-03-10'},...extra},randomUUID(),boss]);
  await site('old',{});await site('busy',{name:'Busy Branch',stage:'delivered',completed:false,qcJob:undefined});
  const before=(await db.pool.query("SELECT count(*)::int n,md5(string_agg(snapshot::text,'')) h FROM operations_board_versions WHERE site_id='old'")).rows[0];
  // Only finished sites are offered, and only the right accounts can record one.
  assert.deepEqual((await repo.sites(atif)).sites.map(s=>[s.id,s.completedOn]),[['old','2025-03-10']]);
  const report=(extra={})=>({requestKey:randomUUID(),siteId:'old',device:'Inverter',quantity:1,fault:'Does not start',reportedOn:'2026-12-01',serial:'',photoIds:[],...extra});
  await assert.rejects(repo.report(atif,report({siteId:'busy'})),status(409));await assert.rejects(repo.report(lead,report()),status(403));await assert.rejects(repo.list(accounts),status(403));
  await assert.rejects(repo.report(atif,report({reportedOn:'2999-01-01'})),status(422));
  const first=report(),opened=await repo.report(atif,first);
  assert.equal(opened.request.stage,'check');assert.equal((await repo.report(atif,first)).request.id,opened.request.id);
  await assert.rejects(repo.report(atif,{...first,fault:'Something else'}),status(409));
  assert.equal((await repo.list(lead)).requests.length,0,'Another team does not see it');await assert.rejects(repo.detail(lead,opened.request.id),status(404));
  // Coordination, the Operations head or Management decides, with a photo.
  const decide=(version:number,kind:'warranty'|'paid',photoIds:string[]=[])=>({action:'decide' as const,requestKey:randomUUID(),version,kind,cause:'Internal failure',serial:'SN-1',photoIds});
  await assert.rejects(repo.step(lead,opened.request.id,decide(1,'warranty')),status(404));await assert.rejects(repo.step(f.reviewer,opened.request.id,decide(1,'warranty')),status(403));await assert.rejects(repo.step(head,opened.request.id,decide(1,'warranty')),status(422));
  const photo=await repo.upload(head,'old',{filename:'burnt.pdf',mediaType:'application/pdf',base64:Buffer.from('%PDF-1.7 photo').toString('base64')});
  await assert.rejects(repo.download(atif,photo.id),status(404),'An unsaved photo is private');
  const decided=await repo.step(head,opened.request.id,decide(1,'warranty',[photo.id]));
  assert.equal(decided.request.stage,'send');assert.equal((await repo.download(atif,photo.id)).content.toString(),'%PDF-1.7 photo');await assert.rejects(repo.download(lead,photo.id),status(404));
  await assert.rejects(repo.step(head,opened.request.id,decide(1,'paid')),status(409),'An old copy of the page cannot save');
  // Inventory: the case and its link are saved together, once.
  const cases=new MaterialReplacementsRepository(db.pool),original=await oldDispatch('Finished Branch'),caseInput={originalDispatchId:original.id,originalLineKey:original.lineKey,warehouse:'Lahore warehouse',quantity:'1',expectedOriginalReturnQuantity:null,originalSerial:null,reason:'Warranty',requestKey:randomUUID(),replacementRequestId:opened.request.id};
  await assert.rejects(cases.open(f.reviewer,{...caseInput,quantity:'2'}),status(422));
  const other=await oldDispatch('Another Branch');await assert.rejects(cases.open(f.reviewer,{...caseInput,originalDispatchId:other.id,originalLineKey:other.lineKey}),/Select the DO of that site/);
  assert.equal((await db.pool.query('SELECT count(*)::int n FROM inventory_material_replacement_cases')).rows[0].n,0,'A refused link leaves no case behind');
  const kase=await cases.open(f.reviewer,caseInput);assert.equal((await cases.open(f.reviewer,caseInput)).id,kase.id);
  await assert.rejects(cases.open(f.reviewer,{...caseInput,requestKey:randomUUID()}),status(409));
  await assert.rejects(repo.step(head,opened.request.id,decide(3,'paid')),status(409),'The decision is fixed once Inventory started');
  const out=await cases.issue(f.reviewer,{caseId:kase.id,caseVersion:1,requestKey:randomUUID(),sourceSha256:f.stockSha,authorityVersion:1,quantity:'1',ledgerRevision:0,replacementSerial:null,reason:'Replacement',transport:{issuedTo:'Engineer',driver:'Driver',vehicle:'TEST',driverIdentity:''}});
  assert.equal((await repo.detail(atif,opened.request.id)).request.stage,'send','Stock has not left before the signed copy');
  await signDispatch(db.pool,f.reviewer,'replacement-out',out.id);
  assert.equal((await warehousePosition(db.pool,f.stockSha,f.key))?.currentClosing,'6');
  assert.equal((await repo.detail(atif,opened.request.id)).request.stage,'return');
  const stock=new MaterialStockRepository(db.pool),file=(name:string)=>stock.uploadEvidence(f.reviewer,{warehouse:'Lahore warehouse',filename:name+'.pdf',mediaType:'application/pdf',base64:Buffer.from('%PDF-1.7 '+name).toString('base64')});
  await new GatePassRepository(db.pool).attach(f.reviewer,{kind:'replacement-out',documentId:out.id,copyKind:'signed-store',evidenceId:(await file('customer')).id,note:'Customer signed',requestKey:randomUUID()});
  assert.equal((await repo.detail(atif,opened.request.id)).request.warranty?.customerSigned,true);
  await receiveSigned(db.pool,cases,f.reviewer,{caseId:kase.id,caseVersion:2,requestKey:randomUUID(),warehouse:'Lahore warehouse',evidenceId:(await file('faulty')).id,quantity:'1',receivedItemId:itemId,receivedUnit:'m',receivedSerial:null,date:'2026-12-10',reason:'Old device'});
  assert.equal((await repo.detail(atif,opened.request.id)).request.stage,'finished');
  assert.equal((await warehousePosition(db.pool,f.stockSha,f.key))?.currentClosing,'6','The faulty device is not good stock');
  // Paid: the new job is linked, labelled, and finishes the request when it completes.
  const second=await repo.report(head,report({photoIds:[photo.id],device:'Battery'})),paid=await repo.step(boss,second.request.id,decide(1,'paid'));
  assert.equal(paid.request.stage,'job');assert.equal((await repo.jobs(atif,second.request.id)).jobs.length,0);
  await site('new-job',{ipo:'CHP-410',stage:'awaiting',completed:false,installation:false,qcJob:undefined,origin:{kind:'live-ipo-handoff',ipoId:randomUUID()}});
  assert.deepEqual((await repo.jobs(atif,second.request.id)).jobs.map(j=>j.ipo),['CHP-410']);
  const link={action:'link-job' as const,requestKey:randomUUID(),version:2,siteId:'new-job'};
  await assert.rejects(repo.step(atif,second.request.id,{...link,siteId:'busy'}),status(422));
  assert.equal((await repo.step(atif,second.request.id,link)).request.stage,'progress');
  assert.deepEqual((await board.sites(head)).sites.map((s:any)=>[s.id,s.replacementOf??null]).sort(),[['busy',null],['new-job','Replacement of CHP-345 · Finished Branch'],['old',null]]);
  await version('new-job',2,{ipo:'CHP-410',stage:'completed',installation:false,origin:{kind:'live-ipo-handoff'}});
  assert.equal((await repo.detail(atif,second.request.id)).request.stage,'finished');
  await assert.rejects(repo.step(atif,second.request.id,{action:'cancel',requestKey:randomUUID(),version:3,reason:'Late'}),status(409));
  // The Coordinator records and decides in one step; the fault is kept as the cause.
  await assert.rejects(repo.report(atif,report({kind:'warranty'})),status(422));
  const oneStep=report({kind:'warranty',serial:'SN-9',photoIds:[photo.id]}),direct=await repo.report(atif,oneStep);
  assert.deepEqual([direct.request.stage,direct.request.cause,direct.request.serial,direct.history.map(e=>e.action)],['send','Does not start','SN-9',['reported','decided']]);
  assert.equal((await repo.report(atif,oneStep)).request.id,direct.request.id);assert.equal((await repo.step(atif,direct.request.id,decide(2,'paid'))).request.stage,'job');
  // Recorded by mistake.
  const third=await repo.report(atif,report());assert.equal((await repo.step(atif,third.request.id,{action:'cancel',requestKey:randomUUID(),version:1,reason:'Wrong site'})).request.stage,'cancelled');
  assert.deepEqual((await db.pool.query("SELECT count(*)::int n,md5(string_agg(snapshot::text,'')) h FROM operations_board_versions WHERE site_id='old'")).rows[0],before);
  await assert.rejects(db.pool.query('DELETE FROM replacement_requests'));await assert.rejects(db.pool.query('UPDATE replacement_request_events SET version=9'));
  // Over HTTP: the Operations login reaches it, saving needs the page's own token, Accounts is refused.
  const origin='http://localhost:3000',app=createApp(db.pool,readConfig({NODE_ENV:'test',APP_ORIGIN:origin,DATABASE_URL:db.url,ADMIN_SETUP_TOKEN:'replacement-requests-setup-token-long'}));
  const login=async(id:string)=>{const token=randomBytes(32).toString('base64url'),csrf=randomUUID();await db.pool.query("INSERT INTO auth_sessions(token_hash,user_id,csrf_token,expires_at) VALUES($1,$2,$3,now()+interval '1 hour')",[digest(token),id,csrf]);return {cookie:'pz_session='+token,csrf};};
  const h=await login(head),a=await login(accounts);
  assert.equal((await request(app).get('/api/replacements').set('Cookie',h.cookie).expect(200)).body.requests.length,4);
  await request(app).get('/api/replacements').set('Cookie',a.cookie).expect(403);
  await request(app).post('/api/replacements').set('Origin',origin).set('Cookie',h.cookie).send(report()).expect(403);
  await request(app).post('/api/replacements').set('Origin',origin).set('Cookie',h.cookie).set('X-CSRF-Token',h.csrf).send(report()).expect(201);
 }finally{await db.close();}
});
