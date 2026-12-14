import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {testDatabase} from './database.js';
import {MastersRepository} from '../server/masters/repository.js';
import {surveySchema} from '../server/boq/schema.js';
import {calculate} from '../server/boq/engine.js';
import {price} from '../server/commercial/engine.js';
import {pricingSchema} from '../server/commercial/schema.js';

// Items saved as selling-price items (migration 323, owner request 10 December 2026) keep that basis after new
// items moved to a buying price (migration 324, owner confirmation 14 December 2026): the price later entered
// for them is a selling price, quoted as entered with no markup, once Management approves it (migration 325).
test('items saved earlier with a selling price are quoted at that price once Management approves it',async()=>{
 const db=await testDatabase();try{
 const coordinator=randomUUID(),management=randomUUID();
 for(const [id,role] of [[coordinator,'Coordinator'],[management,'Management']])await db.pool.query('INSERT INTO users(id,email,display_name,password_hash,role) VALUES($1,$2,$3,$4,$3)',[id,id+'@example.test',role,'not-a-login-hash']);
 // Rows as the 10 December flow stored them.
 const saved=async(key:string,rate:string|null)=>{
  await db.pool.query("INSERT INTO item_master(key,unit,display_name,item_group,pricing_basis) VALUES($1,'LS',$2,'Services','selling')",[key,'Fixture service']);
  await db.pool.query("INSERT INTO item_spec_versions(key,version,specification,status,notes,created_by) VALUES($1,1,NULL,'Needs review','Fixture',$2)",[key,coordinator]);
  await db.pool.query('INSERT INTO rate_versions(key,version,rate,status,notes,created_by) VALUES($1,1,$2,$3,$4,$5)',[key,rate??'0',rate===null?'Needs Rate':'Active',rate===null?'Selling price pending.':'Selling price per unit before sales tax.',coordinator]);
 };
 await saved('TEST-SELL-PRICED','25000');await saved('TEST-SELL-PENDING',null);
 const repo=new MastersRepository(db.pool),m=await repo.list();
 assert.equal(m.rates.find((r:any)=>r.key==='TEST-SELL-PRICED').pricing_basis,'selling');

 const survey=(products:{kind:'item';key:string;qty:string}[])=>surveySchema.parse({family:'direct-product',customerId:3,siteName:'Isolated selling-price fixture',siteCode:'SELL',location:'',panelQty:0,panelWattage:'0',structure:'L1',dcMetres:'0',earth25:'0',earth6:'0',earth10:'0',inverter:'Products',batteryKwh:0,brands:{},smartMeter:false,genset:false,preparedBy:'Fixture',directProducts:products});
 assert.throws(()=>calculate(survey([{kind:'item',key:'TEST-SELL-PENDING',qty:'1'}]),m as any),/waiting for Management approval or has not been entered/);
 const boq=calculate(survey([{kind:'item',key:'TEST-SELL-PRICED',qty:'2'},{kind:'item',key:'Extra Smart Meter',qty:'1'}]),m as any);
 const pricedLine=boq.lines.find(l=>l.key==='TEST-SELL-PRICED')!;
 assert.equal(pricedLine.sellingPrice,true);assert.equal(pricedLine.total,'50000');
 assert.equal(boq.lines.find(l=>l.key==='Extra Smart Meter')!.sellingPrice,undefined);

 const row=(await db.pool.query('SELECT version,policy FROM standard_commercial_policy_versions ORDER BY version DESC LIMIT 1')).rows[0],policy={...row.policy,version:row.version};
 assert.equal(policy.itemCategories['TEST-SELL-PRICED'],undefined,'no Management classification is needed');
 const quote=price(boq,'SELL-R0',pricingSchema.parse({boqRevisionId:randomUUID(),presentation:'Full Breakup',taxMode:'Show Sales Tax Separately',preparedBy:'Fixture'}),{...policy,costUpliftPercent:'5',preapprovedCostDiscountPercent:'5'});
 const sold=quote.itemPricing!.find(l=>l.key==='TEST-SELL-PRICED')!,meter=quote.itemPricing!.find(l=>l.key==='Extra Smart Meter')!;
 assert.equal(sold.beforeTax,'50000');assert.equal(sold.markup,'0');assert.equal(sold.category,'other');
 assert.ok(Number(meter.beforeTax)>Number(meter.cost),'costed items still receive markup');
 assert.equal(quote.discountStrategy!.items.find(i=>i.key==='TEST-SELL-PRICED')!.approvedAllowance,'0');

 // The price entered later goes to Management; once approved it is a new rate version on the selling basis.
 const pending=m.rates.find((r:any)=>r.key==='TEST-SELL-PENDING');
 await assert.rejects(repo.save(coordinator,'rates','TEST-SELL-PENDING',pending.version,{rate:'1200',status:'Active',notes:'Direct'}),/needs Management approval/);
 const request=await repo.requestItemPrice(coordinator,{key:'TEST-SELL-PENDING',version:pending.version,price:'1200'});
 assert.equal((await repo.pendingItemPrices(management)).find((r:any)=>r.key==='TEST-SELL-PENDING')!.basis,'Selling');
 await repo.decideItemPrice(management,request.id,{decision:'Approved'});
 const repriced=calculate(survey([{kind:'item',key:'TEST-SELL-PENDING',qty:'3'}]),await repo.list() as any);
 assert.equal(repriced.lines[0].total,'3600');assert.equal(repriced.lines[0].sellingPrice,true);
 }finally{await db.close();}
});
