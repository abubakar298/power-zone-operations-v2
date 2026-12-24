import {Decimal} from 'decimal.js';

/** MBL (Meezan Bank) invoice tracking rules, from Muaz's brief (Accounts, November 2026).
 * There are no payment terms or due dates: we only track days with MBL since its stamp date. */

export type MblStatus='Invoice pending'|'Paid'|'Part paid'|'With MBL'|'Draft';
export const mblStatuses:readonly MblStatus[]=['Invoice pending','With MBL','Part paid','Paid','Draft'];
/** Days with MBL above this are highlighted. */
export const mblHighlightDays=30;

/** The Billing customer whose payments this tracker reads (more banks may follow; the code takes it as a value). */
export const mblBillingCustomer='Meezan Bank Limited';
/** `uncounted`: an amount entered here by hand on an item whose payments come from Accounts → Billing.
 * It is shown but not counted (Billing counts that money); its tax withheld still counts. */
export interface MblPaymentLike {amount:string;tax_withheld?:string|null;removed?:boolean;uncounted?:boolean}
export interface MblInvoiceLike {
 invoice_pending:boolean;
 amount:string|null;
 submitted_on:string|null;
 paused?:boolean;
}

const PKT_OFFSET_MS=5*60*60*1000;
/** Pakistan has no daylight saving: PKT is always UTC+5. */
export function pktParts(now:Date){
 const t=new Date(now.getTime()+PKT_OFFSET_MS);
 return {date:t.toISOString().slice(0,10),weekday:t.getUTCDay(),minutes:t.getUTCHours()*60+t.getUTCMinutes()};
}
export const pktDate=(now:Date)=>pktParts(now).date;
export function addDays(date:string,days:number){
 const d=new Date(date+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10);
}
export function daysBetween(from:string,to:string){
 return Math.round((Date.parse(to+'T00:00:00Z')-Date.parse(from+'T00:00:00Z'))/86400000);
}
/** The UTC instant of a PKT date and HH:MM. */
export function pktInstant(date:string,time:string){return new Date(Date.parse(`${date}T${time}:00Z`)-PKT_OFFSET_MS);}

/** Payments settle an invoice by the money received plus the tax MBL withheld for it. */
export function settled(payments:MblPaymentLike[]){
 return payments.filter(p=>!p.removed).reduce((n,p)=>n.plus(p.uncounted?0:p.amount).plus(p.tax_withheld||0),new Decimal(0));
}
export function received(payments:MblPaymentLike[]){
 return payments.filter(p=>!p.removed&&!p.uncounted).reduce((n,p)=>n.plus(p.amount),new Decimal(0));
}
/** Balance = amount − payments. Unknown while the amount is not entered (shown as TBC, never 0). */
export function balance(invoice:MblInvoiceLike,payments:MblPaymentLike[]):string|null{
 if(invoice.invoice_pending||invoice.amount==null)return null;
 return Decimal.max(0,new Decimal(invoice.amount).minus(settled(payments))).toFixed(2);
}
/** Status in the brief's priority order: Invoice pending > Paid > Part paid > With MBL > Draft. */
export function mblStatus(invoice:MblInvoiceLike,payments:MblPaymentLike[]):MblStatus{
 if(invoice.invoice_pending)return 'Invoice pending';
 const paid=settled(payments);
 if(invoice.amount!=null&&paid.gte(invoice.amount))return 'Paid';
 if(paid.gt(0))return 'Part paid';
 if(invoice.submitted_on)return 'With MBL';
 return 'Draft';
}
/** Days since the MBL stamp date, for anything submitted and not yet paid. */
export function daysWithMbl(invoice:MblInvoiceLike,payments:MblPaymentLike[],today:string):number|null{
 if(!invoice.submitted_on||mblStatus(invoice,payments)==='Paid')return null;
 return Math.max(0,daysBetween(invoice.submitted_on,today));
}

/** Follow-ups go Monday to Friday, 09:00 to 18:00 PKT only. */
export function inFollowUpWindow(now:Date){
 const p=pktParts(now);
 return p.weekday>=1&&p.weekday<=5&&p.minutes>=9*60&&p.minutes<18*60;
}
/** The most recent scheduled weekly summary at or before `now` (PKT weekday and HH:MM). */
export function latestWeeklySlot(now:Date,weekday:number,time:string){
 const today=pktDate(now),todayWeekday=pktParts(now).weekday;
 let date=addDays(today,-((todayWeekday-weekday+7)%7));
 if(pktInstant(date,time).getTime()>now.getTime())date=addDays(date,-7);
 return {weekEnd:date,weekStart:addDays(date,-6),at:pktInstant(date,time)};
}
/** If the server was off at summary time, the summary is made at the next start, up to 6 days late. */
export const weeklyCatchUpMs=6*24*60*60*1000;

/** Batched emails (user decision, 1 December 2026): MBL gets at most one daily "invoices submitted" email
 * and one weekly status email. Both go on working days only: Monday to Friday, not a listed holiday. */
export function isWorkingDay(date:string,holidays:readonly string[]){
 const weekday=new Date(date+'T00:00:00Z').getUTCDay();
 return weekday>=1&&weekday<=5&&!holidays.includes(date);
}
export function nextWorkingDay(date:string,holidays:readonly string[]){
 let day=date;
 for(let i=0;i<31&&!isWorkingDay(day,holidays);i++)day=addDays(day,1);
 return day;
}
const minutesOf=(time:string)=>{const [h,m]=time.split(':').map(Number);return h*60+m;};
/** The daily email is made once a working day, from its time (PKT); returns that PKT date when due. */
export function dailyEmailDue(now:Date,time:string,holidays:readonly string[]){
 const p=pktParts(now);
 return isWorkingDay(p.date,holidays)&&p.minutes>=minutesOf(time)?p.date:null;
}
/** What one daily email covers (user decision, 24 December 2026): submissions recorded before its time that day.
 * Later ones wait for the next working day. It looks back 7 days, or to the previous working day's cut-off when
 * holidays make that longer, so a late submission is never missed. */
export function dailyEmailWindow(date:string,time:string,holidays:readonly string[]){
 let previous=addDays(date,-1);
 for(let i=0;i<31&&!isWorkingDay(previous,holidays);i++)previous=addDays(previous,-1);
 const week=addDays(date,-7);
 return {from:pktInstant(previous<week?previous:week,time),until:pktInstant(date,time)};
}
/** The weekly status email: the chosen weekday and time, moved to the next working day when that day is a
 * weekend or holiday; caught up within 6 days if the server was off. The week still ends on the chosen day. */
export function weeklyStatusDue(now:Date,weekday:number,time:string,holidays:readonly string[],existingWeekEnds:Set<string>){
 const slot=latestWeeklySlot(now,weekday,time);
 if(existingWeekEnds.has(slot.weekEnd))return null;
 const at=pktInstant(nextWorkingDay(slot.weekEnd,holidays),time);
 if(at.getTime()>now.getTime()||now.getTime()-at.getTime()>weeklyCatchUpMs)return null;
 return {...slot,at};
}

/** PKR with commas, whole rupees; missing amounts are never shown as 0. */
export function pkr(value:string|null|undefined,missing='TBC'){
 if(value==null||value==='')return missing;
 // Whole rupees, no ".00" (user, 17 Dec 2026): amounts print rounded to the rupee.
 return new Decimal(value).toFixed(0,Decimal.ROUND_HALF_UP).replace(/\B(?=(\d{3})+(?!\d))/g,',');
}
export function displayDate(value:string|null|undefined){
 if(!value||!/^\d{4}-\d{2}-\d{2}$/.test(value))return 'Not entered';
 return new Intl.DateTimeFormat('en-GB',{day:'2-digit',month:'short',year:'numeric',timeZone:'UTC'}).format(new Date(value+'T00:00:00Z'));
}
/** Subject line from the brief: `Invoice <number> | MBL <branch> | PKR <amount>`. */
export function mblSubject(invoice:{invoice_number:string|null;branch:string;amount:string|null}){
 return `Invoice ${invoice.invoice_number??'TBC'} | MBL ${invoice.branch||'branch not entered'} | PKR ${pkr(invoice.amount)}`.replace(/[\r\n]+/g,' ');
}

export interface MblRecipientSettings {mbl_to:string[];mbl_cc:string[];internal_cc:string[];delivery_mode:'test'|'live'}
const norm=(a:string)=>a.trim().toLowerCase();
/** Test mode sends only to our internal CC list, never to an MBL address. Live sends To MBL, CC MBL + internal. */
export function mblRecipients(s:MblRecipientSettings,mode=s.delivery_mode){
 const mbl=new Set([...s.mbl_to,...s.mbl_cc].map(norm));
 if(mode==='test'){
  const to=[...new Set(s.internal_cc.map(norm))].filter(a=>!mbl.has(a));
  return {to,cc:[] as string[]};
 }
 const to=[...new Set(s.mbl_to.map(norm))];
 const cc=[...new Set([...s.mbl_cc,...s.internal_cc].map(norm))].filter(a=>!to.includes(a));
 return {to,cc};
}
/** Automatic follow-ups and the weekly email need somewhere safe to go: MBL contacts in Live, internal CC in Test. */
export function mblContactsReady(s:MblRecipientSettings){
 return mblRecipients(s).to.length>0;
}

export interface WeeklyInvoice extends MblInvoiceLike {id:string;invoice_number:string|null;po_reference:string;branch:string;description:string;payments:(MblPaymentLike&{received_on:string|null;reference?:string})[]}
/** Three boxes and three tables of the weekly summary for the 7 days ending `weekEnd`. */
export function weeklySummary(invoices:WeeklyInvoice[],weekStart:string,weekEnd:string){
 const within=(d:string|null)=>!!d&&d>=weekStart&&d<=weekEnd;
 const submitted=invoices.filter(i=>within(i.submitted_on)).sort((a,b)=>String(a.submitted_on).localeCompare(String(b.submitted_on))||String(a.invoice_number).localeCompare(String(b.invoice_number)));
 const submittedTotal=submitted.reduce((n,i)=>i.amount==null||i.invoice_pending?n:n.plus(i.amount),new Decimal(0));
 // Payments with a date in the week; Billing money with no recorded date counts only in the balances.
 const payments=invoices.flatMap(i=>i.payments.filter(p=>!p.removed&&!p.uncounted&&within(p.received_on)).map(p=>({invoice:i,payment:p as typeof p&{received_on:string}}))).sort((a,b)=>a.payment.received_on.localeCompare(b.payment.received_on));
 const receivedTotal=payments.reduce((n,p)=>n.plus(p.payment.amount),new Decimal(0));
 const pending=invoices.filter(i=>i.submitted_on&&i.submitted_on<=weekEnd&&mblStatus(i,i.payments)!=='Paid').map(i=>({invoice:i,status:mblStatus(i,i.payments),balance:balance(i,i.payments),days:Math.max(0,daysBetween(i.submitted_on!,weekEnd))})).sort((a,b)=>b.days-a.days||String(a.invoice.invoice_number).localeCompare(String(b.invoice.invoice_number)));
 const pendingTotal=pending.reduce((n,p)=>p.balance==null?n:n.plus(p.balance),new Decimal(0));
 return {
  weekStart,weekEnd,
  submitted:{count:submitted.length,total:submittedTotal.toFixed(2),tbc:submitted.filter(i=>i.invoice_pending||i.amount==null).length,rows:submitted},
  payments:{count:payments.length,total:receivedTotal.toFixed(2),rows:payments},
  pending:{count:pending.length,total:pendingTotal.toFixed(2),tbc:pending.filter(p=>p.balance==null).length,over30:pending.filter(p=>p.days>mblHighlightDays).length,rows:pending},
 };
}
export type WeeklySummaryData=ReturnType<typeof weeklySummary>;
