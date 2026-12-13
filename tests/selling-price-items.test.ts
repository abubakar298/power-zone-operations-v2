import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {testDatabase} from './database.js';
import {MastersRepository} from '../server/masters/repository.js';
import {surveySchema} from '../server/boq/schema.js';
import {calculate} from '../server/boq/engine.js';
import {price} from '../server/commercial/engine.js';
import {pricingSchema} from '../server/commercial/schema.js';

// Owner request, 10 December 2026: an Item ID added for quotations carries the customer selling price (or none
// yet), is offered in the BOQ product list at once, and is quoted at that price with no markup.
test('Item IDs added for quotations are priced at their selling price, can start price-pending and be repriced',async()=>{
 const db=await testDatabase();try{
 const coordinator=randomUUID(),management=randomUUID(),inventory=randomUUID();
 for(const [id,role] of [[coordinator,'Coordinator'],[management,'Management'],[inventory,'Inventory']])await db.pool.query('INSERT INTO users(id,email,display_name,password_hash,role) VALUES($1,$2,$3,$4,$3)',[id,id+'@example.test',role,'not-a-login-hash']);
 await db.pool.query("INSERT INTO inventory_material_access(user_id,warehouse,capability,granted_by) VALUES($1,'Lahore warehouse','dispatcher',$2)",[inventory,coordinator]);
 const repo=new MastersRepository(db.pool),base={commercialDescription:'Installation, testing and commissioning labour',itemGroup:'Services',unit:'LS',itemType:'Service'};

 // Only the roles that may write rates may set a quotation price; a price needs quotation use.
 await assert.rejects(repo.createCatalogueItem(inventory,{...base,itemId:'TEST-SELL-INV',useInQuotations:true,sellingPrice:'10'}),/Only Coordination or Admin/);
 await assert.rejects(repo.createCatalogueItem(management,{...base,itemId:'TEST-SELL-MGT',useInQuotations:true}),/Only Coordination or Admin/);
 await assert.rejects(repo.createCatalogueItem(coordinator,{...base,itemId:'TEST-SELL-NOUSE',sellingPrice:'10'}),/only recorded for an item used in quotations/);
 await assert.rejects(repo.createCatalogueItem(coordinator,{...base,itemId:'CH-C&I-TEST',useInQuotations:true,sellingPrice:'10'}),/restricted to Management/);

 const priced=await repo.createCatalogueItem(coordinator,{...base,itemId:'TEST-SELL-PRICED',useInQuotations:true,sellingPrice:'25000'});
 await repo.createCatalogueItem(coordinator,{...base,itemId:'TEST-SELL-PENDING',useInQuotations:true,sellingPrice:null});
 assert.equal(priced.rate_key,'TEST-SELL-PRICED');
 await assert.rejects(repo.createCatalogueItem(coordinator,{...base,itemId:'test-sell-priced',useInQuotations:true}),/already recorded/);
 const legacyKey=(await db.pool.query("SELECT key FROM item_master WHERE pricing_basis='cost' AND NOT EXISTS(SELECT 1 FROM inventory_catalogue_versions c WHERE lower(c.item_id)=lower(key)) LIMIT 1")).rows[0]?.key;
 if(legacyKey)await assert.rejects(repo.createCatalogueItem(coordinator,{...base,itemId:legacyKey,useInQuotations:true}),/already recorded/);

 const m=await repo.list();
 assert.ok(m.items.some((i:any)=>i.key==='TEST-SELL-PRICED'),'offered in the BOQ product list');
 assert.equal(m.rates.find((r:any)=>r.key==='TEST-SELL-PRICED').pricing_basis,'selling');
 assert.equal(m.rates.find((r:any)=>r.key==='TEST-SELL-PENDING').status,'Needs Rate');
 assert.ok(m.rates.filter((r:any)=>!r.key.startsWith('TEST-SELL-')).every((r:any)=>r.pricing_basis==='cost'),'existing items keep the buying-cost basis');

 const survey=(products:{kind:'item';key:string;qty:string}[])=>surveySchema.parse({family:'direct-product',customerId:3,siteName:'Isolated selling-price fixture',siteCode:'SELL',location:'',panelQty:0,panelWattage:'0',structure:'L1',dcMetres:'0',earth25:'0',earth6:'0',earth10:'0',inverter:'Products',batteryKwh:0,brands:{},smartMeter:false,genset:false,preparedBy:'Fixture',directProducts:products});
 const boq=calculate(survey([{kind:'item',key:'TEST-SELL-PRICED',qty:'2'},{kind:'item',key:'TEST-SELL-PENDING',qty:'1'},{kind:'item',key:'Extra Smart Meter',qty:'1'}]),m as any);
 const pricedLine=boq.lines.find(l=>l.key==='TEST-SELL-PRICED')!;
 assert.equal(pricedLine.sellingPrice,true);assert.equal(pricedLine.total,'50000');
 assert.ok(boq.warnings.some((w:string)=>/TEST-SELL-PENDING: selling price pending/.test(w)));
 assert.equal(boq.lines.find(l=>l.key==='Extra Smart Meter')!.sellingPrice,undefined);

 const row=(await db.pool.query('SELECT version,policy FROM standard_commercial_policy_versions ORDER BY version DESC LIMIT 1')).rows[0],policy={...row.policy,version:row.version};
 assert.equal(policy.itemCategories['TEST-SELL-PRICED'],undefined,'no Management classification is needed');
 const quote=price(boq,'SELL-R0',pricingSchema.parse({boqRevisionId:randomUUID(),presentation:'Full Breakup',taxMode:'Show Sales Tax Separately',preparedBy:'Fixture'}),{...policy,costUpliftPercent:'5',preapprovedCostDiscountPercent:'5'});
 const sold=quote.itemPricing!.find(l=>l.key==='TEST-SELL-PRICED')!,meter=quote.itemPricing!.find(l=>l.key==='Extra Smart Meter')!;
 assert.equal(sold.beforeTax,'50000');assert.equal(sold.markup,'0');assert.equal(sold.category,'other');
 assert.equal(quote.itemPricing!.find(l=>l.key==='TEST-SELL-PENDING')!.beforeTax,'0');
 assert.ok(Number(meter.beforeTax)>Number(meter.cost),'costed items still receive markup');
 assert.equal(quote.discountStrategy!.items.find(i=>i.key==='TEST-SELL-PRICED')!.approvedAllowance,'0');

 // A later price is a new rate version: new BOQs use it, the earlier snapshot keeps its price.
 const pending=m.rates.find((r:any)=>r.key==='TEST-SELL-PENDING');
 await repo.save(coordinator,'rates','TEST-SELL-PENDING',pending.version,{rate:'1200',status:'Active',notes:'Selling price per unit before sales tax.'});
 const repriced=calculate(survey([{kind:'item',key:'TEST-SELL-PENDING',qty:'3'}]),await repo.list() as any);
 assert.equal(repriced.lines[0].total,'3600');assert.equal(repriced.lines[0].sellingPrice,true);
 assert.equal(boq.lines.find(l=>l.key==='TEST-SELL-PENDING')!.total,'0');
 assert.equal((await db.pool.query("SELECT count(*)::int n FROM audit_log WHERE user_id=$1 AND action LIKE 'master.catalogue-item.created:%'",[coordinator])).rows[0].n,2);

 // An Item ID added earlier without a price link joins quotations later, with or without a price.
 const older=await repo.createCatalogueItem(coordinator,{...base,itemId:'TEST-SELL-LATER'});
 assert.equal(older.rate_key,null);
 await assert.rejects(repo.enableQuotationUse(inventory,{itemId:'TEST-SELL-LATER',version:1,sellingPrice:'500'}),/Only Coordination or Admin/);
 await assert.rejects(repo.enableQuotationUse(coordinator,{itemId:'TEST-SELL-LATER',version:2,sellingPrice:'500'}),/changed/);
 assert.deepEqual(await repo.enableQuotationUse(coordinator,{itemId:'TEST-SELL-LATER',version:1,sellingPrice:'500'}),{item_id:'TEST-SELL-LATER',version:2});
 await assert.rejects(repo.enableQuotationUse(coordinator,{itemId:'TEST-SELL-LATER',version:2,sellingPrice:null}),/already priced/);
 const linked=(await db.pool.query('SELECT rate_key,payload FROM inventory_catalogue_final_current WHERE item_id=$1',['TEST-SELL-LATER'])).rows[0];
 assert.equal(linked.rate_key,'TEST-SELL-LATER');assert.equal(linked.payload.commercialDescription,base.commercialDescription);assert.equal(linked.payload.rateLinkPending,undefined);
 const later=calculate(survey([{kind:'item',key:'TEST-SELL-LATER',qty:'4'}]),await repo.list() as any);
 assert.equal(later.lines[0].total,'2000');assert.equal(later.lines[0].sellingPrice,true);
 const costed=(await db.pool.query('SELECT item_id,version FROM inventory_catalogue_final_current WHERE rate_key IS NOT NULL AND rate_key<>item_id LIMIT 1')).rows[0];
 if(costed)await assert.rejects(repo.enableQuotationUse(coordinator,{itemId:costed.item_id,version:costed.version,sellingPrice:'1'}),/already priced/);
 }finally{await db.close();}
});
