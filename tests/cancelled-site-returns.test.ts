import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {dispatchSiteCancelledLabel,dispatchSiteRemovalText,groupDispatchDocumentSites} from '../shared/dispatch-document-status.js';
import {MaterialDraftRepository} from '../server/inventory/material-drafts.js';
import {MaterialStockRepository} from '../server/inventory/material-stock.js';
import {readDispatchSiteRemovals} from '../server/inventory/dispatch-site-removals.js';
import {WarehouseAuthorityRepository,warehousePosition} from '../server/inventory/warehouse-ledger.js';
import {OperationsBoardRepository} from '../server/operations-board/repository.js';
import {testDatabase} from './database.js';
import {materialStockFixture} from './material-stock-fixture.js';

async function cancelSiteVersion(pool:any,owner:string,siteId:string,extra:object={}){
 const row=(await pool.query('SELECT version,snapshot FROM operations_board_versions WHERE site_id=$1 ORDER BY version DESC LIMIT 1',[siteId])).rows[0];
 await pool.query('INSERT INTO operations_board_versions(site_id,version,snapshot,action,reason,request_key,created_by) VALUES($1,$2,$3,$4,$5,$6,$7)',
  [siteId,row.version+1,{...row.snapshot,...extra,cancelled:true,cancellation:{reason:'Duplicate entry'}},'cancel-site','Duplicate entry',randomUUID(),owner]);
}

test('a cancelled site sends its posted DO to the return ledger unless the material reached the site',async()=>{
 const {pool,close}=await testDatabase();
 try{
  const itemId='CH-CBL-AC-16MM/4C-PK',warehouse='Lahore warehouse';
  const {owner,stockSha,key}=await materialStockFixture(pool,itemId);
  const operations=new OperationsBoardRepository(pool),drafts=new MaterialDraftRepository(pool),stock=new MaterialStockRepository(pool);
  const date=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Karachi'});
  await new WarehouseAuthorityRepository(pool).command(owner,{warehouse,version:0,sourceSha256:stockSha,state:'active',reason:'Fixture baseline',requestKey:randomUUID()});
  const customer=(await pool.query('SELECT id FROM customers ORDER BY id LIMIT 1')).rows[0].id;
  async function site(id:string){
   const siteId=randomUUID(),po=randomUUID();
   await pool.query('INSERT INTO customer_purchase_orders(id,customer_id,po_number,input,created_by) VALUES($1,$2,$3,$4,$5)',[po,customer,id,{},owner]);
   await pool.query('INSERT INTO internal_purchase_orders(id,customer_po_id,number,snapshot,fingerprint,request_key,created_by) VALUES($1,$2,$3,$4,$5,$6,$7)',[siteId,po,id,{},'a'.repeat(64),randomUUID(),owner]);
   return {siteId,registeredSiteId:id,basisId:randomUUID(),basisVersion:1,siteName:id,ipo:id,customer:'Fixture',installation:true,dispatchDate:date};
  }
  const duplicate=await site('Duplicate'),active=await site('Active'),delivered=await site('Delivered'),draftOnly=await site('Unposted');
  await operations.importSource(owner,{sourceSha256:'d'.repeat(64),rows:[duplicate,active,delivered,draftOnly].map(s=>({id:s.registeredSiteId,ipo:s.ipo,name:s.siteName,stage:'received',projectType:'ups',installation:true,operationsTeam:'central'}))});
  const checksum='a'.repeat(64);
  let revision=0,closing=7;
  async function issue(number:string,target:typeof duplicate,posted=true){
   const id=randomUUID(),draftId=randomUUID(),lineKey=randomUUID(),requestKey=randomUUID();
   const snapshot={parent:false,kind:'variable',warehouse,sites:[target],lines:[{key:lineKey,itemId,description:'AC cable',unit:'m',out:'1',sites:[target.siteId]}]};
   await pool.query('INSERT INTO inventory_material_drafts(id,created_by) VALUES($1,$2)',[draftId,owner]);
   await pool.query('INSERT INTO inventory_material_draft_versions(draft_id,version,snapshot,request_key,request_fingerprint,created_by) VALUES($1,1,$2,$3,$4,$5)',[draftId,snapshot,requestKey,checksum,owner]);
   await pool.query('INSERT INTO inventory_material_dispatches(id,number,draft_id,draft_version,source_sha256,warehouse,snapshot,request_key,request_fingerprint,created_by) VALUES($1,$2,$3,1,$4,$5,$6,$7,$8,$9)',[id,number,draftId,stockSha,warehouse,snapshot,requestKey,checksum,owner]);
   await pool.query('INSERT INTO inventory_material_dispatch_lines(dispatch_id,line_key,source_sha256,ledger_key,item_id,unit,description,quantity) VALUES($1,$2,$3,$4,$5,\'m\',\'AC cable\',1)',[id,lineKey,stockSha,key,itemId]);
   if(posted){
    await pool.query("INSERT INTO inventory_warehouse_operational_movements(id,source_sha256,ledger_key,ledger_revision,kind,draft_id,dispatch_id,line_key,in_delta,out_delta,closing_before,closing_after,created_by) VALUES($1,$2,$3,$4,'dispatch-out',$5,$6,$7,0,1,$8,$9,$10)",[randomUUID(),stockSha,key,++revision,draftId,id,lineKey,closing,closing-1,owner]);
    closing-=1;
   }
   return {id,number,draftId,lineKey};
  }
  const wrong=await issue('TEST-DO-DUP',duplicate),unposted=await issue('TEST-DO-UNPOSTED',draftOnly,false);
  const real=await issue('TEST-DO-ACTIVE',active),reached=await issue('TEST-DO-DELIVERED',delivered);
  const ids=[wrong.id,unposted.id,real.id,reached.id];
  assert.deepEqual(await readDispatchSiteRemovals(pool,ids),[],'A live site keeps waiting for QC.');
  await cancelSiteVersion(pool,owner,duplicate.registeredSiteId);
  await cancelSiteVersion(pool,owner,draftOnly.registeredSiteId);
  await cancelSiteVersion(pool,owner,delivered.registeredSiteId,{deliveries:[{deliveryDate:date,dispatchId:reached.id}]});
  const matches=await readDispatchSiteRemovals(pool,ids);
  assert.deepEqual(matches.map(r=>[r.dispatchId,r.siteId,r.batchNumber,r.cancelled]),[[wrong.id,duplicate.siteId,'',true]],
   'Only the posted DO of the cancelled site with no delivery goes to returns.');
  const rows=groupDispatchDocumentSites((await drafts.documentStatus(owner)).rows);
  const dup=rows.find(r=>r.id===duplicate.registeredSiteId)!;
  assert.equal(dup.status,'ready','The cancelled site moves to Material Returns & Reconciliation.');
  assert.deepEqual(dup.dispatches.map(d=>[d.dispatch.id,d.site.removedByOperations,d.site.usageNote]),[[wrong.id,true,dispatchSiteCancelledLabel]]);
  assert.equal(rows.find(r=>r.id===active.registeredSiteId)!.status,'awaiting');
  assert.equal(rows.find(r=>r.id===delivered.registeredSiteId)!.status,'awaiting');
  assert.equal(dispatchSiteRemovalText(matches[0]),dispatchSiteCancelledLabel);
  const evidence=await stock.uploadEvidence(owner,{warehouse,filename:'return-igp.pdf',mediaType:'application/pdf',base64:Buffer.from('%PDF-1.7 fictional signed return').toString('base64')});
  const receive={draftId:wrong.draftId,sourceSha256:stockSha,authorityVersion:1,evidenceId:evidence.id,reason:'DO issued in error, nothing left the warehouse',requestKey:randomUUID(),
   qcUsageVersions:[],lines:[{lineKey:wrong.lineKey,quantity:'1',ledgerRevision:revision}]};
  await assert.rejects(stock.receive(owner,{...receive,draftId:real.draftId,lines:[{...receive.lines[0],lineKey:real.lineKey}]}),/QC must save/);
  await stock.receive(owner,receive);
  assert.equal((await warehousePosition(pool,stockSha,key))?.currentClosing,'5','The wrongly issued lot is back in stock.');
 }finally{await close();}
});
