import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Decimal} from 'decimal.js';
import {testDatabase} from './database.js';
import {MastersRepository} from '../server/masters/repository.js';
import {surveySchema} from '../server/boq/schema.js';
import {calculate} from '../server/boq/engine.js';
import {price,quote} from '../server/commercial/engine.js';
import {pricingSchema,quotationSchema} from '../server/commercial/schema.js';
import {requireDatabaseAdditionalItem} from '../server/orders/direct-sale-additional-item.js';

// Owner request, 15 December 2026: a Direct Product Sale quotation is editable for that document only: wording,
// selling prices, added rows (existing or new Item ID), rows shown with one price, and remarks.
test('Direct Product Sale document edits: prices, added rows, one-price rows and remarks',async()=>{
 const db=await testDatabase();try{
 const m=await new MastersRepository(db.pool).list();
 const policyRow=(await db.pool.query("SELECT version,policy FROM standard_commercial_policy_versions ORDER BY version DESC LIMIT 1")).rows[0];const policy={...policyRow.policy,version:policyRow.version};
 const stock=(m.catalogue as any[]).find(i=>i.rate_key&&!/^(HYB-|BAT-|CH-BMS-|BMS-)/.test(i.rate_key)&&i.rate_key!=='Extra Smart Meter'&&(m.rates as any[]).some(r=>r.key===i.rate_key&&r.rate!==null&&Number(r.rate)>0&&r.status==='Active'&&r.pricing_basis!=='selling'&&!r.default_category));
 assert.ok(stock,'fixture needs a catalogue item with an approved buying price');
 const cost=(m.rates as any[]).find(r=>r.key===stock.rate_key).rate;
 const base={family:'direct-product',customerId:3,siteName:'Document fixture',siteCode:'DOC',location:'',panelQty:0,panelWattage:'0',structure:'L1',dcMetres:'0',earth25:'0',earth6:'0',earth10:'0',inverter:'Products',batteryKwh:0,brands:{},smartMeter:false,genset:false,preparedBy:'Fixture'};
 const s=surveySchema.parse({...base,directProducts:[
  {kind:'item',key:'Extra Smart Meter',qty:'3',unitPrice:'5000',description:'Smart energy meter, three phase'},
  {kind:'custom',key:stock.item_id,qty:'2',unit:'PCS',unitPrice:'1000',description:'Accessories from stock',withPrevious:true},
  {kind:'custom',key:'NEW-DOC-ITEM',qty:'1',unit:'JOB',unitPrice:'25000',description:'Installation, commissioning and transport'},
 ]});
 const b=calculate(s,m as any);
 const meter=b.lines.find(l=>l.key==='Extra Smart Meter')!,known=b.lines.find(l=>l.key==='Document item 2')!,fresh=b.lines.find(l=>l.key==='Document item 3')!;
 // The cost stays the database cost; the entered price is kept beside it.
 assert.equal(meter.sellingPriceOverride,'5000');assert.equal(meter.documentDescription,'Smart energy meter, three phase');
 assert.equal(known.itemId,stock.item_id);assert.equal(known.rate,new Decimal(cost).toString());assert.equal(known.sellingPriceOverride,'1000');assert.equal(known.documentItem,true);
 assert.equal(fresh.itemId,undefined);assert.equal(fresh.sellingPrice,true);assert.equal(fresh.total,'25000');
 assert.ok(b.warnings.some(w=>/NEW-DOC-ITEM: Item ID is not in the Items database/.test(w)));
 assert.equal(b.directProductGroups!.length,2);assert.equal(b.directProductGroups![0].components.length,2);assert.equal((b.directProductGroups![0] as any).combined,true);

 const p=price(b,'DOC-R0',pricingSchema.parse({boqRevisionId:randomUUID(),presentation:'Full Breakup',taxMode:'Show Sales Tax Separately',preparedBy:'Fixture'}),policy);
 const priced=(key:string)=>p.itemPricing!.find(l=>l.key===key)!;
 assert.equal(new Decimal(priced('Extra Smart Meter').beforeTax).toString(),'15000');assert.equal(priced('Extra Smart Meter').priceOverride,true);
 assert.equal(new Decimal(priced('Document item 2').beforeTax).toString(),'2000');assert.equal(priced('Document item 2').cost,new Decimal(cost).mul(2).toString());
 assert.equal(new Decimal(priced('Document item 3').beforeTax).toString(),'25000');assert.equal(priced('Document item 3').category,'other');
 assert.equal(p.documentEdits,true);
 assert.equal(new Decimal(p.subtotal).toString(),'42000');
 for(const item of p.discountStrategy?.items??[])assert.equal(item.approvedAllowance,'0','a price set in the document has no pre-approved discount');

 const qi=quotationSchema.parse({pricingId:randomUUID(),quotedDate:'2026-12-15',validity:'7 days',proposedBy:'Fixture',discount:'0',remarks:['Payment 100% at the time of order.','  ','Warranty as per manufacturer.']});
 assert.deepEqual(qi.remarks,['Payment 100% at the time of order.','Warranty as per manufacturer.']);
 const q=quote(p,b,qi);
 assert.equal(q.lines.length,3);
 assert.equal(q.lines[0].description,'Smart energy meter, three phase');assert.equal(q.lines[1].description,'Accessories from stock');assert.equal(q.lines[2].description,'Installation, commissioning and transport');
 assert.equal(q.lines[0].span,2);assert.equal(q.lines[1].amount,undefined);assert.equal(q.lines[0].amount,'17000.00');
 assert.equal(q.lines.reduce((sum,l)=>sum.add(l.amount??0),new Decimal(0)).toFixed(2),p.subtotal);
 assert.ok(q.notes.includes('Warranty as per manufacturer.'));
 assert.equal(quotationSchema.parse({pricingId:randomUUID(),quotedDate:'2026-12-15',validity:'7 days',proposedBy:'Fixture',remarks:['', ' ']}).remarks,undefined);

 // Confirm Sale waits for the new Item ID to reach the Items database.
 await assert.rejects(requireDatabaseAdditionalItem(db.pool,b),/NEW-DOC-ITEM \(Installation, commissioning and transport\) is not in the Items database/);
 const ready=calculate({...s,directProducts:s.directProducts!.slice(0,2)},m as any);
 await requireDatabaseAdditionalItem(db.pool,ready);

 // Unchanged rows price as before; invalid edits are refused.
 const plain=calculate(surveySchema.parse({...base,directProducts:[{kind:'item',key:'Extra Smart Meter',qty:'3'}]}),m as any);
 assert.equal(plain.lines[0].sellingPriceOverride,undefined);
 assert.equal(price(plain,'DOC-R0',pricingSchema.parse({boqRevisionId:randomUUID(),presentation:'Full Breakup',taxMode:'Tax Included',preparedBy:'Fixture'}),policy).documentEdits,undefined);
 assert.throws(()=>calculate(surveySchema.parse({...base,directProducts:[{kind:'bess',key:'6-10',qty:'1',unitPrice:'1'}]}),m as any),/BESS package uses its approved prices/);
 assert.throws(()=>calculate(surveySchema.parse({...base,directProducts:[{kind:'item',key:'Extra Smart Meter',qty:'1',unitPrice:'5000'},{kind:'item',key:'Extra Smart Meter',qty:'1',unitPrice:'6000'}]}),m as any),/listed twice with different prices/);
 assert.throws(()=>calculate(surveySchema.parse({...base,directProducts:[{kind:'custom',key:'X',qty:'1'}]}),m as any),/description, unit and selling price/);
 }finally{await db.close();}
});
