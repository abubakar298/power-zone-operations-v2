import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {testDatabase} from './database.js';
import {MastersRepository} from '../server/masters/repository.js';
import {surveyDraftSchema,surveySchema} from '../server/boq/schema.js';
import {calculate} from '../server/boq/engine.js';
import {price,quote} from '../server/commercial/engine.js';
import {pricingSchema} from '../server/commercial/schema.js';
import {customerDocumentSchema,customerView,documentTotals} from '../server/commercial/customer-document.js';

// Owner request, 1 January 2027: the Coordinator chooses "Local / Other" for the cable brand and types the name.
test('a typed cable brand prints as typed, keeps the price and links to the "All other cables" stock items',async()=>{
 const db=await testDatabase();try{
  const m=await new MastersRepository(db.pool).list() as any;
  const brand=(category:string,name?:string)=>m.brands.find((b:any)=>b.category===category&&b.status==='Active'&&(name?b.name===name:b.name!=='Any of the Above')).id;
  const survey=(change:object={})=>surveySchema.parse({customerId:3,siteName:'Local cable',siteCode:'LOCAL1',location:'',panelQty:20,panelWattage:'550',structure:'Elevated',dcMetres:'100',acInverter16:'10',acPanel16:'20',earth25:'20',earth6:'30',earth10:'30',inverter:'12 kW',batteryKwh:20,smartMeter:false,genset:false,preparedBy:'Fixture',
   brands:{solar:brand('Solar Panel'),inverter:brand('Inverter'),battery:brand('Battery & BMS'),cable:brand('Cable'),switchgear:brand('Switchgear')},...change});
  const base=survey(),brands=base.brands,cables=(b:any)=>b.lines.filter((l:any)=>/Cable/.test(l.key));
  const listed=calculate(base,m),any=calculate(survey({brands:{...brands,cable:brand('Cable','Any of the Above')}}),m);
  const typed=calculate(survey({brands:{...brands,cable:0},brandSelections:{cable:[]},cableBrandOther:' Lahore Local '}),m);
  assert.ok(cables(typed).length>=4);
  for(const line of cables(typed))assert.equal(line.brand,'Lahore Local');
  assert.equal(typed.total,listed.total,'the cable price does not depend on the brand');
  assert.deepEqual(cables(typed).map((l:any)=>[l.key,l.itemId,l.stockBrand]),cables(any).map((l:any)=>[l.key,l.itemId,l.stockBrand]),'same stock items as "Any of the Above"');
  assert.ok(cables(typed).every((l:any)=>l.itemId));
  // Beside a listed brand both names are offered.
  const both=calculate(survey({brands:{...brands,cable:brand('Cable','Any of the Above')},brandSelections:{cable:[brand('Cable')]},cableBrandOther:'Lahore Local'}),m);
  assert.deepEqual(both.selectedBrands.cable.alternatives,[m.brands.find((b:any)=>b.id===brand('Cable')).name,'Lahore Local']);
  // Without a typed name nothing changed, and a brand is still required.
  assert.throws(()=>calculate(survey({brands:{...brands,cable:0}}),m),/active Cable brand/);
  assert.throws(()=>calculate(survey({cableBrandOther:'Lahore Local'}),m),/Cable brand selection/);
  const name=m.brands.find((b:any)=>b.id===brand('Cable')).name;
  assert.throws(()=>calculate(survey({brands:{...brands,cable:0},cableBrandOther:name.toUpperCase()}),m),/is in the cable brand list/);
  assert.equal(surveyDraftSchema.parse({cableBrandOther:undefined}).cableBrandOther,undefined);
  // It reaches the customer's quotation.
  const policyRow=(await db.pool.query('SELECT version,policy FROM standard_commercial_policy_versions ORDER BY version DESC LIMIT 1')).rows[0];
  const p=price(typed,'LOCAL1-R0',pricingSchema.parse({boqRevisionId:randomUUID(),presentation:'Full Breakup',taxMode:'Tax Included',preparedBy:'Fixture'}),{...policyRow.policy,version:policyRow.version});
  const q=quote(p,typed,{pricingId:randomUUID(),quotedDate:'2027-01-01',validity:'7 days',proposedBy:'Fixture',discount:'0'});
  assert.match(JSON.stringify(q.lines),/Lahore Local/);
  // Direct Product Sale.
  const cable=listed.lines.find((l:any)=>/AC Cable/.test(l.key))!.key;
  const direct=(rows:object[])=>surveySchema.parse({...base,siteCode:'LOCAL2',family:'direct-product',panelQty:0,panelWattage:'0',structure:'L1',dcMetres:'0',acInverter16:'0',acPanel16:'0',earth25:'0',earth6:'0',earth10:'0',inverter:'Products',batteryKwh:0,brands:{},directProducts:rows});
  const sale=calculate(direct([{kind:'item',key:cable,qty:'50',brandName:'Lahore Local'},{kind:'item',key:cable,qty:'10',brandName:'Lahore Local'}]),m);
  assert.deepEqual(sale.lines.map(l=>[l.brand,l.stockBrand,l.qty]),[['Lahore Local','All other cables','60']]);
  assert.throws(()=>calculate(direct([{kind:'item',key:'Extra Smart Meter',qty:'1',brandName:'Lahore Local'}]),m),/for cables only/);
 }finally{await db.close();}
});

test('the Item ID of an edited row is kept for the screen and never printed',()=>{
 const document=customerDocumentSchema.parse({kind:'edited',showPrices:true,rows:[{itemId:'CH-TEST-1',description:'Cable tray',unit:'No',qty:'1',amount:'10',taxRate:'18'}]});
 assert.equal(document.kind==='edited'&&document.rows[0].itemId,'CH-TEST-1');
 const view=customerView({customerDocument:{...document,...documentTotals(document,false),standardTotal:'10'},lines:[]} as any) as any;
 assert.doesNotMatch(JSON.stringify(view.lines),/CH-TEST-1/);
});
