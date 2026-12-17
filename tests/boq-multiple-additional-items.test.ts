import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Decimal} from 'decimal.js';
import {testDatabase} from './database.js';
import {MastersRepository} from '../server/masters/repository.js';
import {surveySchema} from '../server/boq/schema.js';
import {calculate} from '../server/boq/engine.js';
import {additionalItemsOf,isAdditionalItemKey} from '../server/boq/additional-item.js';
import {price,quote} from '../server/commercial/engine.js';
import {pricingSchema} from '../server/commercial/schema.js';
import {requireDatabaseAdditionalItem} from '../server/orders/direct-sale-additional-item.js';

// Owner request, 17 December 2026: Solar Hybrid, BESS Only and Direct Product Sale BOQs can carry several additional
// items ("Add another item"), as C&I does. BOQs saved with one item (additionalItem) read and price as before.
const item=(description:string,unitCost:string,extra:Record<string,unknown>={})=>({description,specification:'',qty:'2',unit:'Nos',unitCost,taxRate:'18' as const,priceBasis:'selling' as const,...extra});

test('additionalItemsOf reads the single and the list form',()=>{
 assert.deepEqual(additionalItemsOf(undefined),[]);
 assert.deepEqual(additionalItemsOf({}),[]);
 const one=item('Cable tray','1000');
 assert.deepEqual(additionalItemsOf({additionalItem:one} as any),[one]);
 assert.deepEqual(additionalItemsOf({additionalItems:[one,one]} as any),[one,one]);
 assert.ok(isAdditionalItemKey('Additional Item'));assert.ok(isAdditionalItemKey('Additional Item 3'));
 assert.ok(!isAdditionalItemKey('Additional Items'));assert.ok(!isAdditionalItemKey('Additional Item x'));
});

test('several additional items: BOQ lines, quotation rows, totals and the Confirm Sale check',async()=>{
 const db=await testDatabase();try{
 const m=await new MastersRepository(db.pool).list();
 const policyRow=(await db.pool.query("SELECT version,policy FROM standard_commercial_policy_versions ORDER BY version DESC LIMIT 1")).rows[0];const policy={...policyRow.policy,version:policyRow.version};
 const stock=(m.catalogue as any[]).find(i=>i.rate_key&&(m.rates as any[]).some(r=>r.key===i.rate_key&&r.rate!==null&&r.status==='Active'&&r.pricing_basis!=='selling'&&!r.default_category));
 assert.ok(stock,'fixture needs a catalogue item with an approved rate');
 const brand=(c:string)=>m.brands.find(b=>b.category===c&&b.status==='Active')!.id;
 const pricingInput=(taxMode:'Tax Included'|'Show Sales Tax Separately',presentation:'Full Breakup'|'Basic Breakup'|'No Breakup'='Full Breakup')=>pricingSchema.parse({boqRevisionId:randomUUID(),presentation,taxMode,preparedBy:'Fixture'});
 const quotation={pricingId:randomUUID(),quotedDate:'2026-12-17',validity:'7 days',proposedBy:'Fixture',discount:'0'};
 const sum=(lines:{amount?:string}[])=>lines.reduce((s,l)=>s.add(l.amount??0),new Decimal(0)).toFixed(2);

 // Direct Product Sale: each item is its own BOQ line and quotation row.
 const direct=surveySchema.parse({family:'direct-product',customerId:3,siteName:'Several items',siteCode:'EXTRA2',location:'',panelQty:0,panelWattage:'0',structure:'L1',dcMetres:'0',earth25:'0',earth6:'0',earth10:'0',inverter:'Products',batteryKwh:0,brands:{},smartMeter:false,genset:false,preparedBy:'Fixture',directProducts:[{kind:'item',key:'Extra Smart Meter',qty:'1'}],additionalItems:[item('Cable tray','1000',{itemId:stock.item_id}),item('Civil works','2500',{itemId:stock.item_id})]});
 const b=calculate(direct,m as any);
 const extras=b.lines.filter(l=>isAdditionalItemKey(l.key));
 assert.deepEqual(extras.map(l=>[l.key,l.description,l.total,l.itemId]),[['Additional Item','Cable tray','2000',stock.item_id],['Additional Item 2','Civil works','5000',stock.item_id]]);
 assert.deepEqual(b.directProductGroups!.slice(-2).map(g=>[g.id,g.components[0].key]),[['additional','Additional Item'],['additional-2','Additional Item 2']]);
 for(const taxMode of ['Tax Included','Show Sales Tax Separately'] as const){
  const p=price(b,'EXTRA2-R0',pricingInput(taxMode),policy);
  assert.deepEqual(p.itemPricing!.filter(l=>l.group==='additional').map(l=>[l.key,l.category,new Decimal(l.beforeTax).toString()]),[['Additional Item','other','2000'],['Additional Item 2','other','5000']]);
  const q=quote(p,b,quotation);
  assert.deepEqual(q.lines.slice(-2).map(l=>l.description),['Cable tray','Civil works']);
  assert.equal(sum(q.lines),taxMode==='Tax Included'?p.total:p.subtotal);
 }
 await requireDatabaseAdditionalItem(db.pool,b);
 const fresh=calculate({...direct,additionalItems:[direct.additionalItems![0],{...direct.additionalItems![1],itemId:'NEW-SECOND-ITEM'}]},m as any);
 assert.ok(fresh.warnings.some(w=>/Additional item 2: Item ID NEW-SECOND-ITEM is not in the Items database/.test(w)));
 await assert.rejects(requireDatabaseAdditionalItem(db.pool,fresh),/NEW-SECOND-ITEM \(Civil works\) is not in the Items database/);

 // Solar Hybrid: every item gets its own Full Breakup row; one item prices exactly as the older single form.
 const hybrid=surveySchema.parse({customerId:3,siteName:'Several items hybrid',siteCode:'EXTRA3',location:'',panelQty:20,panelWattage:'550',structure:'Elevated',dcMetres:'100',earth25:'20',earth6:'30',earth10:'30',inverter:'12 kW',batteryKwh:20,smartMeter:false,genset:false,brands:{solar:brand('Solar Panel'),inverter:brand('Inverter'),battery:brand('Battery & BMS'),cable:brand('Cable'),switchgear:brand('Switchgear')},preparedBy:'Fixture'});
 const single=calculate({...hybrid,additionalItem:item('Cable tray','1000')},m as any);
 const listOfOne=calculate({...hybrid,additionalItems:[item('Cable tray','1000')]},m as any);
 assert.deepEqual(listOfOne.lines,single.lines);assert.equal(listOfOne.total,single.total);
 const two=calculate({...hybrid,additionalItems:[item('Cable tray','1000'),item('Civil works','2500')]},m as any);
 assert.equal(new Decimal(two.total).toString(),new Decimal(single.total).add(5000).toString());
 for(const taxMode of ['Tax Included','Show Sales Tax Separately'] as const){
  const one=price(single,'EXTRA3-R0',pricingInput(taxMode),policy),both=price(two,'EXTRA3-R0',pricingInput(taxMode),policy);
  const row=(p:typeof one)=>p.rows.find(r=>r.key==='additional')!;
  assert.equal(row(one).name,'Cable tray');assert.equal(row(both).name,'Cable tray, Civil works');
  assert.equal(new Decimal(row(both).beforeTax).toString(),'7000');assert.equal(row(both).markup,'0');
  const q=quote(both,two,quotation),q1=quote(one,single,quotation);
  assert.equal(q.lines.length,q1.lines.length+1);
  assert.deepEqual(q.lines.slice(-2).map(l=>[l.description,l.qty]),[['Cable tray','2'],['Civil works','2']]);
  assert.equal(sum(q.lines),taxMode==='Tax Included'?both.total:both.subtotal);
  // Basic Breakup: the items share one price cell.
  const basic=price(two,'EXTRA3-R0',pricingInput(taxMode,'Basic Breakup'),policy);
  const lines=quote(basic,two,quotation).lines.filter(l=>l.group==='additional');
  assert.equal(lines.length,2);assert.equal(lines[0].span,2);
 }

 // BESS Only: the items are listed under installation and balance of system.
 const bess=calculate({...hybrid,family:'bess-only',panelQty:0,additionalItems:[item('Cable tray','1000'),item('Civil works','2500')]},m as any);
 assert.equal(bess.lines.filter(l=>isAdditionalItemKey(l.key)).length,2);
 const bq=quote(price(bess,'EXTRA4-R0',pricingInput('Tax Included'),policy),bess,quotation);
 assert.deepEqual(bq.lines.flatMap(l=>l.items??[]).filter(i=>['Cable tray','Civil works'].includes(i.description)).length,2);

 // Several items are one price group: one tax category and one price basis; never both forms at once.
 assert.throws(()=>calculate({...hybrid,additionalItems:[item('A','1'),item('B','1',{taxRate:'10'})]},m as any),/same tax category/);
 assert.throws(()=>calculate({...hybrid,additionalItems:[item('A','1'),item('B','1',{priceBasis:undefined})]},m as any),/priced the same way/);
 assert.throws(()=>calculate({...hybrid,additionalItem:item('A','1'),additionalItems:[item('B','1')]},m as any),/one list/);
 }finally{await db.close();}
});
