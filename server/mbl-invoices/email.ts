import {balance,daysWithMbl,displayDate,mblHighlightDays,mblStatus,pkr,received,type MblPaymentLike,type WeeklySummaryData} from '../../shared/mbl-invoices.js';

/** Notify-only emails to MBL, in Power Zone colours (red #EA353C, blue #3F4496, charcoal #393939).
 * Owner rules: no buttons or links, no "please confirm", and no bank or payment details of any kind. */
export interface MblBrand {signature:string;footerAddress:string;footerUan:string}
export const logoCid='pz-logo@powerzone';
const esc=(v:unknown)=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]!);
export interface EmailFigure {label:string;value:string;note?:string;alert?:boolean}
export interface EmailTable {head:string[];rows:string[][];right?:number[];alertRows?:number[]}
export interface EmailContent {title:string;intro:string[];figures:EmailFigure[];table?:EmailTable;tableTitle?:string;attachmentNote?:string}

export function renderMblEmail(content:EmailContent,brand:MblBrand,logoSrc=`cid:${logoCid}`){
 const figures=content.figures.map(f=>`<td valign="top" style="padding:6px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e3e3ea;border-top:3px solid ${f.alert?'#EA353C':'#3F4496'};border-radius:6px;background:#ffffff"><tr><td style="padding:12px 14px"><div style="font-size:12px;color:#6b6b76;line-height:1.4">${esc(f.label)}</div><div style="font-size:20px;font-weight:bold;color:${f.alert?'#EA353C':'#393939'};line-height:1.35;margin-top:4px">${esc(f.value)}</div>${f.note?`<div style="font-size:12px;color:#6b6b76;line-height:1.4;margin-top:2px">${esc(f.note)}</div>`:''}</td></tr></table></td>`).join('');
 const table=content.table?`${content.tableTitle?`<h2 style="font-size:15px;color:#3F4496;margin:22px 0 8px">${esc(content.tableTitle)}</h2>`:''}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:13px;color:#393939"><tr>${content.table.head.map((h,i)=>`<th align="${content.table!.right?.includes(i)?'right':'left'}" style="background:#3F4496;color:#ffffff;padding:8px 10px;font-weight:bold;font-size:12px">${esc(h)}</th>`).join('')}</tr>${content.table.rows.map((row,r)=>`<tr style="background:${r%2?'#f4f4f8':'#ffffff'}">${row.map((cell,i)=>`<td valign="top" align="${content.table!.right?.includes(i)?'right':'left'}" style="padding:8px 10px;border-bottom:1px solid #e3e3ea;${content.table!.alertRows?.includes(r)?'color:#EA353C;font-weight:bold;':''}">${esc(cell)}</td>`).join('')}</tr>`).join('')}</table>`:'';
 const html=`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(content.title)}</title></head><body style="margin:0;padding:0;background:#f2f2f5;font-family:Arial,Helvetica,sans-serif;color:#393939"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f2f2f5"><tr><td align="center" style="padding:20px 10px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:680px;background:#ffffff;border:1px solid #e3e3ea">
<tr><td style="background:#EA353C;height:8px;line-height:8px;font-size:0">&nbsp;</td></tr>
<tr><td style="padding:18px 24px 14px"><img src="${esc(logoSrc)}" width="150" alt="Power Zone" style="display:block;width:150px;height:auto;border:0"></td></tr>
<tr><td style="background:#3F4496;padding:14px 24px"><h1 style="margin:0;font-size:19px;line-height:1.35;color:#ffffff;font-weight:bold">${esc(content.title)}</h1></td></tr>
<tr><td style="padding:20px 24px 4px;font-size:14px;line-height:1.6">${content.intro.map(p=>`<p style="margin:0 0 12px">${esc(p)}</p>`).join('')}</td></tr>
${content.figures.length?`<tr><td style="padding:4px 18px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>${figures}</tr></table></td></tr>`:''}
${table?`<tr><td style="padding:6px 24px 8px">${table}</td></tr>`:''}
${content.attachmentNote?`<tr><td style="padding:14px 24px 0"><p style="margin:0;padding:10px 12px;background:#f4f4f8;border-left:3px solid #3F4496;font-size:13px;line-height:1.5">${esc(content.attachmentNote)}</p></td></tr>`:''}
<tr><td style="padding:18px 24px 20px;font-size:14px;line-height:1.6">${brand.signature.split(/\r?\n/).map(esc).join('<br>')}</td></tr>
<tr><td style="background:#393939;padding:14px 24px;color:#ffffff;font-size:12px;line-height:1.6">Power Zone Engineering &amp; Services<br>${esc(brand.footerAddress)}${brand.footerUan?`<br>UAN ${esc(brand.footerUan)}`:''}<br><span style="color:#EA353C;font-weight:bold">We light up your life</span></td></tr>
</table></td></tr></table></body></html>`;
 const text=[content.title,'',...content.intro.flatMap(p=>[p,'']),
  ...content.figures.map(f=>`${f.label}: ${f.value}${f.note?` (${f.note})`:''}`),'',
  ...(content.table?[...(content.tableTitle?[content.tableTitle]:[]),content.table.head.join(' | '),...content.table.rows.map(r=>r.join(' | ')),'']:[]),
  ...(content.attachmentNote?[content.attachmentNote,'']:[]),
  brand.signature,'','Power Zone Engineering & Services',brand.footerAddress,...(brand.footerUan?[`UAN ${brand.footerUan}`]:[]),'We light up your life'].join('\n');
 return {html,text};
}

export interface MblInvoiceRecord {
 id:string;invoice_number:string|null;po_reference:string;branch:string;description:string;amount:string|null;
 issue_date:string|null;invoice_pending:boolean;submitted_on:string|null;submission_method:string;paused:boolean;
}
const detailRows=(i:MblInvoiceRecord)=>[
 ['Invoice number',i.invoice_number??'TBC'],['PO / reference',i.po_reference||'Not entered'],['Branch / site',i.branch||'Not entered'],
 ...(i.description?[['Description',i.description]]:[]),['Invoice date',displayDate(i.issue_date)],['Submitted on (MBL stamp date)',displayDate(i.submitted_on)],['How submitted',i.submission_method],
];

export function submissionEmail(i:MblInvoiceRecord,stampedFilename:string|null):EmailContent{
 return {
  title:`Invoice ${i.invoice_number} submitted to MBL`,
  intro:['Dear Sir / Madam,',`This is to record that Power Zone invoice ${i.invoice_number} for PKR ${pkr(i.amount)} was submitted to MBL on ${displayDate(i.submitted_on)} (${i.submission_method.toLowerCase()}). The MBL stamp date on our copy is the submission date.`,'This note is for your records.'],
  figures:[{label:'Invoice amount (PKR)',value:pkr(i.amount)},{label:'Submitted on',value:displayDate(i.submitted_on)},{label:'PO / reference',value:i.po_reference||'Not entered'}],
  tableTitle:'Invoice details',table:{head:['Detail','Value'],rows:detailRows(i)},
  attachmentNote:stampedFilename?`Attached: our copy of the invoice with the MBL stamp (${stampedFilename}).`:undefined,
 };
}
export function followUpEmail(i:MblInvoiceRecord,payments:MblPaymentLike[],stage:number,today:string,stampedFilename:string|null):EmailContent{
 const days=daysWithMbl(i,payments,today)??0,bal=balance(i,payments),paid=received(payments),part=mblStatus(i,payments)==='Part paid';
 return {
  title:`Invoice ${i.invoice_number}: ${days} days with MBL`,
  intro:['Dear Sir / Madam,',`Power Zone invoice ${i.invoice_number} for PKR ${pkr(i.amount)} was submitted to MBL on ${displayDate(i.submitted_on)} and has now been with MBL for ${days} days.`,
   ...(part?[`PKR ${pkr(paid.toFixed(2))} has been received against it so far; the remaining balance is PKR ${pkr(bal)}.`]:[]),
   'This is status update '+stage+' for this invoice, for your records.'],
  figures:[{label:'Invoice amount (PKR)',value:pkr(i.amount)},{label:'Days with MBL',value:String(days),alert:days>mblHighlightDays},{label:'Balance (PKR)',value:pkr(bal)}],
  tableTitle:'Invoice details',table:{head:['Detail','Value'],rows:detailRows(i)},
  attachmentNote:stampedFilename?`Attached again for reference: our copy of the invoice with the MBL stamp (${stampedFilename}).`:undefined,
 };
}
export function weeklyEmail(s:WeeklySummaryData,pdfFilename:string):EmailContent{
 const rows=s.pending.rows;
 return {
  title:`Weekly summary: ${displayDate(s.weekStart)} to ${displayDate(s.weekEnd)}`,
  intro:['Dear Sir / Madam,',`Here is the weekly summary of Power Zone invoices with MBL for the 7 days to ${displayDate(s.weekEnd)}.`],
  figures:[
   {label:'Submitted to MBL this week',value:`PKR ${pkr(s.submitted.total)}`,note:`${s.submitted.count} ${s.submitted.count===1?'item':'items'}${s.submitted.tbc?`, ${s.submitted.tbc} amount TBC`:''}`},
   {label:'Payments received this week',value:`PKR ${pkr(s.payments.total)}`,note:`${s.payments.count} ${s.payments.count===1?'payment':'payments'}`},
   {label:'Total pending balance',value:`PKR ${pkr(s.pending.total)}`,note:`${s.pending.count} items${s.pending.tbc?`, ${s.pending.tbc} TBC`:''}, ${s.pending.over30} over ${mblHighlightDays} days`,alert:s.pending.over30>0},
  ],
  tableTitle:'Items with MBL',
  table:{head:['SR#','Invoice','Branch / site','Submitted on','Days with MBL','Balance (PKR)'],right:[4,5],alertRows:rows.map((r,n)=>r.days>mblHighlightDays?n:-1).filter(n=>n>=0),
   rows:rows.map((r,n)=>[String(n+1),r.invoice.invoice_number??'Invoice pending',r.invoice.branch||'Not entered',displayDate(r.invoice.submitted_on),String(r.days),pkr(r.balance)])},
  attachmentNote:`The full summary is attached as a PDF (${pdfFilename}).`,
 };
}
export function testEmail(senderAddress:string):EmailContent{
 return {title:'Test email from MBL invoice tracking',intro:[`This test email was sent from the Power Zone portal through ${senderAddress}.`,'If you can read it, the mailbox settings work. Nothing was sent to MBL.'],figures:[]};
}
