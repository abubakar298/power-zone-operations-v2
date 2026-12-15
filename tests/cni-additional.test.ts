import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Decimal} from 'decimal.js';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
import {buildCniPdf} from '../server/commercial/cni-report.js';
import {priceCni} from '../server/commercial/cni-policy.js';
import {priceCniAdditional,cniTotals} from '../server/commercial/cni-additional.js';
import {cabinetBasis} from '../server/project-workflow/cni-basis.js';
import {ptDetail} from '../server/orders/pt-detail.js';
import {CNI_COMMERCIAL_ITEM_ID} from '../server/commercial/cni-commercial-description.js';

// Owner request, 15 December 2026 (Abu Bakar approved): a C&I BESS proposal can carry one additional costing item
// on top of the cabinet price. The cabinet's price, discount and minimum are unchanged.
async function pages(data:Buffer){const task=getDocument({data:new Uint8Array(data),useSystemFonts:true});const pdf=await task.promise;const result=[];for(let i=1;i<=pdf.numPages;i++)result.push((await (await pdf.getPage(i)).getTextContent()).items.map((x:any)=>x.str??'').join(' '));await task.destroy();return result;}
const item={itemId:'NEW-CNI-ITEM',description:'Cable trench and civil works',qty:'2',unit:'JOB',unitPrice:'100000',taxRate:'18' as const};

test('C&I additional item: price, totals and both PDF layouts',async()=>{
 const tax=priceCniAdditional(item,{saleType:'Tax Deal'});
 assert.deepEqual([tax.beforeTax,tax.tax,tax.payable,tax.specification],['200000.00','36000.00','236000.00','']);
 const cash=priceCniAdditional(item,{saleType:'Cash Deal',cashGstTreatment:'No GST added'});
 assert.deepEqual([cash.beforeTax,cash.tax,cash.payable,cash.taxRate],['200000.00','0.00','200000.00','0']);
 const retained=priceCniAdditional(item,{saleType:'Cash Deal',cashGstTreatment:'Included in selling price'});
 assert.deepEqual([retained.beforeTax,retained.tax,retained.payable],['236000.00','0.00','236000.00']);
 assert.throws(()=>priceCniAdditional({...item,qty:'0'},{}),/quantity/);

 const snapshot={customer:{name:'Test Customer',contact_person:'Contact',phone:'',address:'',city:'Lahore',province:'',email:''},siteName:'HQ',validityDays:7,preparedBy:'Coordinator',issuedDate:'2026-12-15'};
 for(const presentation of ['Inclusive','Separate'] as const){
  const pricing=priceCni({quantity:1,discount:'0',taxRate:'18',presentation});
  const totals=cniTotals({pricing,additionalItem:tax});
  assert.equal(totals.payable,new Decimal(pricing.payable).add('236000').toFixed(2));
  assert.deepEqual(cniTotals({pricing}),{beforeTax:pricing.beforeTax,tax:pricing.tax,payable:pricing.payable});
  const money=(v:string)=>new Intl.NumberFormat('en-PK',{minimumFractionDigits:2,maximumFractionDigits:2}).format(Number(v));
  const modern=await pages(buildCniPdf({...snapshot,pricing,additionalItem:tax,pdfTemplate:'PHOTON-APPROVED-1'},'QT-1 (TEST-HQ)',false));
  const offer=modern.find(p=>/03 \/ COMMERCIAL OFFER/.test(p))!;
  assert.match(offer,/Additional item: Cable trench and civil works \(2 JOB\)/);
  assert.ok(offer.includes(money(totals.payable)),'Photon layout shows the combined total');
  assert.ok(offer.includes(money(presentation==='Separate'?'200000':'236000')));
  if(presentation==='Separate'){assert.ok(offer.includes(money(totals.beforeTax)));assert.ok(offer.includes(money(totals.tax)));}
  const legacy=(await pages(buildCniPdf({...snapshot,pricing,additionalItem:tax},'OLD-QUOTE',false))).join(' ');
  assert.match(legacy,/Cable trench and civil works/);assert.ok(legacy.includes(money(totals.payable)));
  // Without an additional item the offer shows only the cabinet, as before.
  const plain=(await pages(buildCniPdf({...snapshot,pricing,pdfTemplate:'PHOTON-APPROVED-1'},'QT-1 (TEST-HQ)',false))).find(p=>/03 \/ COMMERCIAL OFFER/.test(p))!;
  assert.doesNotMatch(plain,/Additional item/);assert.ok(plain.includes(money(pricing.payable)));
 }
});

test('C&I additional item: Confirm Sale adds its IPO line and an EPC Peachtree row',async()=>{
 for(const presentation of ['Inclusive','Separate'] as const){
 const pricing=priceCni({quantity:2,discount:'0',taxRate:'18',presentation});
 const additionalItem=priceCniAdditional(item,{saleType:'Tax Deal'});
 const version={id:'version-1',version:1,number:'QT-1',customer_id:3,name:'Customer',short_code:'CUS',ntn:'',strn:'',action:'Approved',sent:true,
  snapshot:{siteCode:'S1',pricing,additionalItem},internal_cost_snapshot:{unitBeforeTax:'11000000.00',totalBeforeTax:'22000000.00'}};
 const c:any={query:async(sql:string,params:any[])=>{
  if(/quotation_archives_current/.test(sql))return {rowCount:0,rows:[]};
  if(/FROM cni_proposals p JOIN customers/.test(sql))return {rowCount:1,rows:[version]};
  if(/inventory_catalogue_current/.test(sql))return params[0]===CNI_COMMERCIAL_ITEM_ID?{rowCount:1,rows:[{item_id:CNI_COMMERCIAL_ITEM_ID,version:1,payload:{commercialDescription:'Cabinet',technicalDescription:'Cabinet',brandCategory:'Chint Power'}}]}:{rowCount:0,rows:[]};
  throw new Error('Unexpected query '+sql);
 }};
 const basis=await cabinetBasis(c,{data:{cniProposalId:'proposal-1'},customer_id:3,site_code:'S1',site_name:'Site'});
 const totals=cniTotals({pricing,additionalItem});
 assert.equal(basis.order.allocation.total,totals.payable);assert.equal(basis.order.allocation.subtotal,totals.beforeTax);
 assert.equal(basis.order.allocation.lines.length,2);assert.equal(basis.order.allocation.lines[1].total,'236000.00');
 assert.equal(basis.boq.lines.length,2);assert.equal(basis.boq.lines[1].description,'Cable trench and civil works');assert.equal((basis.boq.lines[1] as any).itemId,undefined);
 const phases=basis.order.peachtree.phases;
 assert.deepEqual(phases.map((p:any)=>p.name),['BESS','EPC']);
 assert.equal(phases[0].amount,presentation==='Inclusive'?pricing.payable:pricing.beforeTax);
 assert.equal(phases.reduce((s:Decimal,p:any)=>s.add(p.amount),new Decimal(0)).toFixed(2),basis.order.peachtree.phaseTotal);
 assert.equal(basis.order.peachtree.ipoPayable,totals.payable);
 // The saved split is kept: the cabinet stays one BESS row.
 const detail=ptDetail(basis.order,basis.boq);
 assert.equal(detail.phases.find((p:any)=>p.name==='BESS').amount,phases[0].amount);
 }
});
