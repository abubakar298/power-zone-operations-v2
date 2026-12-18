import {test} from 'node:test';
import assert from 'node:assert/strict';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
import {buildCniPdf} from '../server/commercial/cni-report.js';
import {priceCni} from '../server/commercial/cni-policy.js';
const snapshot={customer:{name:'Test Customer',contact_person:'Contact',phone:'',address:'',city:'Lahore',province:'',email:''},siteName:'HQ',validityDays:7,preparedBy:'Coordinator',issuedDate:'2026-10-09'};
async function pages(data:Buffer){const task=getDocument({data:new Uint8Array(data),useSystemFonts:true});const pdf=await task.promise;const result=[];for(let i=1;i<=pdf.numPages;i++)result.push((await (await pdf.getPage(i)).getTextContent()).items.map((x:any)=>x.str??'').join(' '));await task.destroy();return result;}
test('new C&I template preserves approved content, tax presentation and historical renderer',async()=>{
 for(const presentation of ['Inclusive','Separate'] as const){
 const pricing=priceCni({quantity:1,discount:'500000',taxRate:'18',presentation});
 const s={...snapshot,pricing};const before=JSON.stringify(s);
 const compressed=buildCniPdf({...s,pdfTemplate:'PHOTON-APPROVED-1'},'CPZ-QT-26-003-0003-001-R1 (TEST-HQ)',false);
 assert.ok(compressed.length<2_000_000,`Sharing PDF too large: ${compressed.length}`);
 const modern=await pages(compressed);
 assert.equal(modern.length,6);assert.match(modern[0],/1 CABINET\b/);assert.doesNotMatch(modern[0],/1 CABINETS/);
 assert.match(modern[1],/Best Regards/);assert.match(modern[1],/Abu Bakar Siddique/);assert.match(modern[1],/YOUR PROPOSED SYSTEM/);
 assert.match(modern[2],/1000 x 1400 x 2400 mm/);assert.match(modern[2],/battery rack/);assert.match(modern[2],/BAU-CPS ES-125kW\/261kWh/);assert.match(modern[2],/EMS\s+Local operation monitoring/);
 // CNI-4 (17 Dec 2026): BOQ-style offer table, standard price shown as it is, no 5% gross-up row, whole rupees.
 assert.match(modern[3],/Product \/ Service Description/);assert.match(modern[3],/Special Discount/);assert.match(modern[3],/Net Total/);assert.match(modern[3],/NOTES/);
 assert.doesNotMatch(modern[3],/Management-approved discount|Offer before|Quantity|17,325,000|825,000|\.00\b/);assert.match(modern[3],/500,000/);assert.match(modern[3],/16,000,000/);
 if(presentation==='Separate'){assert.match(modern[3],/Subtotal Before Tax/);assert.match(modern[3],/Sales Tax @18%/);assert.match(modern[3],/13,983,051/);}else{assert.doesNotMatch(modern[3],/GST|Tax/);assert.match(modern[3],/16,500,000/);}
 assert.match(modern[5],/COMMERCIAL TERMS CONTINUED/);assert.match(modern[5],/Service item/);assert.match(modern[5],/PCS - 3 Years/);assert.match(modern[5],/Power Zone Service Hotline/);
 const legacy=await pages(buildCniPdf(s,'OLD-QUOTE',false));assert.match(legacy[1],/Prepared by: Coordinator/);assert.doesNotMatch(legacy[1],/YOUR PROPOSED SYSTEM/);
 assert.equal(JSON.stringify(s),before);
 }
});
test('CNI-4 Full Breakup prints one cabinet row with its detail line (parts stay on the technical page); an older proposal keeps its page in whole rupees',async()=>{
 const full=priceCni({quantity:2,discount:'0',taxRate:'18',presentation:'Inclusive',breakup:'Full Breakup',addManagementDiscount:true});
 const offer=(await pages(buildCniPdf({...snapshot,pricing:full,pdfTemplate:'PHOTON-APPROVED-1'},'QT-2 (TEST-HQ)',false)))[3];
 assert.match(offer,/125 kW PCS \/ 261 kWh/);for(const part of ['PCS unit','Battery system','Fire suppression','Liquid cooling','EMS'])assert.doesNotMatch(offer,new RegExp(part));
 assert.equal(offer.match(/33,000,000/g)?.length,2,'one shared cabinet amount, plus the Total row');assert.match(offer,/Special Discount\s+1,200,000/);assert.match(offer,/Net Total\s+31,800,000/);
 const old=priceCni({quantity:1,discount:'300000',taxRate:'18',presentation:'Separate'},{unitPayable:'16500000.00',policyVersion:'CNI-3-STANDARD-16.5M'});
 const page=(await pages(buildCniPdf({...snapshot,pricing:old,pdfTemplate:'PHOTON-APPROVED-1'},'QT-3 (TEST-HQ)',false)))[3];
 assert.match(page,/Management-approved discount\s+PKR 825,000/);assert.match(page,/PKR 17,325,000/);assert.match(page,/Total payable\s+PKR 16,200,000/);assert.doesNotMatch(page,/\.00\b|Product \/ Service Description/);
});
