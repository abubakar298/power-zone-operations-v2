import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import request from 'supertest';
import {testDatabase} from './database.js';
import {MblInvoicesRepository,type MailTransport} from '../server/mbl-invoices/repository.js';
import {createApp} from '../server/app.js';
import {readConfig} from '../server/config.js';
import {digest} from '../server/auth/crypto.js';

const pkt=(date:string,time:string)=>new Date(Date.parse(`${date}T${time}:00+05:00`));
const pdf={filename:'27-20145 stamped.pdf',mediaType:'application/pdf' as const,base64:Buffer.from('%PDF-1.4 isolated test scan').toString('base64')};
const secretKey='isolated-mbl-test-secret-'+'x'.repeat(20);
async function users(pool:any){
 const ids:Record<string,string>={};
 for(const role of ['Admin','Management','Accounts','Design']){ids[role]=randomUUID();await pool.query('INSERT INTO users(id,email,display_name,role,password_hash) VALUES($1,$2,$3,$3,$4)',[ids[role],ids[role]+'@example.test',role,'isolated']);}
 return ids;
}
function harness(pool:any,start:Date){
 let clock=start;const sent:{recipients:string[];mime:string;password:string}[]=[];
 const transport:MailTransport=async(server,_from,recipients,mime)=>{sent.push({recipients,mime,password:server.password});return '250 ok';};
 const repo=new MblInvoicesRepository(pool,{secretKey,transport,now:()=>clock,billing:async()=>({rows:[{id:'billing:27-20145',customer:'Meezan Bank Limited',invoice:'27-20145',site:'MZN branch',amount:'660000.00'},{id:'billing:ubl',customer:'United Bank Limited',invoice:'27-1'}]})});
 return {repo,sent,at:(d:Date)=>{clock=d;}};
}
const settingsInput=(s:any,patch:Record<string,unknown>)=>({version:s.version,mblTo:s.mbl_to,mblCc:s.mbl_cc,internalCc:s.internal_cc,signature:s.signature,firstFollowUpDays:s.first_follow_up_days,followUpEveryDays:s.follow_up_every_days,followUpsEnabled:s.follow_ups_enabled,weeklyEnabled:s.weekly_enabled,summaryWeekday:s.summary_weekday,summaryTime:s.summary_time,sendMode:s.send_mode,deliveryMode:s.delivery_mode,senderName:s.sender_name,senderAddress:s.sender_address,smtpHost:s.smtp_host,smtpPort:s.smtp_port,footerAddress:s.footer_address,footerUan:s.footer_uan,digestEnabled:s.digest_enabled,digestTime:s.digest_time,holidays:s.holidays,replyTo:s.reply_to,...patch});
const emails=async(pool:any,where=''):Promise<any[]>=>(await pool.query(`SELECT kind,stage,mode,status,to_addresses,cc_addresses,dedupe_key FROM mbl_email_log ${where} ORDER BY created_at,dedupe_key`)).rows;

test('ships safe: Review mode, Test delivery, no MBL contacts, daily and weekly emails off, Ai.Coordinator sender',async()=>{
 const db=await testDatabase();try{
  const s=(await db.pool.query('SELECT * FROM mbl_settings')).rows[0];
  assert.deepEqual([s.send_mode,s.delivery_mode,s.mbl_to,s.mbl_cc,s.follow_ups_enabled,s.weekly_enabled,s.sender_address,s.smtp_host,s.smtp_port,s.first_follow_up_days,s.follow_up_every_days,s.summary_weekday,s.summary_time,s.digest_enabled,s.digest_time,s.reply_to],['review','test',[],[],false,false,'Ai.Coordinator@powerzone.pk','smtp.gmail.com',465,15,7,5,'16:00',false,'10:00','']);
  assert.equal((await db.pool.query('SELECT count(*)::int n FROM mbl_invoices')).rows[0].n,0,'no business records are inserted');
 }finally{await db.close();}
});

async function submitted(h:ReturnType<typeof harness>,actor:string,number:string,stampDate:string,extra:Record<string,unknown>={}){
 const {id}=await h.repo.create(actor,{invoiceNumber:number,poReference:'1219999001',branch:'Branch '+number,description:'',amount:'660000',issueDate:null,invoicePending:false,...extra} as any);
 const d=await h.repo.detail(actor,id);
 await h.repo.recordSubmission(actor,id,{version:d.item.version,submittedOn:stampDate,submittedBy:'',method:'By hand',stamped:{...pdf,filename:number+' stamped.pdf'}});
 return id;
}

test('daily submission email: one batched email a working day, never one per invoice, never twice, internal only in Test mode',async()=>{
 const db=await testDatabase();try{
  const u=await users(db.pool),h=harness(db.pool,pkt('2026-12-01','09:00'));
  await assert.rejects(h.repo.create(u.Accounts,{invoiceNumber:null,poReference:'',branch:'',description:'',amount:null,issueDate:null,invoicePending:false}),/invoice number and amount/);
  await submitted(h,u.Accounts,'27-90001','2026-11-30');
  await submitted(h,u.Accounts,'27-90002','2026-12-01');
  assert.equal((await emails(db.pool)).length,0,'recording a submission makes no email by itself');
  let s=await h.repo.settings(u.Accounts);
  await h.repo.saveSettings(u.Accounts,settingsInput(s,{internalCc:['accounts@pz.example'],mblTo:['ap@mbl.example'],digestEnabled:true,replyTo:'muaz@pz.example'}));
  await h.repo.setPassword(u.Accounts,{password:'abcd efgh ijkl mnop'});
  const sealed=(await db.pool.query('SELECT smtp_password_sealed FROM mbl_settings')).rows[0].smtp_password_sealed;
  assert.ok(sealed&&!sealed.includes('abcd'),'stored sealed, never in plain text');
  h.at(pkt('2026-12-01','09:59'));await h.repo.sweep();
  assert.equal((await emails(db.pool)).length,0,'not before 10:00 PKT');
  h.at(pkt('2026-12-01','10:00'));await h.repo.sweep();await h.repo.sweep();
  assert.deepEqual((await emails(db.pool)).map(e=>[e.kind,e.mode,e.status,e.to_addresses,e.cc_addresses]),[['digest','test','queued',['accounts@pz.example'],[]]],'one email, internal only (the MBL address is never used in Test mode)');
  assert.equal((await db.pool.query('SELECT count(*)::int n FROM mbl_email_items')).rows[0].n,2);
  assert.equal(h.sent.length,0,'Review mode: the sweep sends nothing');
  const [first]=(await db.pool.query(`SELECT id FROM mbl_email_log WHERE kind='digest'`)).rows;
  await h.repo.send(u.Accounts,first.id);
  assert.equal(h.sent.length,1);assert.deepEqual(h.sent[0].recipients,['accounts@pz.example']);assert.doesNotMatch(h.sent[0].mime,/mbl\.example/);
  assert.match(h.sent[0].mime,/\r\nReply-To: muaz@pz\.example\r\n/);assert.equal(h.sent[0].password,'abcdefghijklmnop');
  assert.equal((h.sent[0].mime.match(/Content-Disposition: attachment; filename="27-9000[12] stamped\.pdf"/g)??[]).length,2,'both stamped copies attached');
  await assert.rejects(h.repo.send(u.Accounts,first.id),/no longer waiting/,'never sent twice');
  // Recorded later the same day: waits for the next working day; the holiday on 2 December is skipped.
  h.at(pkt('2026-12-01','11:00'));await submitted(h,u.Accounts,'27-90003','2026-12-01');await h.repo.sweep();
  assert.equal((await emails(db.pool,`WHERE kind='digest'`)).length,1);
  s=await h.repo.settings(u.Accounts);await h.repo.saveSettings(u.Accounts,settingsInput(s,{holidays:['2026-12-02']}));
  h.at(pkt('2026-12-02','10:30'));await h.repo.sweep();
  assert.equal((await emails(db.pool,`WHERE kind='digest'`)).length,1,'no email on a holiday');
  h.at(pkt('2026-12-03','10:00'));await h.repo.sweep();
  const second=(await db.pool.query(`SELECT e.id,array_agg(i.invoice_number) AS numbers FROM mbl_email_log e JOIN mbl_email_items x ON x.email_id=e.id JOIN mbl_invoices i ON i.id=x.invoice_id WHERE e.dedupe_key='digest:2026-12-03:test' GROUP BY e.id`)).rows[0];
  assert.deepEqual(second.numbers,['27-90003'],'only the new one');
  await h.repo.send(u.Accounts,second.id);
  const rows=(await db.pool.query(`SELECT message_id,in_reply_to,subject FROM mbl_email_log WHERE kind='digest' ORDER BY sent_at`)).rows;
  assert.equal(rows[1].in_reply_to,rows[0].message_id,'one ongoing conversation');assert.equal(rows[1].subject,'Re: Power Zone invoices submitted to MBL');
  // A day with nothing new makes no email.
  h.at(pkt('2026-12-04','10:00'));await h.repo.sweep();
  assert.equal((await emails(db.pool,`WHERE kind='digest'`)).length,2);
  assert.equal((await emails(db.pool,`WHERE kind IN('submission','follow-up')`)).length,0,'no per-invoice emails at all');
 }finally{await db.close();}
});

test('daily submission email: the set time is a cut-off; a later submission waits for the next working day',async()=>{
 const db=await testDatabase();try{
  const u=await users(db.pool),h=harness(db.pool,pkt('2026-12-03','09:00'));
  await h.repo.setPassword(u.Accounts,{password:'abcdefghijklmnop'});
  let s=await h.repo.settings(u.Accounts);
  await h.repo.saveSettings(u.Accounts,settingsInput(s,{internalCc:['accounts@pz.example'],digestEnabled:true,sendMode:'auto'}));
  const made=async()=>(await db.pool.query(`SELECT e.dedupe_key,array_agg(i.invoice_number ORDER BY i.invoice_number) AS numbers FROM mbl_email_log e JOIN mbl_email_items x ON x.email_id=e.id JOIN mbl_invoices i ON i.id=x.invoice_id WHERE e.kind='digest' GROUP BY e.dedupe_key ORDER BY e.dedupe_key`)).rows.map(r=>[r.dedupe_key,r.numbers]);
  // Thursday: nothing waiting at 10:00, one recorded at 15:17. No email that afternoon.
  h.at(pkt('2026-12-03','10:00'));await h.repo.sweep();
  h.at(pkt('2026-12-03','15:17'));await submitted(h,u.Accounts,'27-90020','2026-12-03');
  h.at(pkt('2026-12-03','15:18'));await h.repo.sweep();
  assert.deepEqual(await made(),[],'recorded after 10:00: not sent the same day');
  // Friday 09:59 still counts; exactly 10:00 does not. The server was off at 10:00: caught up at 11:30, same cut-off.
  h.at(pkt('2026-12-04','09:59'));await submitted(h,u.Accounts,'27-90021','2026-12-04');
  h.at(pkt('2026-12-04','10:00'));await submitted(h,u.Accounts,'27-90022','2026-12-04');
  h.at(pkt('2026-12-04','11:30'));await h.repo.sweep();await h.repo.sweep();
  assert.deepEqual(await made(),[['digest:2026-12-04:test',['27-90020','27-90021']]]);
  assert.equal(h.sent.length,1,'Auto mode sends it once');
  // Friday's late one waits over a weekend and a holiday week (10 days): it is not forgotten.
  s=await h.repo.settings(u.Accounts);
  await h.repo.saveSettings(u.Accounts,settingsInput(s,{holidays:['2026-12-07','2026-12-08','2026-12-09','2026-12-10','2026-12-11']}));
  h.at(pkt('2026-12-05','10:00'));await h.repo.sweep();h.at(pkt('2026-12-11','10:00'));await h.repo.sweep();
  assert.equal((await made()).length,1);
  h.at(pkt('2026-12-14','10:00'));await h.repo.sweep();
  assert.deepEqual((await made())[1],['digest:2026-12-14:test',['27-90022']]);
 }finally{await db.close();}
});

test('weekly status email: one email for everything with MBL; stamped copies for old, unpaused, unpaid invoices; Live asks first',async()=>{
 const db=await testDatabase();try{
  const u=await users(db.pool),h=harness(db.pool,pkt('2026-11-30','12:00'));
  const old=await submitted(h,u.Accounts,'27-90010','2026-10-15');
  await submitted(h,u.Accounts,'27-90011','2026-11-25');
  const paused=await submitted(h,u.Accounts,'27-90012','2026-10-20');
  const pd=await h.repo.detail(u.Accounts,paused);await h.repo.setPaused(u.Accounts,paused,{version:pd.item.version,paused:true});
  await h.repo.create(u.Accounts,{invoiceNumber:null,poReference:'DC-1',branch:'Genset site',description:'genset',amount:null,issueDate:null,invoicePending:true});
  await h.repo.setPassword(u.Accounts,{password:'abcdefghijklmnop'});
  let s=await h.repo.settings(u.Accounts);
  await h.repo.saveSettings(u.Accounts,settingsInput(s,{internalCc:['accounts@pz.example'],weeklyEnabled:true,summaryWeekday:2,summaryTime:'10:00'}));
  h.at(pkt('2026-12-01','10:00'));await h.repo.sweep();await h.repo.sweep();
  const weekly=(await db.pool.query(`SELECT id,subject,attachments,dedupe_key,to_addresses FROM mbl_email_log WHERE kind='weekly'`)).rows;
  assert.equal(weekly.length,1);assert.equal(weekly[0].dedupe_key,'weekly:2026-12-01:test');assert.equal(weekly[0].subject,'Power Zone invoices with MBL | Weekly status');
  assert.deepEqual(weekly[0].attachments.map((a:any)=>a.type),['summary','file'],'summary PDF + only the old, unpaused, raised invoice');
  assert.deepEqual((await db.pool.query(`SELECT i.invoice_number FROM mbl_email_items x JOIN mbl_invoices i ON i.id=x.invoice_id`)).rows.map(r=>r.invoice_number),['27-90010']);
  assert.match(String((await db.pool.query(`SELECT text_body FROM mbl_email_log WHERE kind='weekly'`)).rows[0].text_body),/27-90011/,'newer invoices are still listed');
  assert.equal(h.sent.length,0);
  // Going Live with MBL contacts asks first and lists what the first weekly email covers.
  s=await h.repo.settings(u.Accounts);
  const warn=await h.repo.saveSettings(u.Accounts,settingsInput(s,{deliveryMode:'live',mblTo:['ap@mbl.example']})) as any;
  assert.equal(warn.saved,false);
  assert.deepEqual(warn.overdue.map((o:any)=>[o.invoiceNumber,o.attached]).sort(),[['27-90010',true],['27-90011',false],['27-90012',false]]);
  assert.deepEqual((await h.repo.settings(u.Accounts)).mbl_to,[],'nothing saved before the warning is accepted');
  await h.repo.saveSettings(u.Accounts,{...settingsInput(s,{deliveryMode:'live',mblTo:['ap@mbl.example'],sendMode:'auto'}),acknowledgeQueue:true});
  assert.deepEqual((await emails(db.pool,`WHERE kind='weekly'`)).map(e=>[e.mode,e.status]),[['test','discarded']],'the Test email is not re-addressed to MBL');
  h.at(pkt('2026-12-01','10:05'));await h.repo.sweep();
  assert.deepEqual((await emails(db.pool,`WHERE kind='weekly' AND mode='live'`)).map(e=>[e.status,e.to_addresses,e.cc_addresses]),[['sent',['ap@mbl.example'],['accounts@pz.example']]],'Auto mode sends it once');
  assert.equal(h.sent.length,1);assert.deepEqual(h.sent[0].recipients,['ap@mbl.example','accounts@pz.example']);
  // Next Tuesday is a holiday: Wednesday instead. The paid invoice drops out of the attachments.
  h.at(pkt('2026-12-04','12:00'));
  await h.repo.addPayment(u.Accounts,old,{receivedOn:'2026-12-04',amount:'660000',taxWithheld:'0',reference:'Fictional',note:'',requestKey:randomUUID()});
  s=await h.repo.settings(u.Accounts);await h.repo.saveSettings(u.Accounts,settingsInput(s,{holidays:['2026-12-08']}));
  h.at(pkt('2026-12-08','10:30'));await h.repo.sweep();
  assert.equal((await emails(db.pool,`WHERE kind='weekly' AND mode='live'`)).length,1);
  h.at(pkt('2026-12-09','10:00'));await h.repo.sweep();
  const next=(await db.pool.query(`SELECT attachments,in_reply_to,status FROM mbl_email_log WHERE dedupe_key='weekly:2026-12-08:live'`)).rows[0];
  assert.equal(next.status,'sent');assert.ok(next.in_reply_to,'replies in the weekly conversation');
  assert.deepEqual(next.attachments.map((a:any)=>a.type),['summary'],'the paid one is gone; 27-90011 is 14 days old, so not yet attached');
  assert.equal((await emails(db.pool,`WHERE kind IN('submission','follow-up')`)).length,0);
 }finally{await db.close();}
});

test('weekly summary is made every Friday 16:00 PKT, caught up within 6 days, kept, and emailed only when switched on',async()=>{
 const db=await testDatabase();try{
  const u=await users(db.pool),h=harness(db.pool,pkt('2026-12-04','15:00'));
  await h.repo.sweep();
  assert.equal((await db.pool.query('SELECT count(*)::int n FROM mbl_weekly_summaries')).rows[0].n,0,'not before Friday 16:00');
  // Server off from Friday 15:00 until Thursday 15:59: caught up.
  h.at(pkt('2026-12-10','15:59'));await h.repo.sweep();await h.repo.sweep();
  let rows=(await db.pool.query(`SELECT week_start::text,week_end::text,automatic,octet_length(pdf) AS size FROM mbl_weekly_summaries`)).rows;
  assert.deepEqual(rows.map(r=>[r.week_start,r.week_end,r.automatic]),[['2026-11-28','2026-12-04',true]]);
  assert.ok(rows[0].size<200_000);
  assert.equal((await emails(db.pool,`WHERE kind='weekly'`)).length,0,'weekly email is off by default');
  // Off for a whole week: the missed one is skipped, the current one is made.
  h.at(pkt('2026-12-18','16:00'));await h.repo.sweep();
  rows=(await db.pool.query(`SELECT week_end::text FROM mbl_weekly_summaries ORDER BY week_end`)).rows;
  assert.deepEqual(rows.map(r=>r.week_end),['2026-12-04','2026-12-18']);
  // Switched on, with internal addresses in Test mode: the current week's email is queued once.
  const s=await h.repo.settings(u.Accounts);
  await h.repo.saveSettings(u.Accounts,settingsInput(s,{weeklyEnabled:true,internalCc:['accounts@pz.example']}));
  await h.repo.sweep();await h.repo.sweep();
  assert.deepEqual((await emails(db.pool,`WHERE kind='weekly'`)).map(e=>[e.dedupe_key,e.status]),[['weekly:2026-12-18:test','queued']]);
  const list=await h.repo.summaries(u.Accounts);
  await assert.rejects(h.repo.queueSummaryEmail(u.Accounts,list.rows.find((r:any)=>r.week_end==='2026-12-18').id),/already in the Outbox/);
  const made=await h.repo.makeNow(u.Management);
  assert.ok((await h.repo.summaryPdf(u.Accounts,made.id)).pdf.subarray(0,5).equals(Buffer.from('%PDF-')));
  assert.equal((await db.pool.query('SELECT count(*)::int n FROM mbl_weekly_summaries')).rows[0].n,3,'every summary is kept');
 }finally{await db.close();}
});

test('only Accounts, Admin and Management reach the module, with CSRF on changes',async()=>{
 const db=await testDatabase();try{
  const u=await users(db.pool);
  const app=createApp(db.pool,readConfig({NODE_ENV:'test',APP_ORIGIN:'http://localhost:3000',DATABASE_URL:db.url,ADMIN_SETUP_TOKEN:'isolated-mbl-invoice-test-setup-token-123',MBL_EMAIL_SECRET_KEY:secretKey}));
  const sessions:Record<string,{token:string;csrf:string}>={};
  for(const [role,id] of Object.entries(u)){const token=randomBytes(32).toString('base64url'),csrf=randomUUID();await db.pool.query("INSERT INTO auth_sessions(token_hash,user_id,csrf_token,expires_at) VALUES($1,$2,$3,now()+interval '1 hour')",[digest(token),id,csrf]);sessions[role]={token,csrf};}
  const get=(role:string,path:string)=>request(app).get('/api/mbl-invoices'+path).set('Cookie','pz_session='+sessions[role].token);
  const post=(role:string,path:string,body:unknown,csrf=true)=>{const r=request(app).post('/api/mbl-invoices'+path).set('Origin','http://localhost:3000').set('Cookie','pz_session='+sessions[role].token);return (csrf?r.set('X-CSRF-Token',sessions[role].csrf):r).send(body as object);};
  for(const role of ['Accounts','Admin','Management'])await get(role,'/').expect(200);
  await get('Design','/').expect(403);await get('Design','/settings').expect(403);
  await request(app).get('/api/mbl-invoices/').expect(401);
  const body={invoiceNumber:'27-1',poReference:'',branch:'',description:'',amount:'100',issueDate:null,invoicePending:false};
  await post('Design','/invoices',body).expect(403);
  await post('Accounts','/invoices',body,false).expect(403);
  const created=await post('Accounts','/invoices',body).expect(201);
  await post('Management','/invoices/'+created.body.id+'/pause',{version:1,paused:true}).expect(200);
  const settings=await get('Admin','/settings').expect(200);
  assert.equal(settings.body.secretKeyReady,true);assert.equal('smtp_password_sealed' in settings.body,false);
  await post('Accounts','/settings/password',{password:'abcdefghijklmnop'}).expect(200);
  assert.equal(JSON.stringify((await get('Accounts','/settings')).body).includes('abcdefghijklmnop'),false,'the password is never shown again');
 }finally{await db.close();}
});
