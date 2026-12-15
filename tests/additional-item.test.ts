import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Decimal} from 'decimal.js';
import {testDatabase} from './database.js';
import {MastersRepository} from '../server/masters/repository.js';
import {surveySchema} from '../server/boq/schema.js';
import {calculate} from '../server/boq/engine.js';
import {price,quote} from '../server/commercial/engine.js';
import {pricingSchema} from '../server/commercial/schema.js';
import {requireDatabaseAdditionalItem} from '../server/orders/direct-sale-additional-item.js';

// Owner request, 15 December 2026: Direct Product Sale gets the additional costing item, with an Item ID and a
// selling price; Confirm Sale needs the Item ID in the Items database with an approved rate.
test('Direct Product Sale additional item: Item ID, selling price, default category and the Confirm Sale check',async()=>{
 const db=await testDatabase();try{
 const m=await new MastersRepository(db.pool).list();
 const policyRow=(await db.pool.query("SELECT version,policy FROM standard_commercial_policy_versions ORDER BY version DESC LIMIT 1")).rows[0];const policy={...policyRow.policy,version:policyRow.version};
 const stock=(m.catalogue as any[]).find(i=>i.rate_key&&(m.rates as any[]).some(r=>r.key===i.rate_key&&r.rate!==null&&r.status==='Active'&&r.pricing_basis!=='selling'&&!r.default_category));
 assert.ok(stock,'fixture needs a catalogue item with an approved rate');
 const extra={description:'Customer cable tray',specification:'Hot-dip galvanised',qty:'2',unit:'Nos',unitCost:'1000',taxRate:'18' as const,itemId:stock.item_id,priceBasis:'selling' as const};
 const s=surveySchema.parse({family:'direct-product',customerId:3,siteName:'Additional item fixture',siteCode:'EXTRA',location:'',panelQty:0,panelWattage:'0',structure:'L1',dcMetres:'0',earth25:'0',earth6:'0',earth10:'0',inverter:'Products',batteryKwh:0,brands:{},smartMeter:false,genset:false,preparedBy:'Fixture',directProducts:[{kind:'item',key:'Extra Smart Meter',qty:'1'}],additionalItem:extra});

 // The BOQ keeps the entered values and records the stock identity; the database is not consulted for price.
 const b=calculate(s,m as any);
 const line=b.lines.find(l=>l.key==='Additional Item')!;
 assert.equal(line.total,'2000');assert.equal(line.sellingPrice,true);assert.equal(line.itemId,stock.item_id);assert.equal(line.description,'Customer cable tray');
 assert.equal(b.directProductGroups!.at(-1)!.components[0].key,'Additional Item');
 assert.equal(new Decimal(b.total).toString(),new Decimal(b.lines.find(l=>l.key==='Extra Smart Meter')!.total).add(2000).toString());

 // No category chosen: priced as "Everything else"; a selling price gets no markup.
 for(const taxMode of ['Tax Included','Show Sales Tax Separately'] as const){
  const p=price(b,'EXTRA-R0',pricingSchema.parse({boqRevisionId:randomUUID(),presentation:'Full Breakup',taxMode,preparedBy:'Fixture'}),policy);
  const priced=p.itemPricing!.find(l=>l.key==='Additional Item')!;
  assert.equal(priced.category,'other');assert.equal(priced.markup,'0');assert.equal(new Decimal(priced.beforeTax).toString(),'2000');
  assert.equal(p.input.additionalCategory,'other');
  assert.equal(p.rows.find(r=>r.key==='additional')!.markup,'0');
  const q=quote(p,b,{pricingId:randomUUID(),quotedDate:'2026-12-15',validity:'7 days',proposedBy:'Fixture',discount:'0'});
  assert.equal(q.lines.at(-1)!.description,'Customer cable tray');assert.equal(q.lines.at(-1)!.qty,'2');
  assert.equal(q.lines.reduce((sum,l)=>sum.add(l.amount??0),new Decimal(0)).toFixed(2),taxMode==='Tax Included'?p.total:p.subtotal);
 }
 // A chosen category is kept.
 assert.equal(price(b,'EXTRA-R0',pricingSchema.parse({boqRevisionId:randomUUID(),presentation:'Full Breakup',taxMode:'Tax Included',preparedBy:'Fixture',additionalCategory:'structure'}),policy).itemPricing!.find(l=>l.key==='Additional Item')!.category,'structure');
 // Older BOQs without a price basis keep the buying-cost meaning: markup is added.
 const cost=calculate({...s,additionalItem:{...extra,priceBasis:undefined}},m as any);
 assert.equal(cost.lines.find(l=>l.key==='Additional Item')!.sellingPrice,undefined);
 assert.equal(price(cost,'EXTRA-R0',pricingSchema.parse({boqRevisionId:randomUUID(),presentation:'Full Breakup',taxMode:'Tax Included',preparedBy:'Fixture'}),policy).itemPricing!.find(l=>l.key==='Additional Item')!.markup,policy.markups.other);

 // A new Item ID stays in this document only.
 const fresh=calculate({...s,additionalItem:{...extra,itemId:'NEW-ITEM-NOT-IN-DATABASE'}},m as any);
 assert.equal(fresh.lines.find(l=>l.key==='Additional Item')!.itemId,undefined);
 assert.ok(fresh.warnings.some(w=>/NEW-ITEM-NOT-IN-DATABASE is not in the Items database/.test(w)));

 // Confirm Sale check (Direct Product Sale only).
 await requireDatabaseAdditionalItem(db.pool,b);
 await assert.rejects(requireDatabaseAdditionalItem(db.pool,fresh),/is not in the Items database/);
 await assert.rejects(requireDatabaseAdditionalItem(db.pool,calculate({...s,additionalItem:{...extra,itemId:undefined}},m as any)),/has no Item ID/);
 const stale={...b,lines:b.lines.map(l=>l.key==='Additional Item'?{...l,itemId:undefined}:l)};
 await assert.rejects(requireDatabaseAdditionalItem(db.pool,stale),/added to the Items database after this quotation/);
 await requireDatabaseAdditionalItem(db.pool,{...fresh,survey:{...fresh.survey,family:'bess-only'}});
 await requireDatabaseAdditionalItem(db.pool,{...b,survey:{...b.survey,additionalItem:undefined}});
 }finally{await db.close();}
});
