import {Decimal} from 'decimal.js';
import {displayDate,mblHighlightDays,pkr,type WeeklySummaryData} from '../../shared/mbl-invoices.js';

/** Notify-only emails to MBL, in Power Zone colours (red #EA353C, blue #3F4496, charcoal #393939).
 * Owner rules: no buttons or links, no "please confirm", and no bank or payment details of any kind. */
export interface MblBrand {signature:string;footerAddress:string;footerUan:string}
/** Emails carried the logo as an inline image until 18 December 2026; Gmail lists it as an attachment,
 * so the user asked for it to go (18 December 2026). The header is now a text wordmark: no image is sent. */
export const logoCid='pz-logo@powerzone';
/** Removes the old logo row from an email made before the change, so it never shows a broken image. */
export const withoutLogo=(html:string)=>html.replace(/<tr><td[^>]*><img src="cid:pz-logo@powerzone"[^>]*><\/td><\/tr>\n?/,WORDMARK_ROW);
const WORDMARK_ROW=`<tr><td style="padding:16px 24px 12px;font-family:Arial,Helvetica,sans-serif;line-height:1"><span style="font-size:26px;font-weight:bold;color:#EA353C;letter-spacing:1px">POWER</span><span style="font-size:22px;font-weight:bold;color:#3F4496;margin-left:6px">zone</span></td></tr>
`;
const esc=(v:unknown)=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]!);
export interface EmailFigure {label:string;value:string;note?:string;alert?:boolean}
export interface EmailTable {head:string[];rows:string[][];right?:number[];alertRows?:number[]}
export interface EmailContent {title:string;intro:string[];figures:EmailFigure[];table?:EmailTable;tableTitle?:string;attachmentNote?:string}

export function renderMblEmail(content:EmailContent,brand:MblBrand){
 const figures=content.figures.map(f=>`<td valign="top" style="padding:6px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e3e3ea;border-top:3px solid ${f.alert?'#EA353C':'#3F4496'};background:#ffffff"><tr><td style="padding:12px 14px"><div style="font-size:12px;color:#6b6b76;line-height:1.4">${esc(f.label)}</div><div style="font-size:20px;font-weight:bold;color:${f.alert?'#EA353C':'#393939'};line-height:1.35;margin-top:4px">${esc(f.value)}</div>${f.note?`<div style="font-size:12px;color:#6b6b76;line-height:1.4;margin-top:2px">${esc(f.note)}</div>`:''}</td></tr></table></td>`).join('');
 const table=content.table?`${content.tableTitle?`<h2 style="font-size:15px;color:#3F4496;margin:22px 0 8px">${esc(content.tableTitle)}</h2>`:''}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:13px;color:#393939"><tr>${content.table.head.map((h,i)=>`<th align="${content.table!.right?.includes(i)?'right':'left'}" style="background:#3F4496;color:#ffffff;padding:8px 10px;font-weight:bold;font-size:12px">${esc(h)}</th>`).join('')}</tr>${content.table.rows.map((row,r)=>`<tr style="background:${r%2?'#f4f4f8':'#ffffff'}">${row.map((cell,i)=>`<td valign="top" align="${content.table!.right?.includes(i)?'right':'left'}" style="padding:8px 10px;border-bottom:1px solid #e3e3ea;${content.table!.alertRows?.includes(r)?'color:#EA353C;font-weight:bold;':''}">${esc(cell)}</td>`).join('')}</tr>`).join('')}</table>`:'';
 const html=`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(content.title)}</title></head><body style="margin:0;padding:0;background:#f2f2f5;font-family:Arial,Helvetica,sans-serif;color:#393939"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f2f2f5"><tr><td align="center" style="padding:20px 10px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:680px;background:#ffffff;border:1px solid #e3e3ea">
<tr><td style="background:#EA353C;height:8px;line-height:8px;font-size:0">&nbsp;</td></tr>
${WORDMARK_ROW}<tr><td style="background:#3F4496;padding:14px 24px"><h1 style="margin:0;font-size:19px;line-height:1.35;color:#ffffff;font-weight:bold">${esc(content.title)}</h1></td></tr>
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

/** Daily email: every invoice whose MBL stamp was recorded since the last one, in one table, with the stamped copies. */
export interface DigestRow {invoice_number:string|null;po_reference:string;branch:string;description:string;amount:string|null;submitted_on:string|null}
export function digestEmail(rows:DigestRow[],date:string,attachmentNote:string):EmailContent{
 const total=rows.reduce((n,r)=>r.amount==null?n:n.plus(r.amount),new Decimal(0));
 return {
  title:`Invoices submitted to MBL: ${displayDate(date)}`,
  intro:['Dear Sir / Madam,',`For your records, these Power Zone invoices were submitted to MBL. The MBL stamp date on our copy is the submission date.`],
  figures:[{label:'Invoices',value:String(rows.length)},{label:'Total amount (PKR)',value:pkr(total.toFixed(2))}],
  tableTitle:'Invoices',
  table:{head:['SR#','Invoice','PO / reference','Branch / site','Submitted on','Amount (PKR)'],right:[5],
   rows:rows.map((r,n)=>[String(n+1),r.invoice_number??'TBC',r.po_reference||'Not entered',[r.branch,r.description].filter(Boolean).join(' - ')||'Not entered',displayDate(r.submitted_on),pkr(r.amount)])},
  attachmentNote,
 };
}
/** Weekly status email: the one regular email about everything still with MBL (replaces per-invoice follow-ups). */
export function weeklyEmail(s:WeeklySummaryData,attachmentNote:string):EmailContent{
 const rows=s.pending.rows;
 return {
  title:`Weekly status: invoices with MBL, ${displayDate(s.weekStart)} to ${displayDate(s.weekEnd)}`,
  intro:['Dear Sir / Madam,',`Here is this week's status of Power Zone invoices with MBL, up to ${displayDate(s.weekEnd)}. Days with MBL are counted from the MBL stamp date on our copy.`],
  figures:[
   {label:'Submitted to MBL this week',value:`PKR ${pkr(s.submitted.total)}`,note:`${s.submitted.count} ${s.submitted.count===1?'item':'items'}${s.submitted.tbc?`, ${s.submitted.tbc} amount TBC`:''}`},
   {label:'Payments received this week',value:`PKR ${pkr(s.payments.total)}`,note:`${s.payments.count} ${s.payments.count===1?'payment':'payments'}`},
   {label:'Total pending balance',value:`PKR ${pkr(s.pending.total)}`,note:`${s.pending.count} items${s.pending.tbc?`, ${s.pending.tbc} TBC`:''}, ${s.pending.over30} over ${mblHighlightDays} days`,alert:s.pending.over30>0},
  ],
  tableTitle:'Invoices with MBL, oldest first',
  table:{head:['SR#','Invoice','Branch / site','Submitted on','Days with MBL','Balance (PKR)'],right:[4,5],alertRows:rows.map((r,n)=>r.days>mblHighlightDays?n:-1).filter(n=>n>=0),
   rows:rows.map((r,n)=>[String(n+1),r.invoice.invoice_number??'Invoice pending',r.invoice.branch||'Not entered',displayDate(r.invoice.submitted_on),String(r.days),pkr(r.balance)])},
  attachmentNote,
 };
}
export function testEmail(senderAddress:string):EmailContent{
 return {title:'Test email from MBL invoice tracking',intro:[`This test email was sent from the Power Zone portal through ${senderAddress}.`,'If you can read it, the mailbox settings work. Nothing was sent to MBL.'],figures:[]};
}
