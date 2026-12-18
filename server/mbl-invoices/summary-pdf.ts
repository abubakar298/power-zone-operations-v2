import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {jsPDF} from 'jspdf';
import {autoTable} from 'jspdf-autotable';
import {displayDate,mblHighlightDays,pkr,type WeeklySummaryData} from '../../shared/mbl-invoices.js';

let cachedLogo:Buffer|null|undefined;
/** The 600 px brand logo (about 43 kB), in the weekly PDF only (emails carry no image). Missing file = no logo. */
export function brandLogo(){
 if(cachedLogo!==undefined)return cachedLogo;
 for(const path of ['dist/web/brand/power-zone-logo-600.png','web/public/brand/power-zone-logo-600.png']){
  try{cachedLogo=readFileSync(resolve(path));return cachedLogo;}catch{/* try the next place */}
 }
 cachedLogo=null;return cachedLogo;
}
const text=(v:unknown)=>String(v??'').replace(/[‐-―−]/g,'-').replace(/[‘’]/g,"'").replace(/[“”]/g,'"').replace(/[^\x20-\x7e\n]/g,' ');
const RED:[number,number,number]=[234,53,60],BLUE:[number,number,number]=[63,68,150],CHARCOAL:[number,number,number]=[57,57,57];

/** One A4 landscape page (more only if the lists are long): three boxes, then three tables. Compressed. */
export function weeklySummaryPdf(s:WeeklySummaryData,madeAt:Date){
 const pdf=new jsPDF({orientation:'landscape',format:'a4',compress:true});
 const W=pdf.internal.pageSize.getWidth(),H=pdf.internal.pageSize.getHeight();
 pdf.setProperties({title:`MBL weekly summary ${s.weekStart} to ${s.weekEnd}`,subject:'MBL invoice tracking',creator:'Power Zone'});
 const logo=brandLogo();
 const header=()=>{
  pdf.setFillColor(...RED);pdf.rect(0,0,W,3,'F');
  if(logo)pdf.addImage(new Uint8Array(logo),'PNG',12,7,30,30*0.63,'pz-mbl-logo','FAST');
  pdf.setFillColor(...BLUE);pdf.rect(48,7,W-60,12,'F');
  pdf.setFont('helvetica','bold');pdf.setFontSize(13);pdf.setTextColor(255,255,255);
  pdf.text(text(`MBL invoices - weekly summary: ${displayDate(s.weekStart)} to ${displayDate(s.weekEnd)}`),52,15);
  pdf.setFont('helvetica','normal');pdf.setFontSize(7.5);pdf.setTextColor(...CHARCOAL);
  pdf.text(text(`Made ${madeAt.toISOString().slice(0,16).replace('T',' ')} UTC  |  Days with MBL are counted to ${displayDate(s.weekEnd)}; over ${mblHighlightDays} days in red.`),48,24);
 };
 header();
 const boxes=[
  {label:'Submitted to MBL this week',value:`PKR ${pkr(s.submitted.total)}`,note:`${s.submitted.count} items${s.submitted.tbc?`, ${s.submitted.tbc} amount TBC`:''}`,alert:false},
  {label:'Payments received this week',value:`PKR ${pkr(s.payments.total)}`,note:`${s.payments.count} payments`,alert:false},
  {label:'Total pending balance',value:`PKR ${pkr(s.pending.total)}`,note:`${s.pending.count} items${s.pending.tbc?`, ${s.pending.tbc} TBC`:''}, ${s.pending.over30} over ${mblHighlightDays} days`,alert:s.pending.over30>0},
 ];
 const gap=6,bw=(W-24-gap*2)/3;
 boxes.forEach((b,n)=>{
  const x=12+n*(bw+gap),y=29;
  pdf.setDrawColor(220,220,228);pdf.setLineWidth(0.3);pdf.rect(x,y,bw,20);
  pdf.setFillColor(...(b.alert?RED:BLUE));pdf.rect(x,y,bw,1.6,'F');
  pdf.setFont('helvetica','normal');pdf.setFontSize(8);pdf.setTextColor(100,100,110);pdf.text(text(b.label),x+4,y+7);
  pdf.setFont('helvetica','bold');pdf.setFontSize(13);pdf.setTextColor(...(b.alert?RED:CHARCOAL));pdf.text(text(b.value),x+4,y+13.5);
  pdf.setFont('helvetica','normal');pdf.setFontSize(7.5);pdf.setTextColor(100,100,110);pdf.text(text(b.note),x+4,y+18);
 });
 const table=(title:string,head:string[],body:string[][],right:number[],y:number,alert:(row:number)=>boolean=()=>false,empty='None this week.')=>{
  pdf.setFont('helvetica','bold');pdf.setFontSize(9.5);pdf.setTextColor(...BLUE);pdf.text(text(title),12,y);
  autoTable(pdf,{startY:y+2,margin:{top:30,bottom:14,left:12,right:12},theme:'grid',showHead:'everyPage',rowPageBreak:'avoid',
   head:[head],body:body.length?body.map(r=>r.map(text)):[[{content:empty,colSpan:head.length,styles:{halign:'left',textColor:[110,110,120]}}] as any],
   styles:{font:'helvetica',fontSize:7.5,cellPadding:{top:0.9,bottom:0.9,left:1.6,right:1.6},valign:'top',overflow:'linebreak',lineColor:[223,223,232],lineWidth:0.15,textColor:CHARCOAL},
   headStyles:{fillColor:BLUE,textColor:[255,255,255],fontStyle:'bold'},alternateRowStyles:{fillColor:[244,244,248]},
   columnStyles:Object.fromEntries([[0,{cellWidth:10,halign:'center'}],...right.map(i=>[i,{halign:'right'}])]),
   didParseCell:cell=>{if(cell.section==='body'&&body.length&&alert(cell.row.index)){cell.cell.styles.textColor=RED;cell.cell.styles.fontStyle='bold';}},
   didDrawPage:data=>{if(data.pageNumber>1)header();},
  });
  return (pdf as any).lastAutoTable.finalY as number;
 };
 let y=table('1. Submitted to MBL this week',['SR#','Invoice','PO / reference','Branch / site','Submitted on','Amount (PKR)'],
  s.submitted.rows.map((i,n)=>[String(n+1),i.invoice_number??'Invoice pending',i.po_reference||'Not entered',[i.branch,i.description].filter(Boolean).join(' - ')||'Not entered',displayDate(i.submitted_on),i.invoice_pending?'TBC':pkr(i.amount)]),[5],57);
 y=table('2. Payments received this week',['SR#','Invoice','Branch / site','Received on','Reference','Received (PKR)','Tax withheld (PKR)'],
  s.payments.rows.map((p,n)=>[String(n+1),p.invoice.invoice_number??'Invoice pending',p.invoice.branch||'Not entered',displayDate(p.payment.received_on),p.payment.reference||'Not entered',pkr(p.payment.amount),pkr(p.payment.tax_withheld??'0')]),[5,6],y+8);
 table('3. Total pending balance',['SR#','Invoice','Branch / site','Submitted on','Days with MBL','Status','Balance (PKR)'],
  s.pending.rows.map((r,n)=>[String(n+1),r.invoice.invoice_number??'Invoice pending',[r.invoice.branch,r.invoice.description].filter(Boolean).join(' - ')||'Not entered',displayDate(r.invoice.submitted_on),String(r.days),r.status,pkr(r.balance)]),[4,6],y+8,row=>s.pending.rows[row].days>mblHighlightDays,'No items with MBL.');
 const pages=pdf.getNumberOfPages();
 for(let p=1;p<=pages;p++){pdf.setPage(p);pdf.setFont('helvetica','normal');pdf.setFontSize(7);pdf.setTextColor(110,110,120);pdf.text('Power Zone Engineering & Services  |  MBL invoice tracking  |  We light up your life',12,H-7);pdf.text(`Page ${p} of ${pages}`,W-12,H-7,{align:'right'});}
 return Buffer.from(pdf.output('arraybuffer'));
}
