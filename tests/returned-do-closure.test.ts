import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {MaterialStockRepository} from '../server/inventory/material-stock.js';
import {MaterialUsageRepository} from '../server/inventory/material-usage.js';
import {MaterialDraftRepository} from '../server/inventory/material-drafts.js';
import {readDispatchSiteRemovals} from '../server/inventory/dispatch-site-removals.js';
import {WarehouseAuthorityRepository,warehousePosition} from '../server/inventory/warehouse-ledger.js';
import {OperationsBoardRepository} from '../server/operations-board/repository.js';
import {batchSchema} from '../server/operations-board/schema.js';
import {siteCancellationBlockers} from '../server/operations-board/site-cancellation.js';
import {workflowSiteSchema} from '../server/operations-board/workflow.js';
import {testDatabase} from './database.js';
import {materialStockFixture} from './material-stock-fixture.js';
import {readWorkflowSite} from './operations-snapshot.js';

test('site removed from its batch: Inventory head is told, material returns, the DO is deleted, then the site can be cancelled',async()=>{
 const {pool,close}=await testDatabase();
 try{
  const itemId='CH-CBL-AC-16MM/4C-PK',warehouse='Lahore warehouse',checksum='a'.repeat(64),siteName='Chur Chak';
  const {owner,stockSha,key}=await materialStockFixture(pool,itemId);
  await new WarehouseAuthorityRepository(pool).command(owner,{warehouse,version:0,sourceSha256:stockSha,state:'active',reason:'Fixture baseline',requestKey:randomUUID()});
  const user=async(name:string,role:string)=>{const id=randomUUID();await pool.query('INSERT INTO users(id,email,display_name,role,password_hash) VALUES($1,$2,$3,$4,$5)',[id,id+'@example.test',name,role,'isolated']);return id;};
  const dispatcher=await user('Dispatcher','Inventory'),head=await user('Inventory head','Inventory'),operationsHead=await user('Operations head','Operations');
  await pool.query("INSERT INTO inventory_material_access(user_id,warehouse,capability,granted_by) VALUES($1,$3,'dispatcher',$4),($2,$3,'dispatcher',$4),($2,$3,'head',$4)",[dispatcher,head,warehouse,owner]);
  await pool.query("INSERT INTO operations_board_access(user_id,kind,granted_by) VALUES($1,'head',$2)",[operationsHead,owner]);
  const customer=(await pool.query('SELECT id FROM customers ORDER BY id LIMIT 1')).rows[0].id,ipoId=randomUUID(),po=randomUUID(),boardId='CHUR-CHAK';
  await pool.query('INSERT INTO customer_purchase_orders(id,customer_id,po_number,input,created_by) VALUES($1,$2,$3,$4,$5)',[po,customer,boardId,{},owner]);
  await pool.query('INSERT INTO internal_purchase_orders(id,customer_po_id,number,snapshot,fingerprint,request_key,created_by) VALUES($1,$2,$3,$4,$5,$6,$7)',[ipoId,po,boardId,{},checksum,randomUUID(),owner]);
  const operations=new OperationsBoardRepository(pool),stock=new MaterialStockRepository(pool),usage=new MaterialUsageRepository(pool);
  await operations.importSource(owner,{sourceSha256:'d'.repeat(64),rows:[{id:boardId,ipo:'CHP-163 · 55/250',name:siteName,stage:'received',projectType:'ups',installation:true,operationsTeam:'central'},{id:'OTHER-SITE',ipo:'CHP-163 · 56/250',name:'Other site',stage:'received',projectType:'ups',installation:true,operationsTeam:'central'}]});
  const draftId=randomUUID(),lineKey=randomUUID();
  const snapshot={parent:false,kind:'variable',warehouse,sites:[{siteId:ipoId,registeredSiteId:boardId,basisId:randomUUID(),basisVersion:1,siteName,ipo:'CHP-163',customer:'Fixture',installation:true}],lines:[{key:lineKey,itemId,description:'AC cable',unit:'m',out:'2',sites:[ipoId]}]};
  await pool.query('INSERT INTO inventory_material_drafts(id,created_by) VALUES($1,$2)',[draftId,owner]);
  await pool.query('INSERT INTO inventory_material_draft_versions(draft_id,version,snapshot,request_key,request_fingerprint,created_by) VALUES($1,1,$2,$3,$4,$5)',[draftId,snapshot,randomUUID(),checksum,owner]);
  const issue=async(number:string,revision:number,before:number)=>{
   const id=randomUUID();
   await pool.query('INSERT INTO inventory_material_dispatches(id,number,draft_id,draft_version,source_sha256,warehouse,snapshot,request_key,request_fingerprint,created_by) VALUES($1,$2,$3,1,$4,$5,$6,$7,$8,$9)',[id,number,draftId,stockSha,warehouse,snapshot,randomUUID(),checksum,owner]);
   await pool.query("INSERT INTO inventory_material_dispatch_lines(dispatch_id,line_key,source_sha256,ledger_key,item_id,unit,description,quantity) VALUES($1,$2,$3,$4,$5,'m','AC cable',2)",[id,lineKey,stockSha,key,itemId]);
   await pool.query("INSERT INTO inventory_warehouse_operational_movements(id,source_sha256,ledger_key,ledger_revision,kind,draft_id,dispatch_id,line_key,in_delta,out_delta,closing_before,closing_after,created_by) VALUES($1,$2,$3,$4,'dispatch-out',$5,$6,$7,0,2,$8,$9,$10)",[randomUUID(),stockSha,key,revision,draftId,id,lineKey,before,before-2,owner]);
   return id;
  };
  const dispatchId=await issue('TEST-DO-125',1,7);
  const board=()=>readWorkflowSite(operations,owner,boardId),closing=async()=>(await warehousePosition(pool,stockSha,key))?.currentClosing;
  const blockers=async()=>{const c=await pool.connect();try{return await siteCancellationBlockers(c,boardId,workflowSiteSchema.parse(await board()));}finally{c.release();}};
  const notices=async(kind:string)=>(await pool.query('SELECT owner_id,reference,actionable FROM notification_events WHERE kind=$1',[kind])).rows;
  const required='Return material of removed site';
  const date=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Karachi'});
  // The batch never names the DO, as on the live site.
  const plan=batchSchema.parse({version:0,requestKey:randomUUID(),team:'central',kind:'delivery',deliveryDate:date,vehicle:'Fixture',driver:'Fixture',inventoryReference:'',stops:[{siteId:boardId,siteVersion:(await board()).version,order:1,plannedDate:date},{siteId:'OTHER-SITE',siteVersion:1,order:2,plannedDate:date}]});
  const batch=await operations.saveBatch(owner,plan);
  assert.deepEqual(await readDispatchSiteRemovals(pool,[dispatchId]),[],'a planned site is not a return');
  assert.deepEqual(await notices(required),[]);
  await operations.deleteBatch(owner,{id:batch.id,version:1,reason:'Customer delayed the site',requestKey:randomUUID()} as any);

  // 1. The Inventory head is told, with the DO, site and reason.
  const told=await notices(required);
  assert.deepEqual(told.map(n=>n.owner_id),[head]);assert.equal(told[0].actionable,true);
  assert.match(told[0].reference,/TEST-DO-125 \| Lahore warehouse \| CHP-163 · 55\/250 \| Chur Chak \| .*Customer delayed the site/);
  const removal=await readDispatchSiteRemovals(pool,[dispatchId]);
  assert.deepEqual(removal.map(r=>[r.dispatchId,r.siteId,r.batchNumber,r.cancelled]),[[dispatchId,ipoId,batch.number,false]],'the return ledger opens');
  assert.match((await blockers()).join(),/Inventory has issued DO TEST-DO-125/);

  // 2. Material comes back on approved Return IGPs; a part return does not free the DO.
  const giveBack=async(revision:number)=>{
   const evidence=await stock.uploadEvidence(dispatcher,{warehouse,filename:'igp.pdf',mediaType:'application/pdf',base64:Buffer.from('%PDF-1.7 FICTIONAL IGP '+revision).toString('base64')});
   const sent=await stock.submitReturn(dispatcher,{draftId,requestKey:randomUUID(),sourceSha256:stockSha,authorityVersion:1,evidenceId:evidence.id,reason:'Counted back',qcUsageVersions:[],lines:[{lineKey,quantity:'1',ledgerRevision:revision}]});
   await stock.decideReturn(head,{submissionId:sent.id,requestKey:randomUUID(),decision:'approve',reason:'Checked'});
  };
  const remove={requestKey:randomUUID(),reason:'Site delayed; all material is back'};
  await assert.rejects(stock.deleteReturnedDo(head,dispatchId,remove),/not back in the warehouse yet/);
  await giveBack(1);
  await assert.rejects(stock.deleteReturnedDo(head,dispatchId,remove),/not back in the warehouse yet/);
  await assert.rejects(pool.query('INSERT INTO inventory_returned_dispatch_closures(dispatch_id,reason,request_key,closed_by) VALUES($1,$2,$3,$4)',[dispatchId,'Forced',randomUUID(),head]),/fully returned/,'the database refuses it too');
  assert.match((await stock.returnApprovals(head,draftId)).returnedDos[0].blocker!,/not back/);
  await giveBack(2);
  assert.equal(await closing(),'7','all stock is back');
  assert.deepEqual((await stock.returnApprovals(head,draftId)).returnedDos,[{id:dispatchId,number:'TEST-DO-125',blocker:null}]);

  // A site Operations plans again keeps its DO until it is removed once more.
  const again=await operations.saveBatch(owner,batchSchema.parse({...plan,requestKey:randomUUID(),stops:[{siteId:boardId,siteVersion:(await board()).version,order:1,plannedDate:date},{siteId:'OTHER-SITE',siteVersion:(await readWorkflowSite(operations,owner,'OTHER-SITE')).version,order:2,plannedDate:date}]}));
  assert.deepEqual(await notices(required),[],'planning the site again finishes the notice');
  await assert.rejects(stock.deleteReturnedDo(head,dispatchId,remove),/Operations has not cancelled or removed Chur Chak/);
  await operations.deleteBatch(owner,{id:again.id,version:1,reason:'Delayed again',requestKey:randomUUID()} as any);

  // 3. Only the Inventory head deletes the DO; the saved DO, its lines and stock history stay.
  await assert.rejects(stock.deleteReturnedDo(dispatcher,dispatchId,remove),/Only the Inventory head/);
  const saved=(await pool.query('SELECT to_jsonb(d) d FROM inventory_material_dispatches d WHERE id=$1',[dispatchId])).rows[0].d;
  const deleted=await stock.deleteReturnedDo(head,dispatchId,remove);
  assert.deepEqual(await stock.deleteReturnedDo(head,dispatchId,remove),deleted,'a retry is safe');
  await assert.rejects(stock.deleteReturnedDo(head,dispatchId,{...remove,requestKey:randomUUID()}),/already deleted/);
  assert.deepEqual((await pool.query('SELECT to_jsonb(d) d FROM inventory_material_dispatches d WHERE id=$1',[dispatchId])).rows[0].d,saved);
  assert.equal((await pool.query('SELECT count(*)::int n FROM inventory_warehouse_operational_movements WHERE dispatch_id=$1',[dispatchId])).rows[0].n,3);
  assert.equal(await closing(),'7','deleting the DO moves no stock');
  await assert.rejects(pool.query('DELETE FROM inventory_returned_dispatch_closures'),/immutable|not allowed|cannot/i);
  assert.equal((await new MaterialDraftRepository(pool).documentStatus(owner)).rows.length,0,'it leaves the DO lists');

  // 4. The site is back at the first step, the Operations head is told, and nothing blocks Cancel.
  const after=await board();
  assert.equal(after.stage,'received');assert.match(after.history.at(-1)!.description,/TEST-DO-125: all material returned to Lahore warehouse and the DO deleted by Inventory head\. The site can now be cancelled/);
  assert.deepEqual(await notices(required),[],'the head’s notice is finished');
  assert.deepEqual((await notices('Returned DO deleted')).map(n=>n.owner_id),[operationsHead]);
  assert.deepEqual(await blockers(),[]);

  // The open return ledger still loads after the deletion, with nothing left to return.
  assert.equal((await new MaterialDraftRepository(pool).returnLedger(owner,draftId)).reconciliation,null);
  assert.deepEqual((await stock.returnApprovals(head,draftId)).returnedDos,[]);

  // A delayed site gets a fresh DO from the same preparation; the old return is not counted against it.
  const fresh=await issue('TEST-DO-126',4,7);
  const row=(await usage.read(owner,draftId)).reconciliation!.rows[0];
  assert.deepEqual([row.warehouseOut,row.verifiedWarehouseReturn],['2','0']);
  assert.deepEqual(await readDispatchSiteRemovals(pool,[fresh]),[],'a DO issued after the removal is a new trip');
 }finally{await close();}
});
