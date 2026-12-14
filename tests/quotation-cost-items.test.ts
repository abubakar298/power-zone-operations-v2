import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Decimal} from 'decimal.js';
import {testDatabase} from './database.js';
import {MastersRepository} from '../server/masters/repository.js';
import {surveySchema} from '../server/boq/schema.js';
import {calculate} from '../server/boq/engine.js';
import {price} from '../server/commercial/engine.js';
import {pricingSchema} from '../server/commercial/schema.js';

// Owner request, 14 December 2026: an Item ID added for quotations carries its buying cost (or none yet), which
// Management approves before the item can be used in a BOQ; quotations add the standard markup: the 'other'
// category until Management classifies the item, then Management's category.
test('Item IDs added for quotations carry a Management-approved buying price and receive the standard markup',async()=>{
 const db=await testDatabase();try{
 const coordinator=randomUUID(),management=randomUUID(),inventory=randomUUID();
 for(const [id,role] of [[coordinator,'Coordinator'],[management,'Management'],[inventory,'Inventory']])await db.pool.query('INSERT INTO users(id,email,display_name,password_hash,role) VALUES($1,$2,$3,$4,$3)',[id,id+'@example.test',role,'not-a-login-hash']);
 await db.pool.query("INSERT INTO inventory_material_access(user_id,warehouse,capability,granted_by) VALUES($1,'Lahore warehouse','dispatcher',$2)",[inventory,coordinator]);
 const repo=new MastersRepository(db.pool),base={commercialDescription:'Installation, testing and commissioning labour',itemGroup:'Services',unit:'LS',itemType:'Service'};

 // Only the roles that may write rates may set a buying price; a price needs quotation use; selling prices are no longer accepted.
 await assert.rejects(repo.createCatalogueItem(inventory,{...base,itemId:'TEST-COST-INV',useInQuotations:true,costPrice:'10'}),/Only Coordination or Admin/);
 await assert.rejects(repo.createCatalogueItem(management,{...base,itemId:'TEST-COST-MGT',useInQuotations:true}),/Only Coordination or Admin/);
 await assert.rejects(repo.createCatalogueItem(coordinator,{...base,itemId:'TEST-COST-NOUSE',costPrice:'10'}),/only recorded for an item used in quotations/);
 await assert.rejects(repo.createCatalogueItem(coordinator,{...base,itemId:'TEST-COST-SELL',useInQuotations:true,sellingPrice:'10'}),/Other pricing fields are not accepted/);
 await assert.rejects(repo.createCatalogueItem(coordinator,{...base,itemId:'CH-C&I-TEST',useInQuotations:true,costPrice:'10'}),/restricted to Management/);

 // Owner request, 14 December 2026: every price waits for Management; until one is approved the item is unusable.
 const priced=await repo.createCatalogueItem(coordinator,{...base,itemId:'TEST-COST-PRICED',useInQuotations:true,costPrice:'20000'});
 await repo.createCatalogueItem(coordinator,{...base,itemId:'TEST-COST-PENDING',useInQuotations:true,costPrice:null});
 assert.equal(priced.rate_key,'TEST-COST-PRICED');
 await assert.rejects(repo.createCatalogueItem(coordinator,{...base,itemId:'test-cost-priced',useInQuotations:true}),/already recorded/);

 let m=await repo.list();
 assert.ok(m.items.some((i:any)=>i.key==='TEST-COST-PRICED'),'recorded in the item master');
 const rate=m.rates.find((r:any)=>r.key==='TEST-COST-PRICED');
 assert.equal(rate.pricing_basis,'cost');assert.equal(rate.default_category,'other');assert.equal(rate.status,'Needs Rate');assert.equal(Number(rate.rate),0);
 assert.equal(m.priceRequests.find((r:any)=>r.key==='TEST-COST-PRICED').status,'Awaiting approval');
 assert.equal(m.priceRequests.find((r:any)=>r.key==='TEST-COST-PENDING'),undefined,'no price, no request');
 assert.ok(m.rates.filter((r:any)=>!r.key.startsWith('TEST-COST-')).every((r:any)=>r.default_category==null),'existing items keep no default category');

 const survey=(products:{kind:'item';key:string;qty:string}[])=>surveySchema.parse({family:'direct-product',customerId:3,siteName:'Isolated buying-price fixture',siteCode:'COST',location:'',panelQty:0,panelWattage:'0',structure:'L1',dcMetres:'0',earth25:'0',earth6:'0',earth10:'0',inverter:'Products',batteryKwh:0,brands:{},smartMeter:false,genset:false,preparedBy:'Fixture',directProducts:products});
 assert.throws(()=>calculate(survey([{kind:'item',key:'TEST-COST-PRICED',qty:'2'}]),m as any),/waiting for Management approval/);
 assert.throws(()=>calculate(survey([{kind:'item',key:'TEST-COST-PENDING',qty:'1'}]),m as any),/waiting for Management approval or has not been entered/);

 // Only Management decides; Coordination cannot write these prices directly or submit a second one meanwhile.
 const pricedRequest=m.priceRequests.find((r:any)=>r.key==='TEST-COST-PRICED').id;
 await assert.rejects(repo.decideItemPrice(coordinator,pricedRequest,{decision:'Approved'}),/Only Management/);
 await assert.rejects(repo.pendingItemPrices(coordinator),/Only Management/);
 await assert.rejects(repo.save(coordinator,'rates','TEST-COST-PRICED',rate.version,{rate:'1',status:'Active',notes:'Direct'}),/needs Management approval/);
 await assert.rejects(repo.requestItemPrice(coordinator,{key:'TEST-COST-PRICED',version:rate.version,price:'21000'}),/already waiting/);
 await assert.rejects(repo.decideItemPrice(management,pricedRequest,{decision:'Rejected',reason:''}),/reason/);
 const queue=await repo.pendingItemPrices(management);
 const queued=queue.find((r:any)=>r.key==='TEST-COST-PRICED')!;
 assert.equal(queued.basis,'Buying');assert.equal(queued.currentPrice,null);assert.equal(Number(queued.price),20000);
 assert.deepEqual(await repo.decideItemPrice(management,pricedRequest,{decision:'Approved'}),{id:pricedRequest,key:'TEST-COST-PRICED',status:'Approved',rateVersion:2});
 await assert.rejects(repo.decideItemPrice(management,pricedRequest,{decision:'Rejected',reason:'Too late'}),/already been decided/);

 m=await repo.list();
 const approved=m.rates.find((r:any)=>r.key==='TEST-COST-PRICED');
 assert.equal(approved.status,'Active');assert.equal(Number(approved.rate),20000);assert.equal(approved.version,2);
 const boq=calculate(survey([{kind:'item',key:'TEST-COST-PRICED',qty:'2'}]),m as any);
 const line=boq.lines.find(l=>l.key==='TEST-COST-PRICED')!;
 assert.equal(line.sellingPrice,undefined);assert.equal(line.defaultCategory,'other');assert.equal(line.total,'40000');

 const row=(await db.pool.query('SELECT version,policy FROM standard_commercial_policy_versions ORDER BY version DESC LIMIT 1')).rows[0],policy={...row.policy,version:row.version};
 assert.equal(policy.itemCategories['TEST-COST-PRICED'],undefined,'not classified by Management');
 const input=pricingSchema.parse({boqRevisionId:randomUUID(),presentation:'Full Breakup',taxMode:'Show Sales Tax Separately',preparedBy:'Fixture'});
 const factor=(category:string)=>new Decimal(policy.markups[category]).add(5).div(100).add(1);
 const quote=price(boq,'COST-R0',input,{...policy,costUpliftPercent:'5',preapprovedCostDiscountPercent:'5'});
 const sold=quote.itemPricing!.find(l=>l.key==='TEST-COST-PRICED')!;
 assert.equal(sold.category,'other');assert.equal(sold.markup,policy.markups.other);assert.equal(sold.cost,'40000');
 assert.equal(new Decimal(sold.beforeTax).toString(),new Decimal(40000).mul(factor('other')).toString(),'cost plus the other-category markup and uplift');
 assert.notEqual(quote.discountStrategy!.items.find(i=>i.key==='TEST-COST-PRICED')!.approvedAllowance,'0','a costed item keeps its pre-approved discount allowance');

 // A Management classification overrides the default category.
 const classified=price(boq,'COST-R1',input,{...policy,itemCategories:{...policy.itemCategories,'TEST-COST-PRICED':'structure'}});
 const structure=classified.itemPricing!.find(l=>l.key==='TEST-COST-PRICED')!;
 assert.equal(structure.category,'structure');assert.equal(structure.markup,policy.markups.structure);
 // Legacy costed items with no classification are still refused, as before.
 const legacy={...boq,lines:boq.lines.map(l=>l.key==='TEST-COST-PRICED'?{...l,defaultCategory:undefined}:l)};
 assert.throws(()=>price(legacy,'COST-R2',input,policy),/Commercial classification required/);

 // A changed price also waits: the approved price stays in use; a rejection carries its reason.
 await assert.rejects(repo.requestItemPrice(coordinator,{key:'TEST-COST-PRICED',version:1,price:'22000'}),/changed/);
 await assert.rejects(repo.requestItemPrice(inventory,{key:'TEST-COST-PRICED',version:2,price:'22000'}),/Only Coordination or Admin/);
 const change=await repo.requestItemPrice(coordinator,{key:'TEST-COST-PRICED',version:2,price:'22000'});
 assert.equal(calculate(survey([{kind:'item',key:'TEST-COST-PRICED',qty:'1'}]),await repo.list() as any).lines[0].total,'20000','approved price still used');
 assert.equal((await repo.pendingItemPrices(management)).find((r:any)=>r.key==='TEST-COST-PRICED')!.currentPrice!==null,true);
 await repo.decideItemPrice(management,change.id,{decision:'Rejected',reason:'Supplier quote shows 21,000'});
 m=await repo.list();
 const rejected=m.priceRequests.find((r:any)=>r.key==='TEST-COST-PRICED');
 assert.equal(rejected.status,'Rejected');assert.equal(rejected.reason,'Supplier quote shows 21,000');
 assert.equal(m.rates.find((r:any)=>r.key==='TEST-COST-PRICED').version,2,'rejection writes no rate');
 const corrected=await repo.requestItemPrice(coordinator,{key:'TEST-COST-PRICED',version:2,price:'21000'});
 await repo.decideItemPrice(management,corrected.id,{decision:'Approved'});
 assert.equal(calculate(survey([{kind:'item',key:'TEST-COST-PRICED',qty:'1'}]),await repo.list() as any).lines[0].total,'21000');
 assert.equal(boq.lines[0].total,'40000','earlier snapshot keeps its cost');

 // The item left without a price gets one later, through the same approval.
 const pending=m.rates.find((r:any)=>r.key==='TEST-COST-PENDING');
 const late=await repo.requestItemPrice(coordinator,{key:'TEST-COST-PENDING',version:pending.version,price:'1200'});
 await repo.decideItemPrice(management,late.id,{decision:'Approved'});
 const repriced=calculate(survey([{kind:'item',key:'TEST-COST-PENDING',qty:'3'}]),await repo.list() as any);
 assert.equal(repriced.lines[0].total,'3600');assert.equal(repriced.lines[0].defaultCategory,'other');
 assert.equal((await db.pool.query("SELECT count(*)::int n FROM audit_log WHERE action LIKE 'master.item-price.decided:%'")).rows[0].n,4);

 // An Item ID added earlier without a price link joins quotations later; its price also waits for approval.
 const older=await repo.createCatalogueItem(coordinator,{...base,itemId:'TEST-COST-LATER'});
 assert.equal(older.rate_key,null);
 await assert.rejects(repo.enableQuotationUse(inventory,{itemId:'TEST-COST-LATER',version:1,costPrice:'500'}),/Only Coordination or Admin/);
 await assert.rejects(repo.enableQuotationUse(coordinator,{itemId:'TEST-COST-LATER',version:2,costPrice:'500'}),/changed/);
 assert.deepEqual(await repo.enableQuotationUse(coordinator,{itemId:'TEST-COST-LATER',version:1,costPrice:'500'}),{item_id:'TEST-COST-LATER',version:2});
 await assert.rejects(repo.enableQuotationUse(coordinator,{itemId:'TEST-COST-LATER',version:2,costPrice:null}),/already priced/);
 const linked=(await db.pool.query('SELECT rate_key,payload FROM inventory_catalogue_final_current WHERE item_id=$1',['TEST-COST-LATER'])).rows[0];
 assert.equal(linked.rate_key,'TEST-COST-LATER');assert.equal(linked.payload.rateLinkPending,undefined);
 m=await repo.list();
 assert.throws(()=>calculate(survey([{kind:'item',key:'TEST-COST-LATER',qty:'4'}]),m as any),/waiting for Management approval/);
 const laterRequest=m.priceRequests.find((r:any)=>r.key==='TEST-COST-LATER');
 await repo.decideItemPrice(management,laterRequest.id,{decision:'Approved'});
 const later=calculate(survey([{kind:'item',key:'TEST-COST-LATER',qty:'4'}]),await repo.list() as any);
 assert.equal(later.lines[0].total,'2000');assert.equal(later.lines[0].defaultCategory,'other');assert.equal(later.lines[0].sellingPrice,undefined);
 }finally{await db.close();}
});
