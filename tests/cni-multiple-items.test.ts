import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Decimal} from 'decimal.js';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
import {buildCniPdf} from '../server/commercial/cni-report.js';
import {priceCni} from '../server/commercial/cni-policy.js';
import {priceCniAdditional,cniTotals,cniExtras} from '../server/commercial/cni-additional.js';
import {cabinetBasis} from '../server/project-workflow/cni-basis.js';
import {CNI_COMMERCIAL_ITEM_ID} from '../server/commercial/cni-commercial-description.js';

// Owner request, 16 December 2026: a C&I BESS proposal can carry several additional items, not only one.
async function pages(data:Buffer){const task=getDocument({data:new Uint8Array(data),useSystemFonts:true});const pdf=await task.promise;const result=[];for(let i=1;i<=pdf.numPages;i++)result.push((await (await pdf.getPage(i)).getTextContent()).items.map((x:any)=>x.str??'').join(' '));await task.destroy();return result;}
const first=priceCniAdditional({description:'Cable trench and civil works',qty:'2',unit:'JOB',unitPrice:'100000',taxRate:'18'},{saleType:'Tax Deal'});
const second=priceCniAdditional({itemId:'NEW-2',description:'Remote monitoring kit',qty:'1',unit:'No.',unitPrice:'50000',taxRate:'18'},{saleType:'Tax Deal'});
const snapshot={customer:{name:'Test Customer',contact_person:'Contact',phone:'',address:'',city:'Lahore',province:'',email:''},siteName:'HQ',validityDays:7,preparedBy:'Coordinator',issuedDate:'2026-12-16'};
const money=(v:string)=>new Intl.NumberFormat('en-PK',{minimumFractionDigits:2,maximumFractionDigits:2}).format(Number(v));

test('C&I several additional items: totals and both PDF layouts list every item',async()=>{
 assert.deepEqual(cniExtras({additionalItem:first}),[first],'Proposals saved with one item still read');
 assert.deepEqual(cniExtras({additionalItems:[first,second]}),[first,second]);
 assert.deepEqual(cniExtras({}),[]);
 for(const presentation of ['Inclusive','Separate'] as const){
  const pricing=priceCni({quantity:1,discount:'0',taxRate:'18',presentation});
  const totals=cniTotals({pricing,additionalItems:[first,second]});
  assert.equal(totals.payable,new Decimal(pricing.payable).add('236000').add('59000').toFixed(2));
  assert.equal(totals.beforeTax,new Decimal(pricing.beforeTax).add('200000').add('50000').toFixed(2));
  const modern=(await pages(buildCniPdf({...snapshot,pricing,additionalItems:[first,second],pdfTemplate:'PHOTON-APPROVED-1'},'QT-1 (TEST-HQ)',false))).join(' ');
  assert.match(modern,/Additional item: Cable trench and civil works \(2 JOB\)/);
  assert.match(modern,/Additional item: Remote monitoring kit \(1 No\.\)/);
  assert.ok(modern.includes(money(totals.payable)),'Photon layout shows the combined total');
  const legacy=(await pages(buildCniPdf({...snapshot,pricing,additionalItems:[first,second]},'OLD-QUOTE',false))).join(' ');
  assert.match(legacy,/Cable trench and civil works/);assert.match(legacy,/Remote monitoring kit/);
  assert.ok(legacy.includes(money(totals.payable)));
 }
});

test('C&I several additional items: Confirm Sale has one IPO line each and one EPC Peachtree row',async()=>{
 const pricing=priceCni({quantity:2,discount:'0',taxRate:'18',presentation:'Inclusive'});
 const version={id:'version-1',version:1,number:'QT-1',customer_id:3,name:'Customer',short_code:'CUS',ntn:'',strn:'',action:'Approved',sent:true,
  snapshot:{siteCode:'S1',pricing,additionalItems:[first,second]},internal_cost_snapshot:{unitBeforeTax:'11000000.00',totalBeforeTax:'22000000.00'}};
 const c:any={query:async(sql:string,params:any[])=>{
  if(/quotation_archives_current/.test(sql))return {rowCount:0,rows:[]};
  if(/FROM cni_proposals p JOIN customers/.test(sql))return {rowCount:1,rows:[version]};
  if(/inventory_catalogue_current/.test(sql))return params[0]===CNI_COMMERCIAL_ITEM_ID?{rowCount:1,rows:[{item_id:CNI_COMMERCIAL_ITEM_ID,version:1,payload:{commercialDescription:'Cabinet',technicalDescription:'Cabinet',brandCategory:'Chint Power'}}]}:{rowCount:0,rows:[]};
  throw new Error('Unexpected query '+sql);
 }};
 const basis=await cabinetBasis(c,{data:{cniProposalId:'proposal-1'},customer_id:3,site_code:'S1',site_name:'Site'});
 const totals=cniTotals({pricing,additionalItems:[first,second]});
 assert.equal(basis.order.allocation.total,totals.payable);
 assert.deepEqual(basis.order.allocation.lines.map((l:any)=>l.total),[pricing.payable,'236000.00','59000.00']);
 assert.deepEqual(basis.boq.lines.map((l:any)=>l.key),[CNI_COMMERCIAL_ITEM_ID,'Additional Item','Additional Item 2']);
 const phases=basis.order.peachtree.phases;
 assert.deepEqual(phases.map((p:any)=>[p.name,p.amount]),[['BESS',pricing.payable],['EPC','295000.00']]);
 assert.equal(phases.reduce((s:Decimal,p:any)=>s.add(p.amount),new Decimal(0)).toFixed(2),basis.order.peachtree.phaseTotal);
});
