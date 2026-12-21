import {test} from 'node:test';
import assert from 'node:assert/strict';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
import {buildCniPdf} from '../server/commercial/cni-report.js';
import {priceCni} from '../server/commercial/cni-policy.js';
import {priceCniAdditional} from '../server/commercial/cni-additional.js';
import {cniConsolidatedAmounts,CNI_CONSOLIDATED_OFFER} from '../server/commercial/cni-offer-consolidated.js';

// User, 21 Dec 2026 (Abu Bakar approved): new C&I proposals print "A clear, consolidated offer." as a cabinet block
// (price, special discount, final price per cabinet, quantity, subtotal), then an offer breakdown table only when there
// are additional items, then the total offer value. Proposals saved before keep the BOQ-style table.
async function offerPage(data:Buffer){const task=getDocument({data:new Uint8Array(data),useSystemFonts:true});const pdf=await task.promise;const result=[];for(let i=1;i<=pdf.numPages;i++)result.push((await (await pdf.getPage(i)).getTextContent()).items.map((x:any)=>x.str??'').join(' '));await task.destroy();return result.filter(p=>/03 \/ COMMERCIAL OFFER/.test(p)).join(' ');}
const snapshot={customer:{name:'Test Customer',contact_person:'Contact',phone:'',address:'',city:'Lahore',province:'',email:''},siteName:'HQ',validityDays:7,preparedBy:'Coordinator',issuedDate:'2026-12-21',pdfTemplate:'PHOTON-APPROVED-1'};
const deal={saleType:'Tax Deal' as const};
// The reference design: 7 cabinets with the 600,000 Management discount, plus three items (GST-included prices).
const extras=[
 priceCniAdditional({description:'Seamless switch',qty:'1',unit:'No.',unitPrice:'1016949.1525',taxRate:'18'},deal),
 priceCniAdditional({description:'ATS panel',qty:'1',unit:'No.',unitPrice:'720338.9831',taxRate:'18'},deal),
 priceCniAdditional({description:'Installation & commissioning',qty:'1',unit:'Lot',unitPrice:'550847.4576',taxRate:'18'},deal),
];
const pricing=priceCni({...deal,quantity:7,discount:'0',taxRate:'18',presentation:'Inclusive',addManagementDiscount:true});

test('C&I consolidated offer: amounts of the reference design',()=>{
 const a=cniConsolidatedAmounts({...snapshot,pricing,additionalItems:extras} as any);
 assert.deepEqual([a.pricePerCabinet,a.discountPerCabinet,a.finalPerCabinet,a.cabinetSubtotal],['16500000.00','600000.00','15900000.00','111300000.00']);
 assert.deepEqual(a.extras.map(x=>[x.description,x.unit,x.qty,x.unitPrice,x.amount]),[
  ['Seamless switch','No.','1','1200000.00','1200000.00'],['ATS panel','No.','1','850000.00','850000.00'],['Installation & commissioning','Lot','1','650000.00','650000.00']]);
 assert.equal(a.total,'114000000.00');
 // No discount: one bold "Price per cabinet" row, no discount rows.
 const plain=cniConsolidatedAmounts({...snapshot,pricing:priceCni({...deal,quantity:2,discount:'0',taxRate:'18',presentation:'Inclusive'})} as any);
 assert.equal(plain.discountPerCabinet,undefined);assert.equal(plain.finalPerCabinet,'16500000.00');
});

test('C&I consolidated offer: with additional items the PDF has the breakdown table and the total',async()=>{
 const page=await offerPage(buildCniPdf({...snapshot,pricing,additionalItems:extras,offerLayout:CNI_CONSOLIDATED_OFFER} as any,'QT-1 (TEST-HQ)',false));
 assert.match(page,/CHINT Power BESS Cabinet\s+125 kW PCS \/ 261 kWh/);
 assert.match(page,/Price per cabinet\s+PKR 16,500,000/);
 assert.match(page,/Special discount per cabinet\s+PKR 600,000/);
 assert.match(page,/Final price per cabinet\s+PKR 15,900,000/);
 assert.match(page,/Quantity\s+7 cabinets/);
 assert.match(page,/Cabinet subtotal\s+PKR 111,300,000/);
 assert.match(page,/OFFER BREAKDOWN/);
 assert.match(page,/Net unit price \(PKR\)/);
 assert.match(page,/No\.\s+7\s+15,900,000\s+111,300,000/);
 assert.match(page,/Seamless switch\s+No\.\s+1\s+1,200,000\s+1,200,000/);
 assert.match(page,/ATS panel\s+No\.\s+1\s+850,000\s+850,000/);
 assert.match(page,/Installation & commissioning\s+Lot\s+1\s+650,000\s+650,000/);
 assert.match(page,/TOTAL OFFER VALUE\s+PKR 114,000,000/);
});

test('C&I consolidated offer: cabinet only shows the block and the total, no breakdown',async()=>{
 const page=await offerPage(buildCniPdf({...snapshot,pricing,offerLayout:CNI_CONSOLIDATED_OFFER} as any,'QT-1 (TEST-HQ)',false));
 assert.match(page,/Cabinet subtotal\s+PKR 111,300,000/);
 assert.doesNotMatch(page,/OFFER BREAKDOWN/);
 assert.match(page,/TOTAL OFFER VALUE\s+PKR 111,300,000/);
});

test('C&I consolidated offer: GST shown separately prints before-GST figures, then GST and the total',async()=>{
 const separate=priceCni({...deal,quantity:1,discount:'0',taxRate:'18',presentation:'Separate'});
 const a=cniConsolidatedAmounts({...snapshot,pricing:separate,additionalItems:[extras[1]]} as any);
 assert.deepEqual([a.finalPerCabinet,a.cabinetSubtotal,a.extras[0].amount,a.total],[separate.beforeTax,separate.beforeTax,'720338.98','17350000.00']);
 const page=await offerPage(buildCniPdf({...snapshot,pricing:separate,additionalItems:[extras[1]],offerLayout:CNI_CONSOLIDATED_OFFER} as any,'QT-1 (TEST-HQ)',false));
 assert.match(page,/Total before GST\s+PKR 14,703,390/);
 assert.match(page,/GST 18%\s+PKR 2,646,610/);
 assert.match(page,/TOTAL OFFER VALUE\s+PKR 17,350,000/);
});

test('C&I consolidated offer: proposals saved without the new layout keep the earlier table',async()=>{
 const page=await offerPage(buildCniPdf({...snapshot,pricing,additionalItems:extras} as any,'QT-1 (TEST-HQ)',false));
 assert.match(page,/Product \/ Service Description/);
 assert.doesNotMatch(page,/OFFER BREAKDOWN|TOTAL OFFER VALUE|Cabinet subtotal/);
});
