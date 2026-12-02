import {directMaterialDatabase} from './direct-material-database.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {testDatabase} from './database.js';
import {materialStockFixture} from './material-stock-fixture.js';
import {approvedMaterialIpo,materialInstallationFixture,materialBoardFixture} from './approved-material-ipo-fixture.js';
import {createDashboardSamples} from '../server/coordinator/samples.js';
import {OperationsRepository} from '../server/operations/repository.js';
import {SiteWorkflowRepository} from '../server/site-workflow/repository.js';
import {MaterialDraftRepository} from '../server/inventory/material-drafts.js';
import {SiteMaterialPlanRepository} from '../server/inventory/site-material-plans.js';
import {MaterialStockRepository} from '../server/inventory/material-stock.js';
import {WarehouseAuthorityRepository} from '../server/inventory/warehouse-ledger.js';
import {issuedDispatchPrintModel} from '../server/inventory/material-document-model.js';
import {deliveryOrderPdf} from '../server/inventory/material-document-pdf.js';
import {temporaryDocumentPdf} from '../server/inventory/temporary-document-pdf.js';
import {checkMaterialSourceLink} from '../server/inventory/source-link-policy.js';
import {signDispatch} from './signed-dispatch-fixture.js';

const temporaryOgp=(party:string)=>({requestKey:randomUUID(),id:'',version:0,type:'OGP' as const,date:'2026-11-28',warehouse:'Lahore warehouse',party,sourceReference:'Fictional temporary delivery',actualReference:'',notes:'',detailsConfirmed:false,lines:[{itemId:'CH-BAT-HV-05 KW',description:'HV battery',quantity:'1',unit:'Nos',remarks:''}]});

test('temporary DO rule: delivered stays pending only with an open, unreplaced temporary DO',()=>{
 const site={id:'live-ipo:x',ipo:'SIM-IPO-1',name:'Simulation site',customerPo:'PO-1',stage:'delivered'};
 const ipo=[{id:'x',number:'SIM-IPO-1',orderNumber:'',poNumber:'PO-1',siteName:'Simulation site'}];
 assert.equal(checkMaterialSourceLink(site,ipo).status,'not-pending','Delivered without a temporary DO stays blocked.');
 assert.equal(checkMaterialSourceLink(site,ipo,'temporary-do').status,'eligible');
 for(const closed of [{completed:true},{stage:'completed'},{cancelled:true},{archived:true},{superseded:true},{sample:true},{transferred:true}])
  assert.equal(checkMaterialSourceLink({...site,...closed},ipo,'temporary-do').status,'not-pending',JSON.stringify(closed));
});

// The CHP-370 pattern (fictional records): a linked-IPO site, installation=true, a temporary DO
// first, then Operations marks the board delivered before any proper DO exists.
test('a site delivered on a temporary DO takes its proper DO, which replaces the temporary DO once and is the only stock OUT',async()=>{
 const db=await (process.env.TEST_DIRECT_PGLITE==='true'?directMaterialDatabase():testDatabase());try{
  const f=await materialStockFixture(db.pool,'CH-CBL-AC-16MM/4C-PK',{canonicalIds:2},[{itemId:'CH-BAT-HV-05 KW',warehouse:'Lahore warehouse',unit:'Nos',description:'HV battery',opening:10,in:0,out:0,closing:10,openingStatus:'Reviewed source',review:''}]),coord=randomUUID(),opsUser=randomUUID(),keeper=randomUUID();
  for(const [id,role] of [[coord,'Coordinator'],[opsUser,'Operations'],[keeper,'Inventory']])await db.pool.query('INSERT INTO users(id,email,display_name,role,password_hash) VALUES($1,$2,$3,$4,$5)',[id,id+'@temporary-do.example.test',role,role,'isolated']);
  await db.pool.query("INSERT INTO inventory_material_access(user_id,warehouse,capability,granted_by) VALUES($1,'Lahore warehouse','dispatcher',$3),($2,'Lahore warehouse','storekeeper',$3)",[f.reviewer,keeper,f.owner]);
  const samples=await createDashboardSamples(db.pool,coord,f.owner),source=await approvedMaterialIpo(db.pool,coord,f.owner,samples.find((r:any)=>r.ipoId)!.ipoId),ops=new OperationsRepository(db.pool);
  const issuance=await ops.issue(coord,{ipoId:source.ipoId,notes:'Disposable temporary DO test',requestKey:randomUUID()}),delivery=await ops.planDelivery(opsUser,issuance.id,{version:0,requestKey:randomUUID(),details:{deliveryAddress:'Test site',siteContact:'Test',sitePhone:'0300',deliveryDate:'2026-11-28',deliveryTime:'',instructions:''}});
  await ops.sendToStore(opsUser,issuance.id,delivery.id,randomUUID());await new SiteWorkflowRepository(db.pool).list(opsUser);await db.pool.query("UPDATE site_workflow SET scope='installation' WHERE issuance_id=$1",[issuance.id]);await materialInstallationFixture(db.pool,source.ipoId,f.owner);
  const drafts=new MaterialDraftRepository(db.pool),plans=new SiteMaterialPlanRepository(db.pool),stock=new MaterialStockRepository(db.pool);
  const basis=(await drafts.intake(f.reviewer)).sources.find(s=>s.siteId===source.ipoId)!;
  assert.equal(basis.sourceKind,'linked-ipo');assert.equal(basis.registeredSiteId,'live-ipo:'+source.ipoId);

  // Inventory sends the material on a temporary OGP; it posts no stock.
  const movements=async()=>Number((await db.pool.query('SELECT count(*) n FROM inventory_warehouse_operational_movements')).rows[0].n);
  const before=await movements(),temporary=await drafts.saveTemporaryDocument(keeper,temporaryOgp('Simulation site'));
  assert.equal(await movements(),before,'A temporary document posts no stock.');
  // Operations then marks the site delivered. No proper DO exists.
  await materialBoardFixture(db.pool,source.ipoId,f.owner,{stage:'delivered'});
  const plan=(requestKey=randomUUID())=>({version:0,requestKey,source:{sourceKind:basis.sourceKind,basisId:basis.basisId,basisVersion:1 as const,siteId:basis.siteId},warehouse:'Lahore warehouse',transport:{issuedTo:'Test custodian',vehicle:'TEST',driver:'Test driver',driverIdentity:''},fixedLines:[{key:randomUUID(),itemId:'CH-BAT-HV-05 KW',description:'HV battery',unit:'Nos',out:'1',sites:[basis.siteId],fixedGroup:'bess' as const}],variableLines:[{key:randomUUID(),itemId:'CH-CBL-AC-16MM/4C-PK',description:'Cable',unit:'m',out:'2',sites:[basis.siteId],section:'customer' as const}],variableSupply:'single-site' as const});
  // Before the rule: the proper DO cannot be saved.
  assert.equal((await drafts.intake(f.reviewer)).sources.some(s=>s.siteId===source.ipoId),false);
  await assert.rejects(plans.save(f.reviewer,plan()),/no longer pending/);

  // Inventory links the temporary DO to the site. Storekeepers cannot; other documents cannot.
  const candidates=await drafts.temporaryDoCandidates(f.reviewer,temporary.id);
  const candidate=candidates.sites.find(s=>s.siteId===source.ipoId)!;assert.ok(candidate,'The delivered site is offered for the temporary DO.');
  await assert.rejects(drafts.linkTemporaryDo(keeper,temporary.id,{requestKey:randomUUID(),sourceKind:candidate.sourceKind,basisId:candidate.basisId,siteId:candidate.siteId}),/not assigned/);
  const inward=await drafts.saveTemporaryDocument(keeper,{...temporaryOgp('Supplier'),type:'IGP'});
  await assert.rejects(drafts.linkTemporaryDo(f.reviewer,inward.id,{requestKey:randomUUID(),sourceKind:candidate.sourceKind,basisId:candidate.basisId,siteId:candidate.siteId}),/Only a temporary OGP/);
  const linkKey=randomUUID(),linkInput={requestKey:linkKey,sourceKind:candidate.sourceKind,basisId:candidate.basisId,siteId:candidate.siteId};
  const linked=await drafts.linkTemporaryDo(f.reviewer,temporary.id,linkInput);
  assert.equal(linked.doLink?.ipoId,source.ipoId);assert.equal(linked.doLink?.replacedBy,null);
  assert.deepEqual((await drafts.linkTemporaryDo(f.reviewer,temporary.id,linkInput)).doLink?.linkId,linked.doLink?.linkId,'A retried link request is replay-safe.');
  const second=await drafts.saveTemporaryDocument(keeper,temporaryOgp('Simulation site'));
  await assert.rejects(drafts.linkTemporaryDo(f.reviewer,second.id,{...linkInput,requestKey:randomUUID()}),/already has an open temporary DO/);
  assert.equal((await drafts.temporaryDoCandidates(f.reviewer,second.id)).sites.some(s=>s.siteId===source.ipoId),false);

  // After the rule: the delivered site is pending again and the proper DO saves and issues normally.
  const pending=(await drafts.intake(f.reviewer)).sources.find(s=>s.siteId===source.ipoId)!;
  assert.equal(pending.temporaryDo?.number,temporary.number);
  const saved=await plans.save(f.reviewer,plan());
  await new WarehouseAuthorityRepository(db.pool).command(f.owner,{warehouse:'Lahore warehouse',version:0,sourceSha256:f.stockSha,state:'active',reason:'Verified isolated baseline',requestKey:randomUUID()});
  const first=await plans.issueSaved(f.reviewer,saved.id,{version:saved.version,requestKey:randomUUID(),partialDelivery:true,note:'Proper DO for the temporary DO'},stock);
  const record=await stock.dispatch(f.reviewer,first.id);
  assert.deepEqual(record.snapshot.replacesTemporaryDo,{id:temporary.id,number:temporary.number});
  const model=issuedDispatchPrintModel(record);assert.equal(model.replacesTemporaryDo,temporary.number);
  const pdf=deliveryOrderPdf(model,['Customer copy','Gate copy','Handover evidence','Storekeeper copy']);
  assert.ok(pdf.length<1_000_000,'The four-copy DO stays compressed.');
  const listed=(await drafts.temporaryDocuments(f.reviewer)).documents.find((d:any)=>d.id===temporary.id);
  assert.equal(listed.doLink.replacedBy.number,first.number);
  assert.ok(temporaryDocumentPdf(listed).length<500_000);
  await assert.rejects(drafts.unlinkTemporaryDo(f.reviewer,temporary.id,{reason:'Wrong site'}),/already replaced/);

  // Next delivery keeps working; the temporary DO is replaced only once.
  const current=await plans.detail(f.reviewer,saved.id),site=current.fixed.snapshot.sites[0];
  const next=await plans.save(f.reviewer,{id:saved.id,version:current.version,requestKey:randomUUID(),revisionReason:'Next delivery',source:{sourceKind:site.sourceKind,basisId:site.basisId,basisVersion:site.basisVersion,siteId:site.siteId},warehouse:'Lahore warehouse',transport:current.fixed.snapshot.transport,fixedLines:current.fixed.snapshot.lines.map((r:any)=>({...r,out:'2'})),variableLines:current.variable!.snapshot.lines,variableSupply:'single-site'});
  const later=await plans.issueSaved(f.reviewer,saved.id,{version:next.version,requestKey:randomUUID(),partialDelivery:true,note:'Next delivery'},stock);
  assert.equal((await stock.dispatch(f.reviewer,later.id)).snapshot.replacesTemporaryDo,undefined);
  assert.equal(Number((await db.pool.query('SELECT count(*) n FROM inventory_temporary_do_replacements')).rows[0].n),1);

  // Signing posts warehouse OUT once per DO; the temporary DO never adds a movement.
  await signDispatch(db.pool,keeper,'dispatch',first.id);await signDispatch(db.pool,keeper,'dispatch',later.id);
  const out=(await db.pool.query("SELECT l.item_id,sum(m.out_delta)::float8 q FROM inventory_warehouse_operational_movements m JOIN inventory_material_dispatch_lines l ON l.dispatch_id=m.dispatch_id AND l.line_key=m.line_key WHERE m.kind='dispatch-out' GROUP BY l.item_id")).rows;
  assert.deepEqual(out.map((r:any)=>[r.item_id==='CH-BAT-HV-05 KW'?'battery':'cable',Number(r.q)]).sort(),[['battery',2],['cable',2]],'Warehouse OUT is exactly the two proper DOs (1+1 batteries, 2 m cable).');
  assert.equal(await movements(),before+Number((await db.pool.query('SELECT count(*) n FROM inventory_warehouse_operational_movements WHERE dispatch_id=ANY($1::uuid[])',[[first.id,later.id]])).rows[0].n),'Every new movement belongs to a proper DO; none to the temporary DO.');

  // A completed site stays closed even with a temporary DO.
  await materialBoardFixture(db.pool,source.ipoId,f.owner,{stage:'completed',completed:true});
  assert.equal((await drafts.intake(f.reviewer)).sources.some(s=>s.siteId===source.ipoId),false);
 }finally{await db.close();}
});

test('a delivered Store BOQ handoff is pending only through an open temporary DO link',async()=>{
 const db=await testDatabase();try{
  const owner=randomUUID(),coord=randomUUID();for(const [id,role]of [[owner,'Admin'],[coord,'Coordinator']])await db.pool.query("INSERT INTO users(id,email,display_name,password_hash,role) VALUES($1,$2,'SIMULATION temporary DO','test-only',$3)",[id,id+'@temporary-do.invalid',role]);
  const samples=await createDashboardSamples(db.pool,coord,owner),template=samples.find((s:any)=>s.ipoId)!,source=await approvedMaterialIpo(db.pool,coord,owner,template.ipoId),ops=new OperationsRepository(db.pool),snapshot=await ops.source(source.ipoId),issuance=randomUUID();
  await db.pool.query('INSERT INTO operations_boq_issuances(id,ipo_id,boq_revision_id,number,snapshot,request_key,created_by) VALUES($1,$2,$3,$4,$5,$6,$7)',[issuance,source.ipoId,snapshot.boqRevisionId,'SIMULATION-TEMPORARY-DO-HANDOFF',snapshot,randomUUID(),coord]);
  const delivery=await ops.planDelivery(owner,issuance,{version:0,requestKey:randomUUID(),details:{deliveryAddress:'SIMULATION site',siteContact:'Test custodian',sitePhone:'0300',deliveryDate:'2026-11-28',deliveryTime:'10:00',instructions:''}}),store=await ops.sendToStore(owner,issuance,delivery.id,randomUUID());
  await new SiteWorkflowRepository(db.pool).ensure();await db.pool.query("UPDATE site_workflow SET scope='installation' WHERE issuance_id=$1",[issuance]);
  const repo=new MaterialDraftRepository(db.pool);
  assert.equal((await repo.intake(owner)).sources.find(s=>s.siteId===source.ipoId)?.sourceKind,'store-boq');
  const temporary=await repo.saveTemporaryDocument(owner,temporaryOgp('SIMULATION site'));
  await db.pool.query("UPDATE site_workflow SET delivered_on='2026-12-02' WHERE issuance_id=$1",[issuance]);
  const draft={version:0,kind:'variable' as const,parent:false,warehouse:'Lahore warehouse',sites:[{sourceKind:'store-boq' as const,basisId:store.id,basisVersion:1 as const,siteId:source.ipoId}],lines:[],transport:{issuedTo:'',vehicle:'',driver:'',driverIdentity:''}};
  await assert.rejects(repo.save(owner,{...draft,requestKey:randomUUID()}),/no longer pending/);
  const candidate=(await repo.temporaryDoCandidates(owner,temporary.id)).sites.find(s=>s.siteId===source.ipoId)!;
  assert.equal(candidate.sourceKind,'store-boq');
  await repo.linkTemporaryDo(owner,temporary.id,{requestKey:randomUUID(),sourceKind:'store-boq',basisId:store.id,siteId:source.ipoId});
  assert.equal((await repo.intake(owner)).sources.find(s=>s.siteId===source.ipoId)?.temporaryDo?.number,temporary.number);
  assert.equal((await repo.save(owner,{...draft,requestKey:randomUUID()})).stockPosting,false);
  // Removing the link (before any proper DO) closes the site again; a closed workflow stays closed.
  await repo.unlinkTemporaryDo(owner,temporary.id,{reason:'Linked to the wrong site'});
  assert.equal((await repo.intake(owner)).sources.some(s=>s.siteId===source.ipoId),false);
  await repo.linkTemporaryDo(owner,temporary.id,{requestKey:randomUUID(),sourceKind:'store-boq',basisId:store.id,siteId:source.ipoId});
  await db.pool.query("UPDATE site_workflow SET stage='closed',closed_at=now() WHERE issuance_id=$1",[issuance]);
  assert.equal((await repo.intake(owner)).sources.some(s=>s.siteId===source.ipoId),false);
 }finally{await db.close();}
});
