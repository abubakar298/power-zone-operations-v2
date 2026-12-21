import {directMaterialDatabase} from './direct-material-database.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {testDatabase} from './database.js';
import {materialStockFixture} from './material-stock-fixture.js';
import {approvedMaterialIpo,materialInstallationFixture} from './approved-material-ipo-fixture.js';
import {createDashboardSamples} from '../server/coordinator/samples.js';
import {OperationsRepository} from '../server/operations/repository.js';
import {SiteWorkflowRepository} from '../server/site-workflow/repository.js';
import {MaterialDraftRepository} from '../server/inventory/material-drafts.js';
import {SiteMaterialPlanRepository} from '../server/inventory/site-material-plans.js';
import {MaterialStockRepository} from '../server/inventory/material-stock.js';
import {UnsignedDoRepository} from '../server/inventory/unsigned-do.js';
import {WarehouseAuthorityRepository} from '../server/inventory/warehouse-ledger.js';

// User, 21 Dec 2026 (CPZ-DO-26-0166): an item forgotten on an unsigned DO is added in
// "Edit this DO" itself; an Additional DO is only for material after the DO is signed.
test('Edit this DO adds an item that is not in the site preparation yet, and the preparation follows',async()=>{
 const db=await (process.env.TEST_DIRECT_PGLITE==='true'?directMaterialDatabase():testDatabase());try{
  const f=await materialStockFixture(db.pool,'CH-CBL-AC-16MM/4C-PK',{canonicalIds:3},[{itemId:'CH-BAT-HV-05 KW',warehouse:'Lahore warehouse',unit:'Nos',description:'HV battery',opening:10,in:0,out:0,closing:10,openingStatus:'Reviewed source',review:''},{itemId:'CH-VPD-63A/2P',warehouse:'Lahore warehouse',unit:'piece',description:'VPD',opening:10,in:0,out:0,closing:10,openingStatus:'Reviewed source',review:''}]),coord=randomUUID(),opsUser=randomUUID(),keeper=randomUUID();
  for(const [id,role] of [[coord,'Coordinator'],[opsUser,'Operations'],[keeper,'Inventory']])await db.pool.query('INSERT INTO users(id,email,display_name,role,password_hash) VALUES($1,$2,$3,$4,$5)',[id,id+'@do-edit-new-item.example.test',role,role,'isolated']);
  await db.pool.query("INSERT INTO inventory_material_access(user_id,warehouse,capability,granted_by) VALUES($1,'Lahore warehouse','dispatcher',$3),($2,'Lahore warehouse','storekeeper',$3)",[f.reviewer,keeper,f.owner]);
  const samples=await createDashboardSamples(db.pool,coord,f.owner),source=await approvedMaterialIpo(db.pool,coord,f.owner,samples.find((r:any)=>r.ipoId)!.ipoId),ops=new OperationsRepository(db.pool);
  const issuance=await ops.issue(coord,{ipoId:source.ipoId,notes:'Disposable DO edit test',requestKey:randomUUID()}),delivery=await ops.planDelivery(opsUser,issuance.id,{version:0,requestKey:randomUUID(),details:{deliveryAddress:'Test site',siteContact:'Test',sitePhone:'0300',deliveryDate:'2026-10-29',deliveryTime:'',instructions:''}});
  await ops.sendToStore(opsUser,issuance.id,delivery.id,randomUUID());await new SiteWorkflowRepository(db.pool).list(opsUser);await db.pool.query("UPDATE site_workflow SET scope='installation' WHERE issuance_id=$1",[issuance.id]);await materialInstallationFixture(db.pool,source.ipoId,f.owner);
  const drafts=new MaterialDraftRepository(db.pool),plans=new SiteMaterialPlanRepository(db.pool),stock=new MaterialStockRepository(db.pool),basis=(await drafts.intake(f.reviewer)).sources.find(s=>s.siteId===source.ipoId)!;
  const site={sourceKind:basis.sourceKind,basisId:basis.basisId,basisVersion:1 as const,siteId:basis.siteId},transport={issuedTo:'Test custodian',vehicle:'TEST',driver:'Test driver',driverIdentity:''};
  await new WarehouseAuthorityRepository(db.pool).command(f.owner,{warehouse:'Lahore warehouse',version:0,sourceSha256:f.stockSha,state:'active',reason:'Verified isolated baseline',requestKey:randomUUID()});
  // The preparation has only the battery: no VPD row and no cable row.
  const saved=await plans.save(f.reviewer,{version:0,requestKey:randomUUID(),source:site,warehouse:'Lahore warehouse',transport,fixedLines:[{key:randomUUID(),itemId:'CH-BAT-HV-05 KW',description:'HV battery',unit:'Nos',out:'1',sites:[basis.siteId],fixedGroup:'bess' as const}],variableLines:[],variableSupply:'single-site' as const});
  const issued=await plans.issueSaved(f.reviewer,saved.id,{version:saved.version,requestKey:randomUUID(),partialDelivery:true,note:'First DO'},stock);
  const repo=new UnsignedDoRepository(db.pool),record=await stock.dispatch(f.reviewer,issued.id),rows=record.snapshot.lines.map((r:any)=>({key:r.key,itemId:r.itemId,unit:r.unit,out:r.out}));
  const vpdKey=randomUUID(),cableKey=randomUUID();
  const result=await repo.change(f.reviewer,issued.id,{revision:1,requestKey:randomUUID(),action:'edit',reason:'Forgot the VPD and the cable',transport:record.snapshot.transport,partialDelivery:true,lines:[...rows,{key:vpdKey,itemId:'CH-VPD-63A/2P',unit:'piece',out:'2'},{key:cableKey,itemId:'CH-CBL-AC-16MM/4C-PK',unit:'m',out:'5'}]});
  assert.equal(result.revision,2);
  const after=await stock.dispatch(f.reviewer,issued.id);
  assert.equal(after.number,record.number,'Same DO number.');
  assert.deepEqual(after.snapshot.lines.map((r:any)=>[r.itemId,r.out]).sort(),[['CH-BAT-HV-05 KW','1'],['CH-CBL-AC-16MM/4C-PK','5'],['CH-VPD-63A/2P','2']]);
  assert.deepEqual((await db.pool.query('SELECT item_id,quantity::text FROM inventory_material_dispatch_lines WHERE dispatch_id=$1 ORDER BY item_id',[issued.id])).rows.map(r=>[r.item_id,Number(r.quantity)]),[['CH-BAT-HV-05 KW',1],['CH-CBL-AC-16MM/4C-PK',5],['CH-VPD-63A/2P',2]],'Stock leaves only when the signed copy is posted, for every line.');
  const plan=await plans.detail(f.reviewer,saved.id);
  const vpd=plan.fixed.snapshot.lines.find((r:any)=>r.key===vpdKey),cable=plan.variable?.snapshot.lines.find((r:any)=>r.key===cableKey);
  assert.deepEqual([vpd?.itemId,vpd?.out,vpd?.fixedGroup],['CH-VPD-63A/2P','2','other'],'A fixed item joins the fixed preparation.');
  assert.deepEqual([cable?.itemId,cable?.out,cable?.section],['CH-CBL-AC-16MM/4C-PK','5','customer'],'Cable joins the variable preparation.');
  assert.equal(plan.fixed.snapshot.lines.some((r:any)=>r.key===cableKey),false);
  // Removing it again in a later edit takes it back off the preparation quantity.
  const again=await stock.dispatch(f.reviewer,issued.id);
  await repo.change(f.reviewer,issued.id,{revision:2,requestKey:randomUUID(),action:'edit',reason:'VPD not needed',transport:again.snapshot.transport,partialDelivery:true,lines:again.snapshot.lines.filter((r:any)=>r.key!==vpdKey).map((r:any)=>({key:r.key,itemId:r.itemId,unit:r.unit,out:r.out}))});
  assert.equal((await plans.detail(f.reviewer,saved.id)).fixed.snapshot.lines.find((r:any)=>r.key===vpdKey)?.out,'');
 }finally{await db.close();}
});
