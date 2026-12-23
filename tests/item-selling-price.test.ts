import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {Decimal} from 'decimal.js';
import request from 'supertest';
import {createApp} from '../server/app.js';
import {readConfig} from '../server/config.js';
import {digest} from '../server/auth/crypto.js';
import {testDatabase} from './database.js';
import {MastersRepository} from '../server/masters/repository.js';
import {itemSellingPrice} from '../server/masters/coordinator-view.js';
import {surveySchema} from '../server/boq/schema.js';
import {calculate} from '../server/boq/engine.js';
import {price} from '../server/commercial/engine.js';
import {pricingSchema} from '../server/commercial/schema.js';

// Owner request, 23 December 2026: Coordination answers price questions from Databases -> Item Descriptions. The page
// shows the standard quotation price of one unit; cost, markup and supplier rates never reach a Coordinator's browser.
const policy={version:1,markups:{solar:'10',structure:'10',earthing:'10',bess:'30',other:'25'},costUpliftPercent:'5',itemCategories:{BOX:'other','Solar PV Modules':'solar'}} as any;
const item=(over:any={})=>({item_id:'T',rate_key:'BOX',payload:{itemGroup:'AC / DC Boxes',category:'Boxes',...over}});
const rate=(over:any={})=>({key:'BOX',rate:'1320.0000',status:'Active',unit:'NOS',pricing_basis:'cost',default_category:null,...over});

test('one unit is priced with the quotation markup and tax, and an unreliable price gives a reason instead',()=>{
 assert.deepEqual(itemSellingPrice(item(),rate(),policy),{beforeTax:'1716.00',taxRate:'18',afterTax:'2024.88',per:'No.'});
 assert.deepEqual(itemSellingPrice(item({itemGroup:'Solar Panels'}),rate({key:'Solar PV Modules',rate:'100',unit:'W'}),policy),{beforeTax:'115.00',taxRate:'10',afterTax:'126.50',per:'watt'});
 assert.deepEqual(itemSellingPrice(item(),rate({key:'SELL',pricing_basis:'selling',rate:'500',unit:'m'}),policy),{beforeTax:'500.00',taxRate:'18',afterTax:'590.00',per:'metre'});
 assert.equal((itemSellingPrice(item(),rate({unit:'To confirm'}),policy) as any).per,null);
 const reason=(i:any,r:any,p:any=policy)=>(itemSellingPrice(i,r,p) as {reason:string}).reason;
 assert.equal(reason({...item(),rate_key:null},undefined),'Not in quotations');
 assert.equal(reason({...item({itemGroup:'PT / Services'}),rate_key:null},undefined),'Depends on the project');
 assert.equal(reason(item(),rate({status:'Needs Rate'})),'Rate not approved yet');
 assert.equal(reason(item(),rate({status:'Needs Rate',default_category:'other'})),'No approved price yet');
 assert.equal(reason(item(),rate({rate:null})),'No rate entered');
 assert.equal(reason(item(),rate({status:'Inactive'})),'No rate in use for this item');
 assert.equal(reason(item({itemGroup:'C&I BESS parts'}),rate({rate:'1'})),'Priced in C&I proposals');
 assert.equal(reason(item(),rate({key:'UNSORTED'})),'Markup not set by Management');
 assert.equal(reason(item(),rate(),null),'Markup not set by Management');
});

test('a Coordinator receives selling prices equal to a real quotation and no cost, markup or supplier rate',async()=>{
 const db=await testDatabase();try{
  const cookies:Record<string,string>={},users:Record<string,string>={};
  for(const role of ['Coordinator','Management']){
   const id=users[role]=randomUUID(),token=randomBytes(32).toString('base64url');
   await db.pool.query("INSERT INTO users(id,email,display_name,password_hash,role) VALUES($1,$2,$3,'unused',$3)",[id,id+'@example.test',role]);
   await db.pool.query("INSERT INTO auth_sessions(token_hash,user_id,csrf_token,expires_at) VALUES($1,$2,$3,now()+interval '1 hour')",[digest(token),id,randomUUID()]);
   cookies[role]=`pz_session=${token}`;
  }
  await db.pool.query("INSERT INTO restricted_cost_access(user_id,granted_reason) VALUES($1,'Explicit isolated test capability')",[users.Management]);
  const repo=new MastersRepository(db.pool);
  await repo.createCatalogueItem(users.Coordinator,{itemId:'TEST-LEAK',commercialDescription:'Leak fixture',itemGroup:'Accessories',unit:'piece',useInQuotations:true,costPrice:'7654321'});
  const app=createApp(db.pool,readConfig({NODE_ENV:'test',APP_ORIGIN:'http://localhost:3000',DATABASE_URL:db.url,ADMIN_SETUP_TOKEN:'item-selling-price-test-setup-long-token'}));
  const get=async(role:string)=>(await request(app).get('/api/masters').set('Cookie',cookies[role]).expect(200)).body;
  const body=await get('Coordinator'),full=await repo.list();

  // Nothing that holds or explains a cost is in the answer, at any depth.
  const banned=new Set(['rate','cost','costPrice','markup','markups','margin','profit','policy','notes','reviewNotes','costUpliftPercent','itemCategories','preapprovedCostDiscountPercent']);
  const visit=(value:any,path:string)=>{if(Array.isArray(value))value.forEach((v,i)=>visit(v,`${path}[${i}]`));else if(value&&typeof value==='object')for(const [k,v] of Object.entries(value)){assert(!banned.has(k),`${path}.${k} reaches the Coordinator`);visit(v,`${path}.${k}`);}};
  for(const key of ['rates','rules','items','catalogue','engineeringProfiles','itemAliases','priceRequests'])visit(body[key],key);
  assert.deepEqual(body.rules,[]);assert.deepEqual(body.engineeringProfiles,[]);
  // One item's selling price can equal another item's cost by chance, so the search leaves the selling prices out.
  const text=JSON.stringify({...body,catalogue:body.catalogue.map(({sellingPrice:_price,...rest}:any)=>rest)});
  assert(!JSON.stringify(body).includes('7654321'),'a buying price waiting for approval stays out');
  assert.equal(body.priceRequests.find((r:any)=>r.key==='TEST-LEAK').price,undefined);
  // Every distinctive buying rate in the rate master is absent as a number too (a selling-basis rate is the price itself).
  for(const r of full.rates.filter((r:any)=>r.rate&&r.pricing_basis==='cost'&&Number(r.rate)>1000))
   for(const form of [String(r.rate),new Decimal(r.rate).toFixed(2)])assert(!text.includes(`"${form}"`),`${r.key} rate reaches the Coordinator`);

  // The figure is the one a quotation gives for one unit of the same item, for every priced catalogue item sold as a product.
  const row=(await db.pool.query('SELECT version,policy FROM standard_commercial_policy_versions ORDER BY version DESC LIMIT 1')).rows[0];
  const priced=body.catalogue.filter((i:any)=>i.sellingPrice.beforeTax);assert(priced.length>50,`${priced.length} items priced`);
  assert(priced.some((i:any)=>i.sellingPrice.taxRate==='10'),'solar panels use their own tax rate');
  let compared=0;
  for(const i of priced){
   let boq;try{boq=calculate(surveySchema.parse({family:'direct-product',customerId:3,siteName:'Price fixture',siteCode:'PRICE',location:'',panelQty:0,panelWattage:'0',structure:'L1',dcMetres:'0',earth25:'0',earth6:'0',earth10:'0',inverter:'Products',batteryKwh:0,brands:{},smartMeter:false,genset:false,preparedBy:'Fixture',directProducts:[{kind:'item',key:i.item_id,qty:'1'}]}),full as any);}catch{continue;}
   const quote=price(boq,'PRICE-R0',pricingSchema.parse({boqRevisionId:randomUUID(),presentation:'Full Breakup',taxMode:'Show Sales Tax Separately',preparedBy:'Fixture'}),{...row.policy,version:row.version});
   assert.equal(new Decimal(quote.itemPricing![0].beforeTax).toFixed(2),i.sellingPrice.beforeTax,i.item_id);
   assert.equal(quote.itemPricing![0].taxRate,i.sellingPrice.taxRate,i.item_id);compared++;
  }
  assert(compared>50,`${compared} items compared with a quotation`);
  assert(body.catalogue.every((i:any)=>i.sellingPrice.beforeTax||i.sellingPrice.reason),'every item has a price or a reason');

  // Management keeps its rates; the Coordinator's screens keep the item list, units and brands they choose from.
  const management=await get('Management');
  assert(management.rates.some((r:any)=>Number(r.rate)>0));assert(management.rules.length>0);
  assert.equal(body.catalogue.length,full.catalogue.length);assert.equal(body.items.length,full.items.length);assert.equal(body.brands.length,full.brands.length);
 }finally{await db.close();}
});
