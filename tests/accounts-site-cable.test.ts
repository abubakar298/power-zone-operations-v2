import {test} from 'node:test';
import assert from 'node:assert/strict';
import {paymentCategoryOptions,siteKeys,withSiteCable,withoutSiteCable} from '../shared/accounts-site-cable.js';
import {recoveryFilteredRows} from '../shared/recovery-report.js';
import {invoiceCategory} from '../shared/accounts-invoice-display.js';
import {invoiceFieldTotal} from '../web/components/invoice-field-total.js';

// "UPS + Extra Cable" / "Solar + Extra Cable" on Payments to Record (Salaas, via the owner, 1 Dec 2026).
const UBL='United Bank Limited',MBL='Meezan Bank Limited';
const ups=(id:string,ipo:string,amount:string|null='100.00',customer=UBL)=>({id,customer,category:'System',sourceKey:'UBL:UPS:'+id,ipo,site:'Site '+id,invoice:'27-'+id,amount,pending:amount,submission:'Submitted',date:'2026-11-01'});
const solar=(id:string,ipo:string,amount='200.00')=>({id,customer:UBL,category:'System · advance',sourceKey:'UBL:SOLAR:'+id,ipo,site:'Site '+id,invoice:'27-'+id,amount,pending:amount,submission:'Submitted',date:'2026-11-02'});
const cable=(id:string,ipo:string,amount='50.00',customer=UBL)=>({id:'cable:'+id,customer,category:'Extra cable',ipo,site:'Cable '+id,invoice:'27-C'+id,amount,pending:amount,submission:'Submitted',date:'2026-11-03'});
const internet=(id:string)=>({id:'internet:'+id,customer:UBL,category:'Internet',ipo:'CHP-1',site:'Net',invoice:'27-N'+id,amount:'5.00',pending:'5.00',submission:'Submitted',date:'2026-11-04'});
const ids=(rows:Record<string,any>[])=>rows.map(r=>r.id);

test('a site is exact customer + IPO; older cable invoices name several IPOs',()=>{
 assert.deepEqual(siteKeys(ups('1',' chp-9 · 213/250 ')),[UBL+'|CHP-9']);
 assert.deepEqual(siteKeys(cable('6','CHP-500 / CHP-501')),[UBL+'|CHP-500',UBL+'|CHP-501']);
 assert.deepEqual(siteKeys(ups('9','')),[]);
});

test('UPS + Extra Cable lists every UPS site, with cable right under its own site',()=>{
 // 3 UPS sites; only CHP-2 has extra cable. Rows arrive newest first, cable listed before its site.
 const rows=[cable('2','CHP-2'),ups('1','CHP-1'),ups('2','CHP-2'),ups('3','CHP-3'),solar('4','CHP-4'),cable('4','CHP-4'),internet('1')];
 const {rows:out,unmatched}=withSiteCable(rows,'ups+cable');
 assert.deepEqual(ids(out),['1','2','cable:2','3']);
 assert.deepEqual(unmatched,[]);
 const solarView=withSiteCable(rows,'solar+cable');
 assert.deepEqual(ids(solarView.rows),['4','cable:4']);
 // Totals: 3 UPS at 100 + one cable at 50.
 assert.equal(invoiceFieldTotal(out,'amount').total.toFixed(2),'350.00');
});

test('cable of another customer with the same IPO is not linked',()=>{
 const rows=[ups('1','CHP-1'),cable('9','CHP-1','10.00',MBL)];
 const {rows:out,unmatched}=withSiteCable(rows,'ups+cable');
 assert.deepEqual(ids(out),['1']);
 assert.deepEqual(ids(unmatched),['cable:9']);
});

test('cable whose site invoice is already paid still links through all invoices, in its own place',()=>{
 const awaiting=[ups('2','CHP-2'),cable('1','CHP-1')],all=[ups('1','CHP-1','0.00'),...awaiting];
 assert.deepEqual(ids(withSiteCable(awaiting,'ups+cable',all).rows),['2','cable:1']);
 assert.deepEqual(ids(withSiteCable(awaiting,'ups+cable').unmatched),['cable:1']);
});

test('an older cable invoice covering two sites is listed and counted once',()=>{
 const rows=[ups('1','CHP-500'),ups('2','CHP-501'),cable('6','CHP-500 / CHP-501')];
 const {rows:out}=withSiteCable(rows,'ups+cable');
 assert.deepEqual(ids(out),['1','cable:6','2']);
});

test('unrecorded amounts are counted as missing, never guessed',()=>{
 const t=invoiceFieldTotal([ups('1','CHP-1',null),cable('1','CHP-1')],'amount');
 assert.equal(t.total.toFixed(2),'50.00');
 assert.equal(t.missing,1);
});

test('recovery PDF follows the combined category and customer filter',()=>{
 const rows=[ups('1','CHP-1'),cable('1','CHP-1'),ups('2','CHP-2','100.00',MBL),solar('4','CHP-4'),internet('1')];
 assert.deepEqual(ids(recoveryFilteredRows(rows,{category:'ups+cable',customer:UBL},1)),['1','cable:1']);
 assert.deepEqual(ids(recoveryFilteredRows(rows,{category:'ups'},1)),['1','2']);
});

test('Category filter offers the four UPS/Solar options first, then the other categories',()=>{
 assert.deepEqual(paymentCategoryOptions.map(([,label])=>label),['UPS only','UPS + Extra Cable','Solar only','Solar + Extra Cable','Delivery Only','Extra Cable','Internet']);
});

test('UPS only / Solar only list only sites with no extra-cable invoice, paid cable included',()=>{
 const awaiting=[ups('1','CHP-1'),ups('2','CHP-2'),ups('3','CHP-3'),solar('4','CHP-4'),solar('5','CHP-5'),cable('5','CHP-5')];
 // CHP-3's cable invoice is already paid, so it is only in all invoices; CHP-3 still has cable.
 const all=[...awaiting,cable('2','CHP-2'),cable('3','CHP-3','0.00')];
 assert.deepEqual(ids(withoutSiteCable(awaiting,'ups-only',all)),['1']);
 assert.deepEqual(ids(withoutSiteCable(awaiting,'solar-only',all)),['4']);
 assert.deepEqual(ids(recoveryFilteredRows(awaiting,{category:'ups-only'},1,all)),['1']);
 // UPS + Extra Cable still lists every UPS site (12 sites, 4 with cable: all 12 appear), so it includes UPS only.
 assert.deepEqual(ids(withSiteCable(awaiting,'ups+cable',all).rows).filter(id=>!id.startsWith('cable:')),['1','2','3']);
});

// UBL UPS 250: many branches share IPO CHP-163 (user report, 2 Dec 2026).
const branch=(id:string,site:string,extra:Record<string,any>={})=>({...ups(id,'CHP-163 · '+id+'/250'),site,...extra});
const cableAt=(id:string,invoice:string,site:string,extra:Record<string,any>={})=>({...cable(id,'CHP-163'),invoice,site,...extra});

test('shared IPO: a branch cable invoice counts only for that branch, by name',()=>{
 const rows=[branch('1','Kotri City Branch'),branch('2','Pangrio Branch'),branch('3','Machi Miani Branch, Karachi'),cableAt('9','27-10032','Pangrio Branch, Badin')];
 assert.deepEqual(ids(withoutSiteCable(rows,'ups-only')),['1','3']);
 assert.deepEqual(ids(withSiteCable(rows,'ups+cable').rows),['1','2','cable:9','3']);
});

test('shared IPO: a cable invoice covering several branches counts for exactly those branches',()=>{
 const multi=cableAt('24','27-50041','24 UBL branches',{ipo:'CHP-163 / CHP-163',cableSites:[{site:'Kotri City Branch',ipo:'CHP-163'},{site:'UBL Machi Miani Branch',ipo:'CHP-163'}]});
 const rows=[branch('1','Kotri City Branch'),branch('2','Pangrio Branch'),branch('3','Machi Miani Branch, Karachi'),multi];
 assert.deepEqual(ids(withoutSiteCable(rows,'ups-only')),['2']);
 const {rows:out,unmatched}=withSiteCable(rows,'ups+cable');
 assert.deepEqual(ids(out),['1','cable:24','2','3']);
 assert.deepEqual(unmatched,[]);
});

test('shared IPO: register invoice numbers link a cable invoice even when its name differs',()=>{
 const rows=[branch('1','Kotri City Branch',{registerInvoices:['27-10781','27-10900']}),branch('2','Pangrio Branch'),cableAt('5','27-10900','Kotri Hyderabad')];
 assert.deepEqual(ids(withoutSiteCable(rows,'ups-only')),['2']);
 // A consolidated invoice links through the invoices it replaced.
 const merged=[branch('1','Kotri City Branch',{registerInvoices:['27-10900']}),branch('2','Pangrio Branch'),cableAt('6','27-50099','2 branches',{replacesInvoices:['27-10900']})];
 assert.deepEqual(ids(withoutSiteCable(merged,'ups-only')),['2']);
});

test('shared IPO: an unrecognised branch name is not matched and never removes every branch',()=>{
 const rows=[branch('1','Kotri City Branch'),branch('2','Pangrio Branch'),cableAt('7','27-10379','GT Road Darwaish Branch, Abbottabad')];
 assert.deepEqual(ids(withoutSiteCable(rows,'ups-only')),['1','2']);
 assert.deepEqual(ids(withSiteCable(rows,'ups+cable').unmatched),['cable:7']);
});

test('one site written two ways in its own record is still one site',()=>{
 const rows=[solar('4','CHP-4'),{...solar('4b','CHP-4'),id:'UBL:SOLAR:4:completion',sourceKey:undefined,site:'Site 4, Lahore'},cable('4','CHP-4')];
 rows[0]={...rows[0],id:'UBL:SOLAR:4:advance',sourceKey:undefined};
 assert.deepEqual(ids(withoutSiteCable(rows,'solar-only')),[]);
});

test('Billing-recorded invoices: Operations project type decides UPS/Solar, same Billing site links cable',()=>{
 const billed=(id:string,projectType:string,site:string)=>({id:'submission:'+id,sourceKey:'site-'+id,projectType,customer:UBL,category:'System · completion',ipo:'CHP-163',site,invoice:'27-108'+id,amount:null,pending:null,submission:'Submitted',date:'2026-11-20'});
 const b1=billed('01','ups','Bahria Ghazanavi Branch'),b2=billed('04','ups','Lilliani Branch'),cableB={...cable('B','CHP-163'),id:'submission:c',sourceKey:'site-04',site:'Lilliani Branch, Johrabad',invoice:'27-10999'};
 assert.equal(invoiceCategory(b1),'ups');
 assert.equal(invoiceCategory({...b1,projectType:'solar'}),'solar');
 assert.equal(invoiceCategory({...b1,projectType:undefined}),'other');
 const rows=[branch('1','Kotri City Branch'),b1,b2,cableB];
 assert.deepEqual(ids(withoutSiteCable(rows,'ups-only')),['1','submission:01']);
 assert.deepEqual(ids(recoveryFilteredRows(rows,{category:'ups+cable'},1)),['1','submission:01','submission:04','submission:c']);
});

test('historical UBL cable invoices with no site (owner, 21 Dec 2026) count under UPS + Extra Cable only',()=>{
 const own=(id:string,invoice:string,ipo:string,customer=UBL)=>({...cable(id,ipo,'2000.00',customer),invoice});
 const rows=[ups('1','CHP-1'),own('a','27-10182',''),own('b','27-10181',''),own('c','27-10071','CHP-247'),own('m','27-10071','CHP-247',MBL),cable('7','CHP-700'),solar('4','CHP-4')];
 const upsView=withSiteCable(rows,'ups+cable');
 assert.deepEqual(ids(upsView.rows),['1','cable:a','cable:b','cable:c']);
 assert.deepEqual(ids(upsView.unmatched),['cable:m','cable:7']);
 assert.equal(invoiceFieldTotal(upsView.rows,'amount').total.toFixed(2),'6100.00');
 const solarView=withSiteCable(rows,'solar+cable');
 assert.deepEqual(ids(solarView.rows),['4']);
 assert.deepEqual(ids(solarView.unmatched),['cable:m','cable:7']);
 assert.deepEqual(ids(recoveryFilteredRows(rows,{category:'ups+cable'},1)),['1','cable:a','cable:b','cable:c']);
});
