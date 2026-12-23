import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readdirSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import request from 'supertest';
import {createApp} from '../server/app.js';
import {readConfig} from '../server/config.js';
import {hashPassword} from '../server/auth/crypto.js';
import {testDatabase} from './database.js';
import {MastersRepository} from '../server/masters/repository.js';
import {fixedItemIds} from '../server/masters/fixed-item-ids.js';
import {MaterialDraftRepository} from '../server/inventory/material-drafts.js';
import {ProcurementRepository} from '../server/procurement/repository.js';
import {requireDatabaseAdditionalItem} from '../server/orders/direct-sale-additional-item.js';
import {createDashboardSamples} from '../server/coordinator/samples.js';
import {surveySchema} from '../server/boq/schema.js';
import {calculate} from '../server/boq/engine.js';

// User request, 23 December 2026: "Delete item" on Databases for duplicate and wrong entries. It takes the item out of
// use; nothing is erased, and it is refused with the reason while open work still needs the item.
const base={commercialDescription:'Removal fixture',itemGroup:'Accessories',unit:'piece'};
const direct=(key:string)=>surveySchema.parse({family:'direct-product',customerId:3,siteName:'Removal fixture',siteCode:'RMV',location:'',panelQty:0,panelWattage:'0',structure:'L1',dcMetres:'0',earth25:'0',earth6:'0',earth10:'0',inverter:'Products',batteryKwh:0,brands:{},smartMeter:false,genset:false,preparedBy:'Fixture',directProducts:[{kind:'item',key,qty:'2'}]});

test('a deleted item leaves lists and pickers with who, when and why recorded; saved documents still find it',async()=>{
 const db=await testDatabase();try{
  const password='item-removal-test-password',ids:Record<string,string>={};
  for(const role of ['Coordinator','Management','Admin','Design','Inventory','Operations']){ids[role]=randomUUID();await db.pool.query('INSERT INTO users(id,email,display_name,password_hash,role) VALUES($1,$2,$3,$4,$3)',[ids[role],ids[role]+'@example.test',role,role==='Coordinator'?await hashPassword(password):'unused']);}
  await db.pool.query("INSERT INTO inventory_material_access(user_id,warehouse,capability,granted_by) VALUES($1,'Lahore warehouse','dispatcher',$2)",[ids.Inventory,ids.Admin]);
  const repo=new MastersRepository(db.pool);
  await repo.createCatalogueItem(ids.Coordinator,{...base,itemId:'RMV-DUP',useInQuotations:true,costPrice:'100'});
  const waiting=(await repo.list()).priceRequests.find((r:any)=>r.key==='RMV-DUP')!;
  const key=randomUUID(),body={itemId:'RMV-DUP',version:1,reason:'Duplicate of another Item ID',requestKey:key};

  // Required reason, permission, version and unknown fields.
  for(const reason of ['','   ','no'])await assert.rejects(repo.removeCatalogueItem(ids.Coordinator,{...body,reason}),/Enter why/);
  await assert.rejects(repo.removeCatalogueItem(ids.Coordinator,{...body,force:true}),/Enter why/);
  for(const role of ['Design','Inventory','Operations'])await assert.rejects(repo.removeCatalogueItem(ids[role],body),/Only Coordination, Management or Admin/);
  await assert.rejects(repo.removeCatalogueItem(ids.Coordinator,{...body,version:2}),/changed/);
  await assert.rejects(repo.removeCatalogueItem(ids.Coordinator,{...body,itemId:'RMV-NONE'}),/not found/);
  await assert.rejects(repo.removeCatalogueItem(ids.Coordinator,body),/price is waiting for Management/);
  await repo.decideItemPrice(ids.Management,waiting.id,{decision:'Approved'});

  // A saved BOQ snapshot made before the deletion.
  const before=await repo.list(),saved=JSON.stringify(calculate(direct('RMV-DUP'),before as any));
  const procurement=new ProcurementRepository(db.pool);
  assert((await procurement.searchItems(ids.Management,'RMV-DUP')).some((r:any)=>r.itemKey==='RMV-DUP'));

  // Through the web address the button uses: security token needed, then the same request again gives the same answer.
  const origin='http://localhost:3000',app=createApp(db.pool,readConfig({NODE_ENV:'test',APP_ORIGIN:origin,DATABASE_URL:db.url,ADMIN_SETUP_TOKEN:'isolated-item-removal-test-setup-only'}));
  const login=await request(app).post('/api/auth/login').set('Origin',origin).send({email:ids.Coordinator+'@example.test',password}).expect(200),cookie=login.headers['set-cookie'][0].split(';')[0];
  const post=()=>request(app).post('/api/masters/catalogue-items/remove').set('Origin',origin).set('Cookie',cookie);
  await post().send(body).expect(403);
  const first=await post().set('X-CSRF-Token',login.body.csrfToken).send(body).expect(200);
  assert.equal(first.body.item_id,'RMV-DUP');
  assert.deepEqual((await post().set('X-CSRF-Token',login.body.csrfToken).send(body).expect(200)).body,first.body);
  await assert.rejects(repo.removeCatalogueItem(ids.Management,body),/another item/);
  await assert.rejects(repo.removeCatalogueItem(ids.Coordinator,{...body,requestKey:randomUUID()}),/already deleted on .* by Coordinator/);

  const record=(await db.pool.query("SELECT * FROM inventory_item_removals WHERE item_id='RMV-DUP'")).rows[0];
  assert.equal(record.reason,body.reason);assert.equal(record.removed_by,ids.Coordinator);assert(record.removed_at);assert.equal(record.item_version,1);
  assert.equal((await db.pool.query("SELECT count(*)::int n FROM audit_log WHERE user_id=$1 AND action LIKE 'master.catalogue-item.removed:%RMV-DUP%'",[ids.Coordinator])).rows[0].n,1);
  await assert.rejects(db.pool.query("DELETE FROM inventory_item_removals WHERE item_id='RMV-DUP'"),/immutable/);
  await assert.rejects(db.pool.query("UPDATE inventory_item_removals SET reason='changed reason' WHERE item_id='RMV-DUP'"),/immutable/);

  // Gone from every list and picker for new work.
  const after=await repo.list();
  assert.equal(after.catalogue.length,before.catalogue.length-1);assert(!after.catalogue.some((i:any)=>i.item_id==='RMV-DUP'));
  assert.equal(after.items.find((i:any)=>i.key==='RMV-DUP').status,'Inactive','the BOQ product list leaves out Inactive items');
  assert(after.items.filter((i:any)=>i.key!=='RMV-DUP').every((i:any)=>i.status===before.items.find((b:any)=>b.key===i.key).status),'other items are unchanged');
  assert(!(await repo.catalogueDescriptions(ids.Inventory)).catalogue.some(r=>r.item_id==='RMV-DUP'));
  assert(!(await procurement.searchItems(ids.Management,'RMV-DUP')).length);
  assert.throws(()=>calculate(direct('RMV-DUP'),after as any),/active item and usable rate are required/);
  const sale={survey:{family:'direct-product',directProducts:[{kind:'custom',key:'RMV-DUP',description:'Typed'}]},lines:[{key:'Document item 1',itemId:'RMV-DUP'}]};
  await assert.rejects(requireDatabaseAdditionalItem(db.pool,sale),/not in the Items database/);
  await assert.rejects(repo.saveCommercialDescription(ids.Coordinator,'RMV-DUP',1,'New words'),/not found/);

  // Nothing is erased: the entry, its price history and the saved BOQ are as before.
  const kept=(await db.pool.query("SELECT payload,rate_key FROM inventory_catalogue_final_current WHERE item_id='RMV-DUP'")).rows[0];
  assert.equal(kept.payload.commercialDescription,'Removal fixture');assert.equal(kept.rate_key,'RMV-DUP');
  assert.equal((await db.pool.query("SELECT count(*)::int n FROM rate_versions WHERE key='RMV-DUP'")).rows[0].n,2);
  assert.equal(JSON.stringify(calculate(direct('RMV-DUP'),before as any)),saved);

  // The same Item ID cannot come back as a different item; the message says why.
  for(const itemId of ['RMV-DUP','rmv-dup'])await assert.rejects(repo.createCatalogueItem(ids.Coordinator,{...base,itemId}),/cannot be added again: .* was deleted on .* by Coordinator \(Duplicate of another Item ID\)/);
 }finally{await db.close();}
});

test('deleting is refused, naming the reason, while stock or open work needs the item',async()=>{
 const db=await testDatabase();try{
  const c=db.pool,user=randomUUID(),manager=randomUUID(),sha=(n:number)=>n.toString(16).padStart(64,'0');
  await c.query("INSERT INTO users(id,email,display_name,password_hash,role) VALUES($1,$2,'Coordinator','unused','Coordinator'),($3,$4,'Management','unused','Management')",[user,user+'@example.test',manager,manager+'@example.test']);
  const repo=new MastersRepository(c);
  const add=async(itemId:string)=>{await repo.createCatalogueItem(user,{...base,itemId});};
  const remove=(itemId:string,version=1)=>repo.removeCatalogueItem(user,{itemId,version,reason:'Wrong entry',requestKey:randomUUID()});

  // Items the portal picks by itself, and the last Item ID of a brand for a shared costing rate.
  const live=(await repo.list()).catalogue,version=(id:string)=>live.find((i:any)=>i.item_id===id)!.version;
  await assert.rejects(remove('CH-BMS-HV',version('CH-BMS-HV')),/picks this item by itself/);
  const shared=live.find((i:any)=>i.rate_key==='2.5mm² Earthing Cable'&&!fixedItemIds.has(i.item_id))!;
  await assert.rejects(remove(shared.item_id,shared.version),/picks this item by itself|only Item ID for the costing rate/);

  // Stock: a quantity, and a stock line never counted. A counted zero does not block.
  const source=sha(1),stock:[string,string|null][]=[['RMV-STOCK','12'],['RMV-UNCOUNTED',null],['RMV-ZERO','0'],['RMV-DO','0'],['RMV-DONE','0'],['RMV-PLAN','0'],['RMV-MIN','0']];
  await c.query('INSERT INTO inventory_warehouse_sources(source_sha256,catalogue_sha256,metadata,content_fingerprint,created_by) VALUES($1,$2,$3,$4,$5)',[source,sha(2),{canonicalIds:String(stock.length)},sha(3),user]);
  for(const [n,[itemId,closing]] of stock.entries()){await add(itemId);await c.query('INSERT INTO inventory_warehouse_source_balances VALUES($1,$2,$3)',[source,sha(100+n),{itemId,unit:'No.',description:itemId,warehouse:'Lahore warehouse',opening:closing,closing,calculatedClosing:closing,in:'0',out:'0',eventIn:'0',eventOut:'0'}]);}
  const picker=async()=>(await new MaterialDraftRepository(c).catalogue(manager)).catalogue.map((i:any)=>i.itemId);
  assert((await picker()).includes('RMV-ZERO'));
  await assert.rejects(remove('RMV-STOCK'),/RMV-STOCK is still in use.*Lahore warehouse has 12 No\. in stock/);
  await assert.rejects(remove('RMV-UNCOUNTED'),/has not counted its stock yet/);
  await remove('RMV-ZERO');
  assert(!(await picker()).includes('RMV-ZERO'),'the DO and material pickers leave it out');
  assert((await picker()).includes('RMV-STOCK'));
  await c.query("INSERT INTO inventory_minimum_stock_versions(warehouse,item_id,unit,version,minimum,source_sha256,reason,request_key,request_sha256,created_by) VALUES('Lahore warehouse','RMV-MIN','No.',1,5,$1,'Fixture',$2,$3,$4)",[source,randomUUID(),sha(4),user]);
  await assert.rejects(remove('RMV-MIN'),/minimum stock is set/);

  // DOs and material plans: blocked while the site is open, free once Operations completed it.
  const board=async(id:string,versionNo:number,snapshot:any)=>{if(versionNo===1)await c.query('INSERT INTO operations_board_sites(id,created_by) VALUES($1,$2)',[id,user]);await c.query("INSERT INTO operations_board_versions(site_id,version,snapshot,action,reason,request_key,created_by) VALUES($1,$2,$3,'Fixture','Fixture',$4,$5)",[id,versionNo,snapshot,randomUUID(),user]);};
  await board('rmv-site',1,{name:'Removal site',stage:'awaiting'});
  const plan=async(itemId:string)=>{const id=randomUUID();await c.query('INSERT INTO inventory_material_drafts(id,created_by) VALUES($1,$2)',[id,user]);await c.query('INSERT INTO inventory_material_draft_versions(draft_id,version,snapshot,request_key,request_fingerprint,created_by) VALUES($1,1,$2,$3,$4,$5)',[id,{sites:[{registeredSiteId:'rmv-site',siteId:'x',siteName:'Removal site'}],lines:[{itemId}],warehouse:'Lahore warehouse'},randomUUID(),sha(5),user]);return id;};
  await plan('RMV-PLAN');
  await assert.rejects(remove('RMV-PLAN'),/material plan of Removal site/);
  const draft=await plan('RMV-OTHER'),dispatch=randomUUID(),line=(await c.query("SELECT ledger_key FROM inventory_warehouse_source_balances WHERE payload->>'itemId'='RMV-DO'")).rows[0].ledger_key;
  const client=await c.connect();
  try{await client.query('BEGIN');
   await client.query("INSERT INTO inventory_material_dispatches(id,number,draft_id,draft_version,source_sha256,warehouse,snapshot,request_key,request_fingerprint,created_by) VALUES($1,'RMV-DO-1',$2,1,$3,'Lahore warehouse',$4,$5,$6,$7)",[dispatch,draft,source,{sites:[{registeredSiteId:'rmv-site',siteId:'x',siteName:'Removal site'}]},randomUUID(),sha(6),user]);
   await client.query("INSERT INTO inventory_material_dispatch_lines VALUES($1,$2,$3,$4,'RMV-DO','No.','Fixture',1)",[dispatch,randomUUID(),source,line]);
   await client.query('COMMIT');}catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
  await assert.rejects(remove('RMV-DO'),/On a DO whose site is not finished: RMV-DO-1/);
  await board('rmv-site',2,{name:'Removal site',stage:'completed',completed:true});
  await remove('RMV-PLAN');await remove('RMV-DO');
  assert.equal((await c.query("SELECT item_id FROM inventory_material_dispatch_lines WHERE dispatch_id=$1",[dispatch])).rows[0].item_id,'RMV-DO','the saved DO keeps its item');

  // Open BOQ draft, purchase request and C&I quotation.
  await add('RMV-DRAFT');await add('RMV-EXTRA');
  await c.query('INSERT INTO survey_drafts(id,owner_id,inputs) VALUES($1,$2,$3),($4,$2,$5)',[randomUUID(),user,{siteName:'Draft site',directProducts:[{kind:'item',key:'RMV-DRAFT',qty:'1'}]},randomUUID(),{siteName:'Extra site',additionalItems:[{itemId:'RMV-EXTRA'}]}]);
  await assert.rejects(remove('RMV-DRAFT'),/open BOQ draft: Draft site/);
  await assert.rejects(remove('RMV-EXTRA'),/open BOQ draft: Extra site/);
  await repo.createCatalogueItem(user,{...base,itemId:'RMV-BUY',useInQuotations:true});
  const purchase=(await c.query("INSERT INTO purchase_requests(number,title,created_by) VALUES('PR-RMV','Fixture',$1) RETURNING id",[user])).rows[0].id;
  await c.query("INSERT INTO purchase_request_lines(request_id,item_key,quantity,unit) VALUES($1,'RMV-BUY',1,'piece')",[purchase]);
  await assert.rejects(remove('RMV-BUY'),/open purchase request: PR-RMV/);
  await add('RMV-CNI');const proposal=randomUUID();
  await c.query('INSERT INTO cni_proposals(id,created_by,customer_id) VALUES($1,$2,3)',[proposal,user]);
  await c.query("INSERT INTO cni_proposal_versions(id,proposal_id,version,number,snapshot,internal_cost_snapshot,created_by) VALUES($1,$2,1,'CNI-RMV',$3,'{}',$4)",[randomUUID(),proposal,{additionalItems:[{itemId:'RMV-CNI'}]},user]);
  await assert.rejects(remove('RMV-CNI'),/C&I quotation not yet confirmed as a sale: CNI-RMV/);
 }finally{await db.close();}
});

test('an item on a BOQ or quotation that is not sold yet, or on an IPO in progress, is refused; the old documents stay as they are',async()=>{
 const db=await testDatabase();try{
  const c=db.pool,user=randomUUID(),manager=randomUUID();
  await c.query("INSERT INTO users(id,email,display_name,password_hash,role) VALUES($1,$2,'Coordinator','unused','Coordinator'),($3,$4,'Management','unused','Management')",[user,user+'@example.test',manager,manager+'@example.test']);
  await createDashboardSamples(c,user,manager);
  const repo=new MastersRepository(c),documents=async()=>JSON.stringify([(await c.query('SELECT * FROM boq_revisions ORDER BY id')).rows,(await c.query('SELECT * FROM quotation_versions ORDER BY id')).rows,(await c.query('SELECT * FROM internal_purchase_orders ORDER BY id')).rows]);
  const before=await documents(),live=(await repo.list()).catalogue;
  const used=new Set((await c.query("SELECT DISTINCT l->>'itemId' id FROM boq_revisions,jsonb_array_elements(snapshot->'lines') l")).rows.map(r=>r.id)),item=live.find((i:any)=>used.has(i.item_id))!;
  await assert.rejects(repo.removeCatalogueItem(user,{itemId:item.item_id,version:item.version,reason:'Wrong entry',requestKey:randomUUID()}),(e:Error)=>{assert.match(e.message,/not yet confirmed as a sale: /);assert.match(e.message,/IPO whose site is not finished: /);return true;});
  assert.equal(await documents(),before);
 }finally{await db.close();}
});

test('every Item ID named in the code is protected from deletion',()=>{
 const named=new Map<string,string>(),known=new Set([...fixedItemIds].map(id=>id.toLowerCase()));
 const walk=(folder:string)=>{for(const entry of readdirSync(folder,{withFileTypes:true})){const path=join(folder,entry.name);if(entry.isDirectory())walk(path);else if(/\.tsx?$/.test(entry.name))for(const match of readFileSync(path,'utf8').matchAll(/["'`](CH-[A-Z][^"'`$\n]*[^"'`$\s-])["'`]/gi))named.set(match[1],path);}};
 for(const folder of ['server','shared','web'])walk(folder);
 const catalogue=new Set((JSON.parse(readFileSync('data/final-stock-item-ids.json','utf8')).rows as {itemId:string}[]).map(row=>row.itemId.toLowerCase()));
 const missing=[...named].filter(([id])=>catalogue.has(id.toLowerCase())&&!known.has(id.toLowerCase()));
 assert.deepEqual(missing,[],'add these to server/masters/fixed-item-ids.ts');
});
