import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import type {Pool} from 'pg';
import {testDatabase} from './database.js';
import {giveSitesParentDo} from './site-delivery-do-fixture.js';
import {transaction} from '../server/db/transaction.js';
import {readSiteEmailConfig,type SiteEmailConfig} from '../server/config.js';
import {ipoIdentity,operationsEmailIdentity} from '../server/ipo-email/model.js';
import {markSiteEmail} from '../server/ipo-email/queue.js';
import {siteEvidence,collectSiteFile} from '../server/ipo-email/site-file.js';
import {SiteEmailWorker,attachmentParts,replyHeaders,siteEmailText,siteEmailStatus} from '../server/ipo-email/worker.js';
import type {Message,EmailDelivery} from '../server/email/delivery.js';
import {OperationsBoardRepository} from '../server/operations-board/repository.js';

const ipoPdf=()=>Buffer.from('%PDF-1.7\nIPO fixture');
const settings=(mode:SiteEmailConfig['mode']):SiteEmailConfig=>readSiteEmailConfig({SITE_EMAIL_MODE:mode,SITE_EMAIL_TO:'accounts@example.test',SITE_EMAIL_CC:'team@example.test, Accounts@example.test,lead@example.test',SITE_EMAIL_FROM:'threads@example.test',SITE_EMAIL_FROM_NAME:'Power Zone Portal'});

test('Settings come from the environment, never code; a wrong setting stops the email instead of the site',()=>{
 const live=settings('live');
 assert.deepEqual(live.cc,['team@example.test','lead@example.test'],'To is never copied again');
 assert.equal(live.problem,undefined);
 assert.equal(readSiteEmailConfig({SITE_EMAIL_MODE:'live'}).problem,'SITE_EMAIL_TO is not set');
 assert.equal(readSiteEmailConfig({SITE_EMAIL_MODE:'preview',SITE_EMAIL_TO:'a@example.test',SITE_EMAIL_CC:'not an address'}).problem,'SITE_EMAIL_CC has an invalid address');
 assert.equal(readSiteEmailConfig({SITE_EMAIL_MODE:'off'}).problem,undefined);
});
test('Thread identities never merge programme orders, and replies carry the real reference',()=>{
 assert.notEqual(ipoIdentity('CHP-163','165/250')!.key,ipoIdentity('CHP-163','166/250')!.key);
 assert.equal(operationsEmailIdentity({id:'received-UBL:UPS:165/250',ipo:'CHP-163'})!.key,'CHP-163|165/250');
 // CHP-163 runs past its 250 target on purpose (Abu Bakar): those orders keep their own thread.
 assert.equal(operationsEmailIdentity({id:'live-ipo:x',ipo:'CHP-163 · 275/250',orderNumber:null})!.key,'CHP-163|275/250');
 assert.notEqual(ipoIdentity('CHP-163','283/250')!.key,ipoIdentity('CHP-163','275/250')!.key);
 // Everywhere else an order above its target, and order 0, is still treated as a typing mistake.
 assert.equal(ipoIdentity('CHP-338','61/60'),null);
 assert.equal(ipoIdentity('CHP-163','0/250'),null);
 assert.deepEqual(replyHeaders({last_message_id:'<a@example.test>',reference_ids:['<root@example.test>']}),{'In-Reply-To':'<a@example.test>',References:'<root@example.test> <a@example.test>'});
 assert.equal(replyHeaders({last_message_id:'not-an-id'}),undefined);
});
test('Only signed DO, VSO, acknowledgement and site pictures count; IRR never does',()=>{
 const pdf=(id:string)=>({id:randomUUID().slice(0,-1)+id,mediaType:'application/pdf'}),png={id:randomUUID(),mediaType:'image/png'};
 const site={id:'s',installation:true,deliveries:[{signedDo:pdf('1'),materialPhoto:png}],qcJob:{irr:pdf('2'),acknowledgement:pdf('3'),evidence:png,noVariableItemsUsed:true}};
 const e=siteEvidence(site);
 assert.equal(e.dos.length,1);assert.equal(e.vso.length,0);assert.equal(e.noVariableItems,true);assert.equal(e.ack.length,1);assert.equal(e.pictures.length,1);
 assert.equal(siteEvidence({...site,installation:false}).pictures.length,0,'delivery-only sites need only the DO');
});
test('The email lists every attachment with SR#, continuously across split emails',()=>{
 const text=siteEmailText('complete',{customer:'UBL',site:'Salarwan Road',ipo:'CHP-163',order:'175/250'},[{sr:4,label:'Signed VSO',filename:'vso.pdf'}],{n:2,of:2});
 assert.match(text,/4\. Signed VSO \(vso\.pdf\)/);assert.match(text,/Email 2 of 2/);assert.match(text,/Order 175\/250/);
 assert.deepEqual(attachmentParts([{size:20},{size:15},{size:3}],30).map(p=>p.length),[1,2]);
 assert.throws(()=>attachmentParts([{size:31}],30),/too large/);
});

async function owner(pool:Pool){const id=randomUUID();await pool.query("INSERT INTO users(id,email,display_name,role,password_hash) VALUES($1,$2,'Owner','Admin','fixture')",[id,id.slice(0,8)+'@example.test']);return id;}
async function issuedIpo(pool:Pool,actor:string,evidenceType='Customer PO'){
 const doc=randomUUID(),po=randomUUID(),ipo=randomUUID(),content=Buffer.from('%PDF-1.7\ncustomer po');
 await pool.query("INSERT INTO customer_po_documents(id,owner_id,filename,mime,sha256,content) VALUES($1,$2,'Customer PO.pdf','application/pdf',$3,$4)",[doc,actor,createHash('sha256').update(content).digest('hex'),content]);
 await pool.query("INSERT INTO customer_purchase_orders(id,customer_id,po_number,document_id,input,created_by) VALUES($1,1,$2,$3,'{}',$4)",[po,'PO-'+po.slice(0,8),doc,actor]);
 await pool.query('INSERT INTO internal_purchase_orders(id,customer_po_id,number,snapshot,fingerprint,request_key,created_by) VALUES($1,$2,$3,$4,$5,$6,$7)',[ipo,po,'CHP-'+(900+Math.floor(Math.random()*90000)),{customer:{name:'Test Bank',shortCode:'TB'},input:{evidenceType}},'fixture-'+ipo,randomUUID(),actor]);
 return {ipo,number:(await pool.query('SELECT number FROM internal_purchase_orders WHERE id=$1',[ipo])).rows[0].number as string};
}
async function file(pool:Pool,actor:string,site:string,name:string,mediaType='application/pdf'){
 const id=randomUUID(),content=Buffer.from(name+' signed original');
 await pool.query('INSERT INTO operations_board_files(id,site_id,filename,media_type,sha256,content,created_by) VALUES($1,$2,$3,$4,$5,$6,$7)',[id,site,name,mediaType,createHash('sha256').update(content).digest('hex'),content,actor]);
 return {id,name,mediaType};
}
async function version(pool:Pool,actor:string,site:string,snapshot:any){
 const n=(await pool.query('SELECT coalesce(max(version),0)+1 AS n FROM operations_board_versions WHERE site_id=$1',[site])).rows[0].n;
 await pool.query("INSERT INTO operations_board_versions(site_id,version,snapshot,action,reason,request_key,created_by) VALUES($1,$2,$3,'QC','fixture',$4,$5)",[site,n,snapshot,randomUUID(),actor]);
 await transaction(pool,c=>markSiteEmail(c,[site]));
}
async function deliveredSite(pool:Pool,actor:string,ipo:{ipo:string;number:string}){
 const site='email-site-'+randomUUID().slice(0,8);
 await pool.query('INSERT INTO operations_board_sites(id,created_by) VALUES($1,$2)',[site,actor]);
 const signedDo=await file(pool,actor,site,'Signed DO.pdf');
 const base={name:'Salarwan Road',customer:'TB',ipo:ipo.number,installation:true,origin:{kind:'live-ipo-handoff',ipoId:ipo.ipo},deliveries:[{deliveryDate:'2026-12-01',signedDo,partial:false}]};
 await version(pool,actor,site,base);
 return {site,base};
}
async function installed(pool:Pool,actor:string,site:string,base:any){
 const vso=await file(pool,actor,site,'Signed VSO.pdf'),ack=await file(pool,actor,site,'Signed Acknowledgement.pdf'),picture=await file(pool,actor,site,'After.png','image/png');
 await version(pool,actor,site,{...base,qcJob:{date:'2026-12-02',variableSignoff:vso,acknowledgement:ack,evidence:picture}});
 return {vso,ack,picture};
}
const run=async(worker:SiteEmailWorker,delivery:EmailDelivery,times=1)=>{for(let i=0;i<times;i++){await worker.runOnce(delivery);}};
const due=(pool:Pool)=>pool.query("UPDATE site_email_files SET next_check_at=now()");

test('A recorded delivery marks the site; while off nothing is prepared or shown',async()=>{
 const db=await testDatabase();try{
  const actor=await owner(db.pool),repo=new OperationsBoardRepository(db.pool),id='received-UBL:UPS:165/250';
  await repo.importSource(actor,{sourceSha256:'a'.repeat(64),rows:[{id,ipo:'CHP-163',name:'Isolated site',customer:'UBL',stage:'awaiting',installation:false,operationsTeam:'central',dispatchDate:'2026-01-01',documents:[]}]});
  await giveSitesParentDo(db.pool,actor,[id]);
  const signed=await repo.upload(actor,id,{filename:'signed-do.pdf',mediaType:'application/pdf',base64:Buffer.from('%PDF-1.7\nsigned original fixture').toString('base64')});
  const photo=await repo.upload(actor,id,{filename:'delivery.png',mediaType:'image/png',base64:Buffer.from([137,80,78,71,13,10,26,10,0]).toString('base64')});
  assert.equal((await db.pool.query('SELECT 1 FROM site_email_files')).rowCount,0,'an upload alone marks nothing');
  await repo.command(actor,id,{version:1,requestKey:randomUUID(),action:'delivery',deliveryDate:'2026-01-02',signedDoId:signed.id,materialPhotoId:photo.id,partial:false,edit:false,reason:''});
  assert.equal((await db.pool.query('SELECT state FROM site_email_files WHERE site_id=$1',[id])).rows[0].state,'pending');
  const sent:Message[]=[];
  await new SiteEmailWorker(db.pool,settings('off'),ipoPdf).runOnce({configured:true,send:async m=>{sent.push(m);return 'x';},getMessageId:async()=>'<x@example.test>'});
  assert.equal(sent.length,0);
  const status=await siteEmailStatus(db.pool,id);assert.equal(status?.state,'pending');assert.equal(status?.checkedAt,null,'the site page shows nothing while off');
 }finally{await db.close();}
});

test('Preview prepares one email per complete site and sends nothing; sites finished before the start are never emailed',async()=>{
 const db=await testDatabase();try{
  const actor=await owner(db.pool),ipo=await issuedIpo(db.pool,actor),sent:Message[]=[];
  const delivery:EmailDelivery={configured:true,send:async m=>{sent.push(m);return 'p';},getMessageId:async()=>'<p@example.test>'};
  const preview=new SiteEmailWorker(db.pool,settings('preview'),ipoPdf);
  const {site,base}=await deliveredSite(db.pool,actor,ipo);
  await run(preview,delivery);
  let row=(await db.pool.query('SELECT * FROM site_email_files WHERE site_id=$1',[site])).rows[0];
  assert.equal(row.state,'waiting');assert.deepEqual(row.missing,['Signed VSO','Signed Acknowledgement','Post-installation pictures']);
  await installed(db.pool,actor,site,base);await run(preview,delivery);
  row=(await db.pool.query('SELECT * FROM site_email_files WHERE site_id=$1',[site])).rows[0];
  assert.equal(row.state,'ready');assert.equal(sent.length,0,'preview never sends');
  assert.deepEqual(row.preview.documents.map((d:any)=>d.sr+'. '+d.label),['1. Customer PO','2. Internal Purchase Order (IPO)','3. Signed Delivery Note (DO)','4. Signed VSO','5. Signed Acknowledgement','6. Post-installation picture']);
  // Going live: a site completed during preview was kept by hand, so it is not emailed again.
  await run(new SiteEmailWorker(db.pool,settings('live'),ipoPdf),delivery,2);
  assert.equal((await db.pool.query('SELECT state FROM site_email_files WHERE site_id=$1',[site])).rows[0].state,'before-start');
  assert.equal(sent.length,0);
 }finally{await db.close();}
});

test('Live: one email with every document once complete, then one corrected reply in the same thread',async()=>{
 const db=await testDatabase();try{
  const actor=await owner(db.pool),ipo=await issuedIpo(db.pool,actor),sent:Message[]=[],keys:string[]=[];let n=0;
  const delivery:EmailDelivery={configured:true,send:async(m,key)=>{sent.push(m);keys.push(key);return 'accepted-'+(++n);},getMessageId:async id=>`<${id}@example.test>`};
  const live=new SiteEmailWorker(db.pool,settings('live'),ipoPdf);
  await run(live,delivery);// switch-on: everything after this counts
  const {site,base}=await deliveredSite(db.pool,actor,ipo);
  await run(live,delivery,3);assert.equal(sent.length,0,'nothing goes out while documents are missing');
  const {ack}=await installed(db.pool,actor,site,base);
  await run(live,delivery,3);
  assert.equal(sent.length,1,'one email per site');
  const m=sent[0];
  assert.equal(m.to,'accounts@example.test');assert.deepEqual(m.cc,['team@example.test','lead@example.test']);
  assert.deepEqual(m.from,{address:'threads@example.test',name:'Power Zone Portal'});
  assert.equal(m.subject,`IPO: ${ipo.number} _ TB (Salarwan Road)`);assert.equal(m.headers,undefined,'a new thread');
  assert.deepEqual(m.attachments!.map(a=>a.filename),['Customer PO.pdf',ipo.number.replace(/[^a-zA-Z0-9_-]/g,'-')+'.pdf','Signed DO.pdf','Signed VSO.pdf','Signed Acknowledgement.pdf','After.png']);
  assert.deepEqual(Buffer.from(m.attachments![4].content,'base64'),Buffer.from('Signed Acknowledgement.pdf signed original'),'signed files go exactly as uploaded');
  assert.match(m.text,/1\. Customer PO \(Customer PO\.pdf\)/);assert.match(m.text,/6\. Post-installation picture \(After\.png\)/);
  assert.equal((await db.pool.query('SELECT state FROM site_email_files WHERE site_id=$1',[site])).rows[0].state,'sent');
  await due(db.pool);await run(live,delivery,3);assert.equal(sent.length,1,'never sent twice');
  // A replaced acknowledgement goes as one corrected reply in the same thread.
  const replaced=await file(db.pool,actor,site,'Signed Acknowledgement v2.pdf');
  const current=(await db.pool.query('SELECT snapshot FROM operations_board_versions WHERE site_id=$1 ORDER BY version DESC LIMIT 1',[site])).rows[0].snapshot;
  assert.equal(current.qcJob.acknowledgement.id,ack.id);
  await version(db.pool,actor,site,{...current,qcJob:{...current.qcJob,acknowledgement:replaced}});
  await run(live,delivery,3);
  assert.equal(sent.length,2);
  assert.deepEqual(sent[1].attachments!.map(a=>a.filename),['Signed Acknowledgement v2.pdf']);
  assert.match(sent[1].text,/Corrected version/);
  assert.equal(sent[1].headers!['In-Reply-To'],'<accepted-1@example.test>');
  assert.equal(new Set(keys).size,2,'each send has its own idempotency key');
 }finally{await db.close();}
});

test('Waiting and held sites send nothing',async()=>{
 const db=await testDatabase();try{
  const actor=await owner(db.pool),sent:Message[]=[];
  const delivery:EmailDelivery={configured:true,send:async m=>{sent.push(m);return 'h';},getMessageId:async()=>'<h@example.test>'};
  // Issued on an email approval: the customer PO is still to follow.
  const approval=await issuedIpo(db.pool,actor,'Email approval');
  const waiting=await deliveredSite(db.pool,actor,approval);
  assert.deepEqual((await collectSiteFile(db.pool,waiting.site)).missing,['Customer PO (to follow)','Signed VSO','Signed Acknowledgement','Post-installation pictures']);
  // Cancelled site.
  const cancelled=await deliveredSite(db.pool,actor,await issuedIpo(db.pool,actor));
  await version(db.pool,actor,cancelled.site,{...cancelled.base,cancelled:{reason:'Customer cancelled'}});
  await run(new SiteEmailWorker(db.pool,settings('live'),ipoPdf),delivery,3);
  const states=new Map((await db.pool.query('SELECT site_id,state FROM site_email_files')).rows.map(r=>[r.site_id,r.state]));
  assert.equal(states.get(cancelled.site),'held');assert.equal(states.get(waiting.site),'waiting');
  assert.equal(sent.length,0);
 }finally{await db.close();}
});
