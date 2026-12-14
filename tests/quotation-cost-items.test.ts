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

// Owner request, 14 December 2026: an Item ID added for quotations carries its buying cost (or none yet), is
// offered in the BOQ product list at once, and quotations add the standard markup: the 'other' category until
// Management classifies the item, then Management's category.
test('Item IDs added for quotations carry a buying price and receive the standard markup',async()=>{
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

 const priced=await repo.createCatalogueItem(coordinator,{...base,itemId:'TEST-COST-PRICED',useInQuotations:true,costPrice:'20000'});
 await repo.createCatalogueItem(coordinator,{...base,itemId:'TEST-COST-PENDING',useInQuotations:true,costPrice:null});
 assert.equal(priced.rate_key,'TEST-COST-PRICED');
 await assert.rejects(repo.createCatalogueItem(coordinator,{...base,itemId:'test-cost-priced',useInQuotations:true}),/already recorded/);

 const m=await repo.list();
 assert.ok(m.items.some((i:any)=>i.key==='TEST-COST-PRICED'),'offered in the BOQ product list');
 const rate=m.rates.find((r:any)=>r.key==='TEST-COST-PRICED');
 assert.equal(rate.pricing_basis,'cost');assert.equal(rate.default_category,'other');assert.equal(rate.status,'Active');
 assert.equal(m.rates.find((r:any)=>r.key==='TEST-COST-PENDING').status,'Needs Rate');
 assert.ok(m.rates.filter((r:any)=>!r.key.startsWith('TEST-COST-')).every((r:any)=>r.default_category==null),'existing items keep no default category');

 const survey=(products:{kind:'item';key:string;qty:string}[])=>surveySchema.parse({family:'direct-product',customerId:3,siteName:'Isolated buying-price fixture',siteCode:'COST',location:'',panelQty:0,panelWattage:'0',structure:'L1',dcMetres:'0',earth25:'0',earth6:'0',earth10:'0',inverter:'Products',batteryKwh:0,brands:{},smartMeter:false,genset:false,preparedBy:'Fixture',directProducts:products});
 const boq=calculate(survey([{kind:'item',key:'TEST-COST-PRICED',qty:'2'},{kind:'item',key:'TEST-COST-PENDING',qty:'1'}]),m as any);
 const line=boq.lines.find(l=>l.key==='TEST-COST-PRICED')!;
 assert.equal(line.sellingPrice,undefined);assert.equal(line.defaultCategory,'other');assert.equal(line.total,'40000');
 assert.ok(boq.warnings.some((w:string)=>/TEST-COST-PENDING: rate marked Needs Rate/.test(w)));

 const row=(await db.pool.query('SELECT version,policy FROM standard_commercial_policy_versions ORDER BY version DESC LIMIT 1')).rows[0],policy={...row.policy,version:row.version};
 assert.equal(policy.itemCategories['TEST-COST-PRICED'],undefined,'not classified by Management');
 const input=pricingSchema.parse({boqRevisionId:randomUUID(),presentation:'Full Breakup',taxMode:'Show Sales Tax Separately',preparedBy:'Fixture'});
 const factor=(category:string)=>new Decimal(policy.markups[category]).add(5).div(100).add(1);
 const quote=price(boq,'COST-R0',input,{...policy,costUpliftPercent:'5',preapprovedCostDiscountPercent:'5'});
 const sold=quote.itemPricing!.find(l=>l.key==='TEST-COST-PRICED')!;
 assert.equal(sold.category,'other');assert.equal(sold.markup,policy.markups.other);assert.equal(sold.cost,'40000');
 assert.equal(new Decimal(sold.beforeTax).toString(),new Decimal(40000).mul(factor('other')).toString(),'cost plus the other-category markup and uplift');
 assert.notEqual(quote.discountStrategy!.items.find(i=>i.key==='TEST-COST-PRICED')!.approvedAllowance,'0','a costed item keeps its pre-approved discount allowance');
 assert.equal(quote.itemPricing!.find(l=>l.key==='TEST-COST-PENDING')!.beforeTax,'0');

 // A Management classification overrides the default category.
 const classified=price(boq,'COST-R1',input,{...policy,itemCategories:{...policy.itemCategories,'TEST-COST-PRICED':'structure'}});
 const structure=classified.itemPricing!.find(l=>l.key==='TEST-COST-PRICED')!;
 assert.equal(structure.category,'structure');assert.equal(structure.markup,policy.markups.structure);
 // Legacy costed items with no classification are still refused, as before.
 const legacy={...boq,lines:boq.lines.map(l=>l.key==='TEST-COST-PRICED'?{...l,defaultCategory:undefined}:l)};
 assert.throws(()=>price(legacy,'COST-R2',input,policy),/Commercial classification required/);

 // A later buying price is a new rate version: new BOQs use it, the earlier snapshot keeps its cost.
 const pending=m.rates.find((r:any)=>r.key==='TEST-COST-PENDING');
 await repo.save(coordinator,'rates','TEST-COST-PENDING',pending.version,{rate:'1200',status:'Active',notes:'Buying cost per unit before sales tax.'});
 const repriced=calculate(survey([{kind:'item',key:'TEST-COST-PENDING',qty:'3'}]),await repo.list() as any);
 assert.equal(repriced.lines[0].total,'3600');assert.equal(repriced.lines[0].defaultCategory,'other');
 assert.equal(boq.lines.find(l=>l.key==='TEST-COST-PENDING')!.total,'0');
 assert.equal((await db.pool.query("SELECT count(*)::int n FROM audit_log WHERE user_id=$1 AND action LIKE 'master.catalogue-item.created:%costPrice%'",[coordinator])).rows[0].n,2);

 // An Item ID added earlier without a price link joins quotations later with a buying price.
 const older=await repo.createCatalogueItem(coordinator,{...base,itemId:'TEST-COST-LATER'});
 assert.equal(older.rate_key,null);
 await assert.rejects(repo.enableQuotationUse(inventory,{itemId:'TEST-COST-LATER',version:1,costPrice:'500'}),/Only Coordination or Admin/);
 await assert.rejects(repo.enableQuotationUse(coordinator,{itemId:'TEST-COST-LATER',version:2,costPrice:'500'}),/changed/);
 assert.deepEqual(await repo.enableQuotationUse(coordinator,{itemId:'TEST-COST-LATER',version:1,costPrice:'500'}),{item_id:'TEST-COST-LATER',version:2});
 await assert.rejects(repo.enableQuotationUse(coordinator,{itemId:'TEST-COST-LATER',version:2,costPrice:null}),/already priced/);
 const linked=(await db.pool.query('SELECT rate_key,payload FROM inventory_catalogue_final_current WHERE item_id=$1',['TEST-COST-LATER'])).rows[0];
 assert.equal(linked.rate_key,'TEST-COST-LATER');assert.equal(linked.payload.rateLinkPending,undefined);
 const later=calculate(survey([{kind:'item',key:'TEST-COST-LATER',qty:'4'}]),await repo.list() as any);
 assert.equal(later.lines[0].total,'2000');assert.equal(later.lines[0].defaultCategory,'other');assert.equal(later.lines[0].sellingPrice,undefined);
 }finally{await db.close();}
});
