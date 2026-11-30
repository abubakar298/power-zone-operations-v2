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
const settingsInput=(s:any,patch:Record<string,unknown>)=>({version:s.version,mblTo:s.mbl_to,mblCc:s.mbl_cc,internalCc:s.internal_cc,signature:s.signature,firstFollowUpDays:s.first_follow_up_days,followUpEveryDays:s.follow_up_every_days,followUpsEnabled:s.follow_ups_enabled,weeklyEnabled:s.weekly_enabled,summaryWeekday:s.summary_weekday,summaryTime:s.summary_time,sendMode:s.send_mode,deliveryMode:s.delivery_mode,senderName:s.sender_name,senderAddress:s.sender_address,smtpHost:s.smtp_host,smtpPort:s.smtp_port,footerAddress:s.footer_address,footerUan:s.footer_uan,...patch});
const emails=async(pool:any,where=''):Promise<any[]>=>(await pool.query(`SELECT kind,stage,mode,status,to_addresses,cc_addresses,dedupe_key FROM mbl_email_log ${where} ORDER BY created_at,dedupe_key`)).rows;

test('ships safe: Review mode, Test delivery, no MBL contacts, follow-ups and weekly email off, Ai.Coordinator sender',async()=>{
 const db=await testDatabase();try{
  const s=(await db.pool.query('SELECT * FROM mbl_settings')).rows[0];
  assert.deepEqual([s.send_mode,s.delivery_mode,s.mbl_to,s.mbl_cc,s.follow_ups_enabled,s.weekly_enabled,s.sender_address,s.smtp_host,s.smtp_port,s.first_follow_up_days,s.follow_up_every_days,s.summary_weekday,s.summary_time],['review','test',[],[],false,false,'Ai.Coordinator@powerzone.pk','smtp.gmail.com',465,15,7,5,'16:00']);
  assert.equal((await db.pool.query('SELECT count(*)::int n FROM mbl_invoices')).rows[0].n,0,'no business records are inserted');
 }finally{await db.close();}
});

test('Review mode gates every email; Test mode reaches only internal addresses; follow-ups are never made twice',async()=>{
 const db=await testDatabase();try{
  const u=await users(db.pool),h=harness(db.pool,pkt('2026-11-03','10:00'));
  const {id}=await h.repo.create(u.Accounts,{invoiceNumber:'27-20145',poReference:'1210037986',branch:'CHP-338-11/60',description:'6 kW lithium battery',amount:'660000',issueDate:'2026-10-30',invoicePending:false,billingRowId:'billing:27-20145'});
  await assert.rejects(h.repo.create(u.Accounts,{invoiceNumber:' 27-20145 ',poReference:'',branch:'',description:'',amount:'1',issueDate:null,invoicePending:false}),/already tracked/);
  await assert.rejects(h.repo.create(u.Accounts,{invoiceNumber:'27-9',poReference:'',branch:'',description:'',amount:'1',issueDate:null,invoicePending:false,billingRowId:'billing:ubl'}),/not a Meezan/);
  await assert.rejects(h.repo.create(u.Accounts,{invoiceNumber:null,poReference:'',branch:'',description:'',amount:null,issueDate:null,invoicePending:false}),/invoice number and amount/);
  let d=await h.repo.detail(u.Accounts,id);
  await assert.rejects(h.repo.recordSubmission(u.Accounts,id,{version:d.item.version,submittedOn:'2026-11-02',submittedBy:'',method:'By hand',stamped:null}),/stamped copy/);
  const r=await h.repo.recordSubmission(u.Accounts,id,{version:d.item.version,submittedOn:'2026-11-02',submittedBy:'',method:'By hand',stamped:pdf});
  assert.equal(r.emailQueued,true);
  assert.deepEqual((await emails(db.pool)).map(e=>[e.kind,e.mode,e.status,e.to_addresses]),[['submission','test','queued',[]]]);
  // No password yet and no internal list: nothing can be sent.
  const [submission]=(await db.pool.query(`SELECT id FROM mbl_email_log WHERE kind='submission'`)).rows;
  await assert.rejects(h.repo.send(u.Accounts,submission.id),/internal CC/);
  let s=await h.repo.settings(u.Accounts);
  assert.equal(JSON.stringify(s).includes('smtp_password_sealed'),false);
  await h.repo.saveSettings(u.Accounts,settingsInput(s,{internalCc:['accounts@pz.example'],mblTo:['ap@mbl.example'],mblCc:['admin@mbl.example'],followUpsEnabled:true}));
  assert.deepEqual((await emails(db.pool)).map(e=>e.to_addresses),[['accounts@pz.example']],'queued emails follow the new settings');
  await assert.rejects(h.repo.send(u.Accounts,submission.id),/password/);
  await h.repo.setPassword(u.Accounts,{password:'abcd efgh ijkl mnop'});
  const sealed=(await db.pool.query('SELECT smtp_password_sealed FROM mbl_settings')).rows[0].smtp_password_sealed;
  assert.ok(sealed&&!sealed.includes('abcd'),'stored sealed, never in plain text');
  assert.equal((await h.repo.settings(u.Accounts)).passwordSet,true);

  // Day 15 is 2026-11-17 (Tuesday). Before it, nothing; on it, outside 09:00–18:00, nothing.
  h.at(pkt('2026-11-16','10:00'));await h.repo.sweep();
  h.at(pkt('2026-11-17','08:30'));await h.repo.sweep();
  assert.equal((await emails(db.pool,`WHERE kind='follow-up'`)).length,0);
  h.at(pkt('2026-11-17','10:00'));await h.repo.sweep();await h.repo.sweep();
  assert.deepEqual((await emails(db.pool,`WHERE kind='follow-up'`)).map(e=>[e.stage,e.mode,e.status,e.to_addresses,e.cc_addresses]),[[1,'test','queued',['accounts@pz.example'],[]]],'one follow-up, internal only');
  assert.equal(h.sent.length,0,'Review mode: the sweep sends nothing');

  // A person presses Send: submission first, then the follow-up replies in its thread.
  await h.repo.send(u.Accounts,submission.id);
  const [followUp]=(await db.pool.query(`SELECT id FROM mbl_email_log WHERE kind='follow-up'`)).rows;
  await h.repo.send(u.Accounts,followUp.id);
  assert.equal(h.sent.length,2);
  for(const m of h.sent){assert.deepEqual(m.recipients,['accounts@pz.example']);assert.doesNotMatch(m.mime,/mbl\.example/);assert.equal(m.password,'abcdefghijklmnop');}
  const rows=(await db.pool.query(`SELECT kind,status,message_id,in_reply_to,subject FROM mbl_email_log ORDER BY created_at`)).rows;
  assert.deepEqual(rows.map(x=>x.status),['test','test']);
  assert.equal(rows[1].in_reply_to,rows[0].message_id);assert.match(rows[1].subject,/^Re: Invoice 27-20145 \| MBL CHP-338-11\/60 \| PKR 660,000\.00$/);
  assert.match(h.sent[1].mime,/Content-Disposition: attachment; filename="27-20145 stamped\.pdf"/);
  await assert.rejects(h.repo.send(u.Accounts,followUp.id),/no longer waiting/,'never sent twice');

  // Next one 7 days after the last sent: 2026-11-24.
  h.at(pkt('2026-11-23','17:00'));await h.repo.sweep();
  h.at(pkt('2026-11-24','09:15'));await h.repo.sweep();await h.repo.sweep();
  assert.deepEqual((await emails(db.pool,`WHERE kind='follow-up'`)).map(e=>[e.stage,e.status]),[[1,'test'],[2,'queued']]);
  // Paused or paid items lose their waiting follow-up and get no new ones.
  d=await h.repo.detail(u.Accounts,id);
  await h.repo.setPaused(u.Accounts,id,{version:d.item.version,paused:true});
  assert.deepEqual((await emails(db.pool,`WHERE kind='follow-up'`)).map(e=>e.status),['test','discarded']);
  h.at(pkt('2026-12-02','10:00'));await h.repo.sweep();
  assert.equal((await emails(db.pool,`WHERE kind='follow-up'`)).length,2);
  d=await h.repo.detail(u.Accounts,id);
  await h.repo.setPaused(u.Accounts,id,{version:d.item.version,paused:false});
  await h.repo.addPayment(u.Accounts,id,{receivedOn:'2026-12-01',amount:'600000',taxWithheld:'60000',reference:'Fictional receipt',note:'',requestKey:randomUUID()});
  assert.equal((await h.repo.detail(u.Accounts,id)).item.status,'Paid');
  h.at(pkt('2026-12-09','10:00'));await h.repo.sweep();
  assert.equal((await emails(db.pool,`WHERE kind='follow-up'`)).length,2,'paid items are skipped');
  assert.equal(h.sent.length,2);
  const activity=(await h.repo.detail(u.Accounts,id)).activity.map((a:any)=>a.action);
  for(const a of ['Created','Linked to Accounts → Billing','Stamped copy uploaded','Submission recorded','Follow-ups paused','Payment added'])assert.ok(activity.includes(a),a);
 }finally{await db.close();}
});

test('going Live warns about overdue follow-ups first; Live without contacts makes none; Auto mode sends only in hours',async()=>{
 const db=await testDatabase();try{
  const u=await users(db.pool),h=harness(db.pool,pkt('2026-11-30','11:00'));
  const ids=[];
  for(const [n,date] of [['27-20145','2026-10-15'],['27-20149','2026-11-25']]as const){
   const {id}=await h.repo.create(u.Accounts,{invoiceNumber:n,poReference:'1210037986',branch:'B '+n,description:'',amount:'660000',issueDate:null,invoicePending:false});
   const d=await h.repo.detail(u.Accounts,id);await h.repo.recordSubmission(u.Accounts,id,{version:d.item.version,submittedOn:date,submittedBy:'',method:'By hand',stamped:pdf});ids.push(id);
  }
  const pending=await h.repo.create(u.Accounts,{invoiceNumber:null,poReference:'DC-9136',branch:'Genset site',description:'Meezan 30 kVA genset',amount:null,issueDate:null,invoicePending:true});
  const pd=await h.repo.detail(u.Accounts,pending.id);
  assert.equal((await h.repo.recordSubmission(u.Accounts,pending.id,{version:pd.item.version,submittedOn:'2026-10-01',submittedBy:'',method:'By hand',stamped:pdf})).emailQueued,false,'invoice pending: no emails');
  await h.repo.setPassword(u.Accounts,{password:'abcdefghijklmnop'});
  let s=await h.repo.settings(u.Accounts);
  // Live, follow-ups on, but no MBL contacts: nothing is made.
  await h.repo.saveSettings(u.Accounts,settingsInput(s,{deliveryMode:'live',followUpsEnabled:true,internalCc:['accounts@pz.example']}));
  await h.repo.sweep();
  assert.equal((await emails(db.pool,`WHERE kind='follow-up'`)).length,0);
  s=await h.repo.settings(u.Accounts);
  const warn=await h.repo.saveSettings(u.Accounts,settingsInput(s,{mblTo:['ap@mbl.example']})) as any;
  assert.equal(warn.saved,false);assert.equal(warn.needsConfirmation,true);
  assert.deepEqual(warn.overdue.map((o:any)=>o.invoiceNumber),['27-20145'],'only the overdue item (the pending one is skipped)');
  assert.equal(warn.waiting,2,'two submission confirmations are waiting');
  assert.deepEqual((await h.repo.settings(u.Accounts)).mbl_to,[],'nothing saved before the warning is accepted');
  assert.equal((await h.repo.saveSettings(u.Accounts,{...settingsInput(s,{mblTo:['ap@mbl.example']}),acknowledgeQueue:true}) as any).saved,true);
  assert.deepEqual((await emails(db.pool,`WHERE kind='submission'`)).map(e=>[e.mode,e.to_addresses,e.cc_addresses]),[['live',['ap@mbl.example'],['accounts@pz.example']],['live',['ap@mbl.example'],['accounts@pz.example']]]);
  await h.repo.sweep();
  assert.deepEqual((await emails(db.pool,`WHERE kind='follow-up'`)).map(e=>[e.stage,e.mode,e.status,e.to_addresses]),[[1,'live','queued',['ap@mbl.example']]]);
  assert.equal(h.sent.length,0,'still Review mode');
  // A live follow-up is refused outside working hours even by hand.
  const [f]=(await db.pool.query(`SELECT id FROM mbl_email_log WHERE kind='follow-up'`)).rows;
  h.at(pkt('2026-12-05','11:00'));
  await assert.rejects(h.repo.send(u.Accounts,f.id),/Monday to Friday/);
  // Auto mode: on Saturday only the submission confirmations go; the follow-up waits for Monday.
  s=await h.repo.settings(u.Accounts);
  await h.repo.saveSettings(u.Accounts,settingsInput(s,{sendMode:'auto'}));
  await h.repo.sweep();
  assert.deepEqual((await emails(db.pool)).map(e=>[e.kind,e.status]),[['submission','sent'],['submission','sent'],['follow-up','queued']]);
  h.at(pkt('2026-12-07','09:05'));await h.repo.sweep();
  assert.deepEqual((await emails(db.pool,`WHERE kind='follow-up'`)).map(e=>e.status),['sent']);
  assert.equal(h.sent.length,3);
  for(const m of h.sent)assert.deepEqual(m.recipients,['ap@mbl.example','accounts@pz.example']);
  // Back to Test: automatic emails waiting for Live are discarded and only internal addresses are used.
  s=await h.repo.settings(u.Accounts);
  await h.repo.saveSettings(u.Accounts,settingsInput(s,{deliveryMode:'test',sendMode:'review'}));
  h.at(pkt('2026-12-08','10:00'));await h.repo.sweep();
  assert.deepEqual((await emails(db.pool,`WHERE kind='follow-up' AND mode='test'`)).map(e=>[e.stage,e.to_addresses]),[[1,['accounts@pz.example']]],'only 27-20145 is due on 8 December (27-20149 is due on the 10th)');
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
