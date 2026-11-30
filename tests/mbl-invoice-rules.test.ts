import {test} from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {balance,daysWithMbl,followUpDecision,inFollowUpWindow,latestWeeklySlot,mblContactsReady,mblRecipients,mblStatus,mblSubject,pkr,weeklySummary,weeklySummaryDue} from '../shared/mbl-invoices.js';
import {planImport,importDate} from '../server/mbl-invoices/import.js';
import {buildMime,smtpSend} from '../server/mbl-invoices/smtp.js';
import {followUpEmail,renderMblEmail,submissionEmail,weeklyEmail} from '../server/mbl-invoices/email.js';
import {weeklySummaryPdf} from '../server/mbl-invoices/summary-pdf.js';

// PKT is UTC+5: 2026-12-01 is a Tuesday.
const pkt=(date:string,time:string)=>new Date(Date.parse(`${date}T${time}:00+05:00`));
const invoice={invoice_pending:false,amount:'660000.00',submitted_on:'2026-10-15',paused:false};
const none={sentCount:0,lastSentOn:null,waiting:false};
const settings={firstAfterDays:15,everyDays:7};

test('status follows the brief priority: Invoice pending > Paid > Part paid > With MBL > Draft',()=>{
 assert.equal(mblStatus({...invoice,invoice_pending:true,amount:null},[]),'Invoice pending');
 assert.equal(mblStatus({...invoice,invoice_pending:true},[{amount:'660000'}]),'Invoice pending');
 assert.equal(mblStatus(invoice,[{amount:'600000',tax_withheld:'60000'}]),'Paid');
 assert.equal(mblStatus(invoice,[{amount:'100'}]),'Part paid');
 assert.equal(mblStatus({...invoice,submitted_on:null},[{amount:'100'}]),'Part paid');
 assert.equal(mblStatus(invoice,[]),'With MBL');
 assert.equal(mblStatus({...invoice,submitted_on:null},[]),'Draft');
 assert.equal(mblStatus(invoice,[{amount:'660000',removed:true}]),'With MBL','a removed payment does not count');
});
test('balance and days with MBL: missing amounts are TBC (null), never zero',()=>{
 assert.equal(balance(invoice,[{amount:'100000.50',tax_withheld:'10000'}]),'549999.50');
 assert.equal(balance({...invoice,invoice_pending:true,amount:null},[]),null);
 assert.equal(balance(invoice,[{amount:'700000'}]),'0.00');
 assert.equal(daysWithMbl(invoice,[],'2026-11-30'),46);
 assert.equal(daysWithMbl(invoice,[{amount:'660000'}],'2026-11-30'),null);
 assert.equal(daysWithMbl({...invoice,submitted_on:null},[],'2026-11-30'),null);
 assert.equal(pkr('660000'),'660,000.00');assert.equal(pkr(null),'TBC');assert.equal(pkr('1234567.5'),'1,234,567.50');
 assert.equal(mblSubject({invoice_number:'27-20145',branch:'CHP-338-11/60',amount:'660000.00'}),'Invoice 27-20145 | MBL CHP-338-11/60 | PKR 660,000.00');
});
test('first follow-up 15 days after submission, then every 7 days after the last one sent',()=>{
 const inv={...invoice,submitted_on:'2026-11-16'};// due 2026-12-01 (Tuesday)
 assert.deepEqual(followUpDecision(inv,[],none,settings,pkt('2026-11-30','10:00')),{due:false,reason:'Not due yet',dueOn:'2026-12-01'});
 assert.deepEqual(followUpDecision(inv,[],none,settings,pkt('2026-12-01','10:00')),{due:true,stage:1,dueOn:'2026-12-01'});
 const sent={sentCount:1,lastSentOn:'2026-12-01',waiting:false};
 assert.equal(followUpDecision(inv,[],sent,settings,pkt('2026-12-07','10:00')).due,false);
 assert.deepEqual(followUpDecision(inv,[],sent,settings,pkt('2026-12-08','10:00')),{due:true,stage:2,dueOn:'2026-12-08'});
 // A late first send moves the next one: 7 days after it was actually sent, so two never go back to back.
 assert.equal(followUpDecision(inv,[],{sentCount:1,lastSentOn:'2026-12-04',waiting:false},settings,pkt('2026-12-08','10:00')).due,false);
 // Custom settings are honoured.
 assert.equal(followUpDecision(inv,[],none,{firstAfterDays:20,everyDays:7},pkt('2026-12-01','10:00')).due,false);
});
test('follow-ups only Monday to Friday, 09:00 to 18:00 PKT',()=>{
 const inv={...invoice,submitted_on:'2026-11-01'};
 assert.equal(inFollowUpWindow(pkt('2026-12-01','09:00')),true);
 assert.equal(inFollowUpWindow(pkt('2026-12-01','08:59')),false);
 assert.equal(inFollowUpWindow(pkt('2026-12-01','17:59')),true);
 assert.equal(inFollowUpWindow(pkt('2026-12-01','18:00')),false);
 assert.equal(inFollowUpWindow(pkt('2026-12-05','11:00')),false,'Saturday');
 assert.equal(inFollowUpWindow(pkt('2026-12-06','11:00')),false,'Sunday');
 assert.equal(inFollowUpWindow(pkt('2026-12-04','17:30')),true,'Friday');
 // 03:30 UTC on Monday is 08:30 PKT: still outside the window although UTC says otherwise for 09:00 UTC.
 assert.equal(followUpDecision(inv,[],none,settings,new Date('2026-12-07T03:30:00Z')).due,false);
 assert.equal(followUpDecision(inv,[],none,settings,new Date('2026-12-07T04:00:00Z')).due,true);
 assert.equal(followUpDecision(inv,[],none,settings,pkt('2026-12-05','11:00')).due,false);
 assert.equal(followUpDecision(inv,[],none,settings,pkt('2026-12-05','11:00'),true).due,true,'the warning count ignores the window');
});
test('follow-ups skip invoice pending, paused, paid, unsubmitted and items already waiting in the Outbox',()=>{
 const now=pkt('2026-12-01','10:00'),inv={...invoice,submitted_on:'2026-11-01'};
 assert.equal(followUpDecision({...inv,invoice_pending:true,amount:null},[],none,settings,now).due,false);
 assert.equal(followUpDecision({...inv,paused:true},[],none,settings,now).due,false);
 assert.equal(followUpDecision(inv,[{amount:'660000'}],none,settings,now).due,false);
 assert.equal(followUpDecision({...inv,submitted_on:null},[],none,settings,now).due,false);
 assert.equal(followUpDecision(inv,[],{...none,waiting:true},settings,now).due,false);
 assert.equal(followUpDecision(inv,[{amount:'1000'}],none,settings,now).due,true,'part paid items are still followed up');
});
test('weekly summary: Friday 16:00 PKT, with catch-up of up to 6 days',()=>{
 const slot=latestWeeklySlot(pkt('2026-12-04','16:00'),5,'16:00');
 assert.deepEqual([slot.weekStart,slot.weekEnd],['2026-11-28','2026-12-04']);
 assert.equal(latestWeeklySlot(pkt('2026-12-04','15:59'),5,'16:00').weekEnd,'2026-11-27','before 16:00 Friday the latest slot is last week');
 const none=new Set<string>();
 assert.equal(weeklySummaryDue(pkt('2026-12-04','16:01'),5,'16:00',none)?.weekEnd,'2026-12-04');
 assert.equal(weeklySummaryDue(pkt('2026-12-04','16:01'),5,'16:00',new Set(['2026-12-04'])),null,'never made twice');
 assert.equal(weeklySummaryDue(pkt('2026-12-10','15:59'),5,'16:00',none)?.weekEnd,'2026-12-04','server off until Thursday: made 6 days late');
 // Seven days late is never reached: the next Friday's slot takes over.
 assert.equal(weeklySummaryDue(pkt('2026-12-11','16:00'),5,'16:00',none)?.weekEnd,'2026-12-11');
 // Weekly slot on another day: a missed Monday 09:00 summary seen 6 days 1 minute later is skipped.
 assert.equal(weeklySummaryDue(pkt('2026-12-13','09:01'),1,'09:00',none),null);
});
test('Test mode sends only to the internal CC list; Live sends To MBL with CC',()=>{
 const s={mbl_to:['ap@mbl.example'],mbl_cc:['admin@mbl.example'],internal_cc:['accounts@pz.example','AP@mbl.example'],delivery_mode:'test' as const};
 assert.deepEqual(mblRecipients(s),{to:['accounts@pz.example'],cc:[]},'an MBL address on the internal list is still left out');
 assert.deepEqual(mblRecipients({...s,delivery_mode:'live'}),{to:['ap@mbl.example'],cc:['admin@mbl.example','accounts@pz.example']});
 assert.equal(mblContactsReady({...s,delivery_mode:'live',mbl_to:[]}),false,'Live needs MBL contacts');
 assert.equal(mblContactsReady({...s,internal_cc:[]}),false,'Test needs internal addresses');
});
test('weekly summary data: submitted, payments received and pending balance with TBC and over-30 counts',()=>{
 const rows=[
  {id:'a',invoice_number:'27-1',po_reference:'PO',branch:'B1',description:'',invoice_pending:false,amount:'660000.00',submitted_on:'2026-11-30',payments:[]},
  {id:'b',invoice_number:null,po_reference:'DC-1',branch:'B2',description:'Genset',invoice_pending:true,amount:null,submitted_on:'2026-12-01',payments:[]},
  {id:'c',invoice_number:'27-2',po_reference:'PO',branch:'B3',description:'',invoice_pending:false,amount:'100.00',submitted_on:'2026-10-01',payments:[{amount:'40',tax_withheld:'0',received_on:'2026-12-02'},{amount:'10',received_on:'2026-11-01'}]},
  {id:'d',invoice_number:'27-3',po_reference:'PO',branch:'B4',description:'',invoice_pending:false,amount:'50.00',submitted_on:'2026-10-01',payments:[{amount:'50',received_on:'2026-12-03'}]},
 ];
 const s=weeklySummary(rows,'2026-11-28','2026-12-04');
 assert.deepEqual([s.submitted.count,s.submitted.total,s.submitted.tbc],[2,'660000.00',1]);
 assert.deepEqual([s.payments.count,s.payments.total],[2,'90.00']);
 assert.deepEqual([s.pending.count,s.pending.total,s.pending.tbc,s.pending.over30],[3,'660050.00',1,1]);
 assert.equal(s.pending.rows[0].invoice.id,'c','oldest first');
 const pdf=weeklySummaryPdf(s,new Date('2026-12-04T11:00:00Z'));
 assert.equal(pdf.subarray(0,5).toString(),'%PDF-');
 assert.ok(pdf.length<200_000,`weekly PDF stays small (${pdf.length} bytes)`);
 assert.match(pdf.toString('latin1'),/\/FlateDecode/,'compressed');
});
test('emails are notify-only: no links, buttons or bank details, and the brand layout is present',()=>{
 const inv={id:'x',invoice_number:'27-20145',po_reference:'1210037986',branch:'CHP-338-11/60',description:'6 kW lithium battery',amount:'660000.00',issue_date:'2026-10-10',invoice_pending:false,submitted_on:'2026-10-15',submission_method:'By hand',paused:false};
 const brand={signature:'Accounts',footerAddress:'Lahore',footerUan:'042-111'};
 for(const content of [submissionEmail(inv,'stamp.pdf'),followUpEmail(inv,[{amount:'100000'}],2,'2026-11-30','stamp.pdf'),weeklyEmail(weeklySummary([{...inv,payments:[]}],'2026-11-28','2026-12-04'),'s.pdf')]){
  const {html,text}=renderMblEmail(content,brand);
  assert.doesNotMatch(html,/<a\s|href=|<button|<form/i);
  assert.doesNotMatch(html+text,/IBAN|account number|NTN|bank account|please confirm|received (the|your|our) invoice/i);
  assert.match(html,/#EA353C/);assert.match(html,/#3F4496/);assert.match(html,/cid:pz-logo@powerzone/);assert.match(html,/We light up your life/);assert.match(html,/UAN 042-111/);
 }
 assert.match(renderMblEmail(followUpEmail(inv,[{amount:'100000'}],2,'2026-11-30',null),brand).text,/46 days/);
});
test('MIME keeps the thread and attachments, and the SMTP client talks to a mail server correctly',async()=>{
 const mime=buildMime({fromName:'Power Zone Accounts',fromAddress:'sender@pz.example',to:['a@pz.example'],cc:['b@pz.example'],subject:'Re: Invoice 27-1 | MBL B | PKR 1.00',messageId:'<m2@pz.example>',inReplyTo:'<m1@pz.example>',references:['<m1@pz.example>'],text:'.leading dot\nline',html:'<p>x</p>',attachments:[{filename:'logo.png',contentType:'image/png',content:Buffer.from('png'),inlineId:'pz-logo@powerzone'},{filename:'stamp.pdf',contentType:'application/pdf',content:Buffer.from('%PDF-1')}]});
 assert.match(mime,/^From: "Power Zone Accounts" <sender@pz\.example>/);
 assert.match(mime,/\r\nIn-Reply-To: <m1@pz\.example>\r\nReferences: <m1@pz\.example>\r\n/);
 assert.match(mime,/Content-ID: <pz-logo@powerzone>/);assert.match(mime,/Content-Disposition: attachment; filename="stamp\.pdf"/);
 assert.doesNotMatch(mime,/sender@pz\.example\r\n\r\nbcc/i);
 const seen:string[]=[];let data='';
 const server=net.createServer(socket=>{
  let inData=false,buffer='';
  socket.write('220 fake ready\r\n');
  socket.on('data',chunk=>{buffer+=chunk.toString();let i;while((i=buffer.indexOf('\r\n'))>=0){const line=buffer.slice(0,i);buffer=buffer.slice(i+2);
   if(inData){if(line==='.'){inData=false;socket.write('250 2.0.0 queued as 1\r\n');}else data+=line+'\n';continue;}
   seen.push(line.replace(/^AUTH PLAIN .*/,'AUTH PLAIN ***'));
   if(line.startsWith('EHLO'))socket.write('250-fake\r\n250 AUTH PLAIN\r\n');
   else if(line.startsWith('AUTH PLAIN ')){socket.write(Buffer.from(line.slice(11),'base64').toString()==='\0sender@pz.example\0app-pass'?'235 ok\r\n':'535 bad\r\n');}
   else if(line==='DATA'){inData=true;socket.write('354 go\r\n');}
   else if(line==='QUIT'){socket.end('221 bye\r\n');}
   else socket.write('250 ok\r\n');
  }});
 });
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 try{
  const port=(server.address() as net.AddressInfo).port;
  await smtpSend({host:'127.0.0.1',port,username:'sender@pz.example',password:'app-pass',insecureForTests:true},'sender@pz.example',['a@pz.example','b@pz.example'],mime);
  assert.deepEqual(seen.slice(0,6),['EHLO powerzone-portal','AUTH PLAIN ***','MAIL FROM:<sender@pz.example>','RCPT TO:<a@pz.example>','RCPT TO:<b@pz.example>','DATA']);
  assert.match(data,/Message-ID: <m2@pz\.example>/);
  await assert.rejects(smtpSend({host:'127.0.0.1',port,username:'sender@pz.example',password:'wrong',insecureForTests:true},'sender@pz.example',['a@pz.example'],mime),/Sign-in refused by the mail server \(535/);
 }finally{server.close();}
});
test('CSV import plan: dates, duplicates, invoice pending items and Accounts → Billing links',()=>{
 assert.equal(importDate('15-Oct-2026'),'2026-10-15');assert.equal(importDate('15/10/2026'),'2026-10-15');assert.equal(importDate('2026-10-15'),'2026-10-15');assert.equal(importDate('31/02/2026'),undefined);assert.equal(importDate(''),null);
 const csv=['Invoice number,PO,Branch,Description,Amount,Invoice pending,Submitted on,Stamped file',
  '27-20145,1210037986,CHP-338-11/60,6 kW lithium battery,"660,000",no,15-Oct-2026,27-20145.pdf',
  '27-20149,1210037986,CHP-338-12/60,6 kW lithium battery,660000,,2026-10-20,',
  '27-20145,1210037986,CHP-338-11/60,repeat,660000,,2026-10-15,',
  ',DC-9136,Genset site,Meezan 30 kVA genset,,yes,25-Nov-2026,',
  '27-20160,,X,,abc,,2026-10-20,',
  '27-20161,,X,,100,,2099-01-01,'].join('\n');
 const plan=planImport(csv,[{invoice_number:'27-20149',po_reference:'',branch:'',description:'',invoice_pending:false}],[{id:'billing-1',invoice:'27-20145',site:'MZN Bhakkar'},{id:'billing-2',invoice:'27-20150 / 27-20151'}],'2026-11-30');
 assert.deepEqual(plan.errors,[]);
 assert.deepEqual(plan.rows.map(r=>r.action),['create','skip','skip','create','skip','skip']);
 assert.equal(plan.rows[0].values.amount,'660000.00');assert.equal(plan.rows[0].billingRowId,'billing-1');assert.equal(plan.rows[0].values.stampedFile,'27-20145.pdf');
 assert.match(plan.rows[1].reason!,/Already tracked/);assert.match(plan.rows[2].reason!,/Repeated/);
 assert.equal(plan.rows[3].values.invoicePending,true);assert.equal(plan.rows[3].values.amount,null);assert.equal(plan.rows[3].billingRowId,null);
 assert.match(plan.rows[4].reason!,/amount/);assert.match(plan.rows[5].reason!,/future/);
 assert.match(planImport('Branch\nX',[],[],'2026-11-30').errors.join(),/Invoice number/);
});
