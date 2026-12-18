import type {Pool} from 'pg';
import {Decimal} from 'decimal.js';
import {AccountsSourceRegisters} from '../accounts/source-registers.js';
import {billingPaidInFull,billingReferences,invoiceKey,type BillingRow} from '../accounts/billing-payments.js';

/** The Management UPS register takes the remaining system payment from Accounts → Billing (user request,
 * 18 December 2026: "all payments received, not just MBL"). Accounts records the payment once, in Billing.
 * A site whose system invoices are each found in exactly one Billing row of its bank shows Billing's status;
 * the register's own payment fields are then neither asked for nor used. A site Billing does not have keeps
 * the payment entered in Data Required, so nothing is lost. Nothing is written: Billing is read each time. */
export const upsBillingCustomer={UBL:'United Bank Limited',MBL:'Meezan Bank Limited'} as const;
export type UpsCustomerCode=keyof typeof upsBillingCustomer;
export interface UpsBillingSource {rows:BillingRow[];paidOn:Map<string,string>}
export interface UpsBillingPayment {source:'Accounts → Billing';status:'Received'|'Pending';date:string|null;amount:string|null;invoices:{key:string;invoice:string;billingRowId:string;paid:boolean}[]}

/** The site's remaining system invoice numbers: its system invoices, else the reference entered in Data Required. */
export function siteSystemInvoices(site:any){
 const status=site?.recoveryStatus??{};
 const listed:unknown[]=(status.systemInvoices??[]).map((i:any)=>i?.invoice);
 const raw:unknown[]=listed.length?listed:[status.dataReview?.values?.invoiceReference,site?.invoiceReference];
 return [...new Set(raw.map(invoiceKey).filter((k):k is string=>!!k))];
}
/** Billing's payment position for one site, or null when Billing does not have every one of its invoices. */
export function siteBillingPayment(site:any,source:UpsBillingSource|null,customer:string):UpsBillingPayment|null{
 if(!source)return null;
 const keys=siteSystemInvoices(site);
 if(!keys.length)return null;
 const own=source.rows.filter(r=>r.customer===customer),invoices:UpsBillingPayment['invoices']=[],rows:BillingRow[]=[];
 for(const key of keys){
  const hits=own.filter(r=>billingReferences(r).includes(key));
  if(hits.length!==1)return null;
  rows.push(hits[0]);invoices.push({key,invoice:String(hits[0].invoice??key),billingRowId:hits[0].id,paid:billingPaidInFull(hits[0])});
 }
 const received=invoices.every(i=>i.paid);
 const dates=rows.map(r=>source.paidOn.get(r.id)??r.lastPaymentDate??null);
 const amounts=rows.map(r=>r.amount);
 return {source:'Accounts → Billing',status:received?'Received':'Pending',
  date:received&&dates.every(Boolean)?(dates as string[]).sort().at(-1)!:null,
  amount:received&&amounts.every(a=>a!=null&&a!=='')?amounts.reduce((n:Decimal,a)=>n.plus(a),new Decimal(0)).toFixed(2):null,invoices};
}
/** The register as Billing shows it: payment status, date, amount and each system invoice's paid flag. */
export function withBillingPayments(register:any,source:UpsBillingSource|null,customer:string){
 if(!register?.sites||!source)return register;
 return {...register,sites:register.sites.map((site:any)=>{
  const payment=siteBillingPayment(site,source,customer);
  if(!payment)return site;
  const status=site.recoveryStatus??{};
  return {...site,recoveryStatus:{...status,systemPaymentStatus:payment.status,paymentStatus:payment.status,paymentReceivedDate:payment.date,paymentReceivedAmount:payment.amount??'',paymentFromBilling:payment,
   systemInvoices:(status.systemInvoices??[]).map((i:any)=>{const m=payment.invoices.find(x=>x.key===invoiceKey(i?.invoice));return m?{...i,paymentReceived:m.paid}:i;})}};
 })};
}
/** Applies Billing to every program row's register (rows as read from ups_management_program_versions). */
export function programRowsWithBilling<T extends {snapshot:any}>(rows:T[],source:UpsBillingSource|null,code:UpsCustomerCode):T[]{
 if(!source)return rows;
 return rows.map(p=>p.snapshot?.managementRegister?{...p,snapshot:{...p.snapshot,managementRegister:withBillingPayments(p.snapshot.managementRegister,source,upsBillingCustomer[code])}}:p);
}
/** Billing rows plus the date of each row's full payment (transaction details). null if Billing cannot be read:
 * the register then shows its own entries, as before. */
export async function upsBillingSource(pool:Pool):Promise<UpsBillingSource|null>{
 try{
  const billing=await new AccountsSourceRegisters(pool).billingForSystem();
  const rows=billing?.rows??[];
  const paidOn=new Map<string,string>((await pool.query('SELECT source_row_id,max(payment_date)::text AS paid_on FROM accounts_payment_records GROUP BY source_row_id')).rows.map(r=>[r.source_row_id,r.paid_on]));
  return {rows,paidOn};
 }catch(error){
  console.error(JSON.stringify({event:'ups_register.billing_unreadable',error:String((error as Error)?.message??error).slice(0,200)}));
  return null;
 }
}
