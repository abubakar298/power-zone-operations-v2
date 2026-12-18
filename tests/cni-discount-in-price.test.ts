import {test} from 'node:test';
import assert from 'node:assert/strict';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
import {buildCniPdf} from '../server/commercial/cni-report.js';
import {priceCni} from '../server/commercial/cni-policy.js';

// Owner approval (Abu Bakar), relayed by the user on 16 December 2026: C&I proposals can use
// "Add discount to selling price". The cabinet shows at its discounted price and the PDF has no discount lines.
async function pages(data:Buffer){const task=getDocument({data:new Uint8Array(data),useSystemFonts:true});const pdf=await task.promise;const result=[];for(let i=1;i<=pdf.numPages;i++)result.push((await (await pdf.getPage(i)).getTextContent()).items.map((x:any)=>x.str??'').join(' '));await task.destroy();return result;}
const snapshot={customer:{name:'Test Customer',contact_person:'Contact',phone:'',address:'',city:'Lahore',province:'',email:''},siteName:'HQ',validityDays:7,preparedBy:'Coordinator',issuedDate:'2026-12-16'};

test('C&I "Add discount to selling price" keeps the payable and removes the discount lines',async()=>{
 const plain=priceCni({quantity:1,discount:'500000',taxRate:'18',presentation:'Separate'});
 const folded=priceCni({quantity:1,discount:'500000',taxRate:'18',presentation:'Separate',includeDiscountInSellingPrice:true});
 assert.equal(folded.includeDiscountInSellingPrice,true);
 assert.equal('includeDiscountInSellingPrice' in plain,false,'Proposals without the option keep their saved shape');
 assert.deepEqual([folded.payable,folded.beforeTax,folded.tax,folded.discount,folded.requiresDiscountApproval],[plain.payable,plain.beforeTax,plain.tax,plain.discount,true]);
 for(const pdfTemplate of ['PHOTON-APPROVED-1',undefined]){
  const text=(await pages(buildCniPdf({...snapshot,pricing:folded,...(pdfTemplate?{pdfTemplate}:{})},'QT-1 (TEST-HQ)',false))).join(' ');
  assert.doesNotMatch(text,/discount/i,`${pdfTemplate??'legacy'} layout shows no discount lines`);
  assert.match(text,/16,000,000/);assert.doesNotMatch(text,/17,325,000|\.00\b/);
  assert.match(text,/GST 18%|Sales Tax @18%/);
  const before=(await pages(buildCniPdf({...snapshot,pricing:plain,...(pdfTemplate?{pdfTemplate}:{})},'QT-1 (TEST-HQ)',false))).join(' ');
  assert.doesNotMatch(before,/17,325,000/);assert.match(before,/discount/i);
 }
});
