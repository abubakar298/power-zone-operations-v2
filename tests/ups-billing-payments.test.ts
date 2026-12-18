import test from 'node:test';
import assert from 'node:assert/strict';
import {programRowsWithBilling,siteBillingPayment,withBillingPayments,type UpsBillingSource} from '../server/director/ups-billing-payments.js';
import {correctUpsReviewSnapshot,dataReviewRows} from '../server/director/ups-data-review.js';
import {upsReceivablesAgeing} from '../server/director/ups-receivables.js';

const UBL='United Bank Limited';
const billingRow=(invoice:string,extra:Record<string,unknown>={})=>({id:'system:'+UBL+':'+invoice,customer:UBL,invoice,amount:'450000.00',pending:'450000.00',...extra});
const site=(order:string,invoice:string,payment='Pending')=>({orderNumber:order,siteName:'Site '+order,recoveryStatus:{deliveryStatus:'Delivered',installationStatus:'Completed',invoiceStatus:'Submitted',systemPaymentStatus:payment,paymentStatus:payment,systemInvoices:[{invoice,amount:'450000.00',paymentReceived:payment==='Received'}],dataRequired:{fields:['Remaining system payment status']}}});
const source=(rows:any[],paidOn:[string,string][]=[]):UpsBillingSource=>({rows,paidOn:new Map(paidOn)});

test('a UPS site takes its remaining system payment from Billing when Billing has its invoice',()=>{
 const s=source([billingRow('27-10065',{pending:'0'}),billingRow('27-10066'),billingRow('27-10067'),{...billingRow('27-10067'),id:'dup'},{...billingRow('27-10068',{pending:'0'}),customer:'Meezan Bank Limited'}],[['system:'+UBL+':27-10065','2026-12-10']]);
 assert.deepEqual(siteBillingPayment(site('65/250',' 27-10065 '),s,UBL),{source:'Accounts → Billing',status:'Received',date:'2026-12-10',amount:'450000.00',invoices:[{key:'27-10065',invoice:'27-10065',billingRowId:'system:'+UBL+':27-10065',paid:true}]});
 assert.equal(siteBillingPayment(site('66/250','27-10066','Received'),s,UBL)!.status,'Pending','Billing wins over a hand-entered Received');
 assert.equal(siteBillingPayment(site('67/250','27-10067'),s,UBL),null,'two Billing rows: not guessed');
 assert.equal(siteBillingPayment(site('68/250','27-10068'),s,UBL),null,'another bank\'s row is never used');
 assert.equal(siteBillingPayment(site('69/250','27-10069','Received'),s,UBL),null,'not in Billing: the entry here stays');
 assert.equal(siteBillingPayment(site('65/250','27-10065'),null,UBL),null,'Billing unreadable: the register is unchanged');
});

test('receivables ageing and Data Required follow Billing; a typed payment is not used for a Billing invoice',()=>{
 const register={customer:'UBL',configuration:'6-10',projectReference:'CHP-999',totalSites:250,sites:[site('65/250','27-10065'),site('66/250','27-10066')]};
 const s=source([billingRow('27-10065',{pending:'0'}),billingRow('27-10066')]);
 const overlaid=withBillingPayments(register,s,UBL);
 assert.equal(overlaid.sites[0].recoveryStatus.systemPaymentStatus,'Received');
 assert.equal(overlaid.sites[0].recoveryStatus.systemInvoices[0].paymentReceived,true);
 assert.equal(register.sites[0].recoveryStatus.systemPaymentStatus,'Pending','the stored register is not changed');
 const ageing=(r:any)=>upsReceivablesAgeing({sites:r.sites},new Date('2026-12-18T06:00:00Z'));
 assert.notDeepEqual(ageing(overlaid),ageing(register),'the paid site leaves the receivables ageing');
 const rows=dataReviewRows(programRowsWithBilling([{program_key:'UPS:UBL:CHP-999',version:1,snapshot:{managementRegister:register}}],s,'UBL'));
 const paid=rows.find(r=>r.orderNumber==='65/250')!;
 assert.equal(paid.values.paymentStatus,'Received');assert.equal(paid.paymentFromBilling!.status,'Received');
 assert.ok(!paid.missing.some((m:string)=>/payment/i.test(m)),'no payment detail is asked for');
 // Saving the form with a typed payment: Billing has the invoice, so the typed payment is ignored and not validated.
 const values={siteName:'Site 65',deliveryStatus:'Delivered',installationStatus:'Completed',deliveryDate:'2026-09-01',installationDate:'2026-09-02',ipoSharedDate:null,invoiceReference:'27-10065',invoiceAmount:'450000.00',invoiceStatus:'Submitted',invoiceSubmittedDate:'2026-09-03',paymentStatus:'Received',paymentReceivedDate:'2026-09-04',paymentReceivedAmount:'1.00',delayOwner:'Unclassified'};
 const change=correctUpsReviewSnapshot({managementRegister:register},{programKey:'UPS:UBL:CHP-999',expectedVersion:1,orderNumber:'65/250',values,notes:'Checked.'},'manager',new Date('2026-12-18T06:00:00Z'),{source:s,customer:UBL});
 const saved=change.snapshot.managementRegister.sites[0].recoveryStatus;
 assert.equal(saved.paymentReceivedAmount,'','the typed amount is not stored');assert.equal(saved.dataRequired,undefined,'nothing left to enter');
 assert.throws(()=>correctUpsReviewSnapshot({managementRegister:register},{programKey:'UPS:UBL:CHP-999',expectedVersion:1,orderNumber:'65/250',values:{...values,invoiceReference:'27-19999'},notes:'Checked.'},'manager',new Date('2026-12-18T06:00:00Z'),{source:s,customer:UBL}),/fully paid/,'an invoice Billing does not have is still checked as before');
});
