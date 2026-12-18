import {Decimal} from 'decimal.js';
import {billingReferences,invoiceKey as billingInvoiceKey} from '../accounts/billing-payments.js';

/** CSV import of existing MBL items (for example Muaz's export from the old office app).
 * Nothing is saved on a dry run. Rows already tracked are skipped, never duplicated; a row whose invoice
 * number matches exactly one Meezan row in Accounts → Billing is linked to it. Columns are documented in
 * docs/mbl-invoice-tracking.md. */
export interface ImportValues {
 invoiceNumber:string|null;poReference:string;branch:string;description:string;amount:string|null;issueDate:string|null;
 invoicePending:boolean;submittedOn:string|null;submittedBy:string;method:string;paused:boolean;stampedFile:string|null;invoiceFile:string|null;
}
export interface ImportPlanRow {line:number;action:'create'|'skip';reason?:string;values:ImportValues;billingRowId:string|null;billingNote?:string}

export function parseCsv(input:string){
 const rows:string[][]=[];let row:string[]=[],cell='',quoted=false;
 const text=input.replace(/^﻿/,'');
 for(let i=0;i<text.length;i++){
  const ch=text[i];
  if(quoted){if(ch==='"'){if(text[i+1]==='"'){cell+='"';i++;}else quoted=false;}else cell+=ch;continue;}
  if(ch==='"'&&cell==='')quoted=true;
  else if(ch===','){row.push(cell);cell='';}
  else if(ch==='\n'||ch==='\r'){if(ch==='\r'&&text[i+1]==='\n')i++;row.push(cell);rows.push(row);row=[];cell='';}
  else cell+=ch;
 }
 if(cell!==''||row.length){row.push(cell);rows.push(row);}
 return rows.filter(r=>r.some(c=>c.trim()!==''));
}
const headerKey=(h:string)=>h.toLowerCase().replace(/[^a-z0-9]/g,'');
const columns:Record<keyof ImportValues,string[]>={
 invoiceNumber:['invoicenumber','invoiceno','invoice','number','invoicenum'],
 poReference:['po','poreference','poref','reference','ponumber','poreferenceno'],
 branch:['branch','site','branchsite','branchorsite'],
 description:['description','desc','details'],
 amount:['amount','amountpkr','pkr','invoiceamount'],
 issueDate:['issuedate','invoicedate','issuedon','dateissued'],
 invoicePending:['invoicepending','pending'],
 submittedOn:['submittedon','stampdate','submitted','submissiondate','mblstampdate'],
 submittedBy:['submittedby'],
 method:['method','submissionmethod','howsubmitted','submittedvia'],
 paused:['paused','followupspaused'],
 stampedFile:['stampedfile','stampedcopy','stamped','stampedpdf','stampedscan'],
 invoiceFile:['invoicefile','invoicepdf'],
};
const months=['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
/** Dates as 2026-10-15, 15-Oct-2026, 15 Oct 2026 or 15/10/2026 (day first). */
export function importDate(value:string):string|null|undefined{
 const v=value.trim();if(!v)return null;
 let y:number,m:number,d:number,match;
 if((match=v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/)))[y,m,d]=[+match[1],+match[2],+match[3]];
 else if((match=v.match(/^(\d{1,2})[- ]([A-Za-z]{3})[A-Za-z]*[- ,]+(\d{2,4})$/))){const mi=months.indexOf(match[2].toLowerCase());if(mi<0)return undefined;[d,m,y]=[+match[1],mi+1,+match[3]<100?2000+ +match[3]:+match[3]];}
 else if((match=v.match(/^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/)))[d,m,y]=[+match[1],+match[2],+match[3]];
 else return undefined;
 const iso=`${y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
 return new Date(iso+'T00:00:00Z').toISOString().startsWith(iso)?iso:undefined;
}
const yes=(v:string)=>/^(y|yes|true|1|on)$/i.test(v.trim());
const norm=(v:string|null|undefined)=>String(v??'').trim().toLowerCase().replace(/\s+/g,' ');
const invoiceKey=(v:unknown)=>String(v??'').trim().toLowerCase();

export function planImport(csv:string,existing:{invoice_number:string|null;po_reference:string;branch:string;description:string;invoice_pending:boolean}[],billing:Record<string,any>[],today:string){
 const table=parseCsv(csv),errors:string[]=[];
 if(table.length<2)return {rows:[] as ImportPlanRow[],errors:['The CSV needs a header row and at least one item.'],columns:[] as string[]};
 const header=table[0].map(headerKey),index:Partial<Record<keyof ImportValues,number>>={};
 for(const [field,names] of Object.entries(columns) as [keyof ImportValues,string[]][]){const at=header.findIndex(h=>names.includes(h));if(at>=0)index[field]=at;}
 if(index.invoiceNumber===undefined&&index.invoicePending===undefined)errors.push('The CSV needs an "Invoice number" column (and "Invoice pending" for items not invoiced yet).');
 const known=new Set(existing.filter(e=>e.invoice_number).map(e=>invoiceKey(e.invoice_number)));
 const knownPending=new Set(existing.filter(e=>e.invoice_pending).map(e=>[e.po_reference,e.branch,e.description].map(norm).join('|')));
 const seen=new Set<string>(),rows:ImportPlanRow[]=[];
 for(const [n,cells] of table.slice(1).entries()){
  const line=n+2,get=(f:keyof ImportValues)=>index[f]===undefined?'':String(cells[index[f]!]??'').trim();
  const problems:string[]=[];
  const amountText=get('amount').replace(/,/g,'').replace(/^pkr\s*/i,'');
  let amount:string|null=null;
  if(amountText&&!/^tbc$/i.test(amountText)){if(/^\d{1,12}(\.\d{1,2})?$/.test(amountText)&&new Decimal(amountText).gt(0))amount=new Decimal(amountText).toFixed(2);else problems.push(`amount "${get('amount')}" is not a number`);}
  const dates:Record<string,string|null>={};
  for(const f of ['issueDate','submittedOn'] as const){const d=importDate(get(f));if(d===undefined)problems.push(`${f==='issueDate'?'issue date':'submitted on'} "${get(f)}" is not a date`);else dates[f]=d;}
  if(dates.submittedOn&&dates.submittedOn>today)problems.push('submitted on is in the future');
  const invoiceNumber=get('invoiceNumber')||null;
  const invoicePending=yes(get('invoicePending'))||(!invoiceNumber&&!amount);
  if(!invoicePending&&(!invoiceNumber||!amount))problems.push('a raised invoice needs its number and amount (or mark it invoice pending)');
  const values:ImportValues={invoiceNumber,poReference:get('poReference').slice(0,120),branch:get('branch').slice(0,200),description:get('description').slice(0,1000),amount,issueDate:dates.issueDate??null,invoicePending,submittedOn:dates.submittedOn??null,submittedBy:get('submittedBy').slice(0,120),method:get('method').slice(0,60)||'By hand',paused:yes(get('paused')),stampedFile:get('stampedFile')||null,invoiceFile:get('invoiceFile')||null};
  if(problems.length){rows.push({line,action:'skip',reason:'Fix the CSV: '+problems.join('; ')+'.',values,billingRowId:null});continue;}
  const key=invoiceNumber?'n:'+invoiceKey(invoiceNumber):'p:'+[values.poReference,values.branch,values.description].map(norm).join('|');
  if(invoiceNumber&&known.has(invoiceKey(invoiceNumber))){rows.push({line,action:'skip',reason:'Already tracked in this module.',values,billingRowId:null});continue;}
  if(!invoiceNumber&&knownPending.has(key.slice(2))){rows.push({line,action:'skip',reason:'An invoice-pending item with the same PO, branch and description is already tracked.',values,billingRowId:null});continue;}
  if(seen.has(key)){rows.push({line,action:'skip',reason:'Repeated in this CSV.',values,billingRowId:null});continue;}
  seen.add(key);
  let billingRowId:string|null=null,billingNote:string|undefined;
  if(invoiceNumber){
   // Same comparison as the live payment link (billing-payments.ts): spaces, case and suffixes do not matter.
   const matches=billing.filter(r=>billingReferences(r).includes(billingInvoiceKey(invoiceNumber)??''));
   if(matches.length===1){billingRowId=matches[0].id;billingNote=`Matches Accounts → Billing: ${matches[0].site??''}`.trim();}
   else if(matches.length>1)billingNote=`${matches.length} Billing rows share this number; link it on the item page.`;
   else billingNote='Not found in Accounts → Billing.';
  }
  rows.push({line,action:'create',values,billingRowId,billingNote});
 }
 return {rows,errors,columns:(Object.keys(index) as string[])};
}
