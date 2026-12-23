import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {testDatabase} from './database.js';
import {ProjectWorkflowRepository} from '../server/project-workflow/repository.js';
import {OperationsBoardRepository} from '../server/operations-board/repository.js';
import {chooseContact,siteContactsByIpo} from '../server/operations-board/site-contact.js';
import {receivedIpoReservations} from '../server/procurement/ipo-reservations.js';
import {phoneLinks} from '../web/components/SiteContactDetails.js';

const pdf=(text:string)=>Buffer.from('%PDF-1.4 '+text).toString('base64');
const poc=(pocName:string,pocPhone:string)=>({pocName,pocPhone});

test('a contact is used as one pair: name and number of different people are never mixed',()=>{
 assert.deepEqual(chooseContact([poc('',''),poc('Ali','0300'),poc('Bilal','0311')]),poc('Ali','0300'));
 assert.deepEqual(chooseContact([poc('Ali',''),poc('Bilal','0311')]),poc('Ali',''));
 assert.deepEqual(chooseContact([poc('Ali',''),poc('ali','0300')]),poc('Ali','0300'));
 assert.deepEqual(chooseContact([poc('','0300'),poc('Ali','0300')]),poc('Ali','0300'));
 assert.deepEqual(chooseContact([poc('',''),poc('','')]),poc('',''));
});

test('a saved number becomes a call link; other text stays text',()=>{
 assert.deepEqual(phoneLinks('+92 300-1234567'),[{text:'+92 300-1234567',href:'tel:+923001234567'}]);
 assert.deepEqual(phoneLinks('0300 1234567 / 0311-7654321').map(p=>p.href),['tel:03001234567','tel:03117654321']);
 assert.deepEqual(phoneLinks('+92 (0)300 1234567')[0].href,'tel:+923001234567');
 for(const text of ['Ask the guard','042/35761999 ext 12','12345','javascript:alert(1)'])assert.deepEqual(phoneLinks(text),[{text}]);
});

test('Operations and Procurement see the POC Coordination saved, through the exact order link',async()=>{
 const previous=process.env.ENABLE_DEFERRED_UPS_WORKFLOW;process.env.ENABLE_DEFERRED_UPS_WORKFLOW='true';
 const db=await testDatabase();
 try{
  const atif=randomUUID(),owner=randomUUID(),head=randomUUID(),south=randomUUID(),central=randomUUID(),accounts=randomUUID();
  for(const [id,role]of [[atif,'Coordinator'],[owner,'Management'],[head,'Operations'],[south,'Operations'],[central,'Operations'],[accounts,'Accounts']])
   await db.pool.query("INSERT INTO users(id,email,display_name,role,password_hash) VALUES($1,$2,'SIMULATION',$3,'isolated-only')",[id,id+'@test.invalid',role]);
  for(const [id,kind,team]of [[head,'head',null],[south,'lead','south'],[central,'lead','central']])await db.pool.query('INSERT INTO operations_board_access(user_id,kind,team,granted_by) VALUES($1,$2,$3,$4)',[id,kind,team,owner]);
  const repo=new ProjectWorkflowRepository(db.pool),board=new OperationsBoardRepository(db.pool);
  const f=(await db.pool.query("SELECT * FROM project_framework_current WHERE configuration_key='UBL-UPS-6-10'")).rows[0];
  const create=(code:string,over:Record<string,unknown>={})=>repo.create(atif,{requestKey:randomUUID(),customerId:f.customer_id,siteName:'Branch '+code,siteCode:code,route:'direct-framework',frameworkId:f.id,notes:'Isolated POC test',...over});
  const probe=await create('CONTACT-PROBE');
  const actual=(await db.pool.query('SELECT data FROM project_workflow_records WHERE id=$1',[probe.id])).rows[0].data.basis.comparison;
  // Confirms the order and returns its IPO and its Operations board site.
  const issue=async(recordId:string,number:string)=>{
   const file=await repo.attach(atif,recordId,{kind:'PO / confirmation',filename:'po.pdf',mime:'application/pdf',base64:pdf(number)}),detail=await repo.detail(atif,recordId);
   await repo.action(atif,recordId,{version:detail.record.version,requestKey:randomUUID(),action:'receipt',input:{reference:'PO-'+number,date:'2026-12-20',evidenceId:file.id,basisType:'framework',frameworkId:f.id,ipoNumber:number,confirmationType:'Customer PO',saleDetails:{orderNumber:'',invoiceCompany:'PZES (PVT Ltd)',salesPerson:'Waqas ul Haq',evidenceNotes:'Customer PO received'},reviewed:true,notes:'Customer confirmed',actual}});
   const ipoId=(await db.pool.query('SELECT id FROM internal_purchase_orders WHERE number=$1',[number])).rows[0].id as string;
   const siteId=(await db.pool.query("SELECT site_id FROM operations_board_versions WHERE snapshot#>>'{origin,ipoId}'=$1 LIMIT 1",[ipoId])).rows[0]?.site_id as string;
   assert.ok(siteId,'the order reached the Operations board');return {ipoId,siteId};
  };
  const contact=(siteId:string)=>board.siteContact(head,siteId);

  // New order: the contact typed with the site.
  const first=await create('CONTACT-1',{siteContact:'Ali Raza',sitePhone:'0300-1234567'}),a=await issue(first.id,'CHP-CONTACT-1');
  const boardBefore=(await db.pool.query('SELECT count(*)::int n FROM operations_board_versions')).rows[0].n;
  assert.deepEqual(await contact(a.siteId),poc('Ali Raza','0300-1234567'),'exactly these two fields, nothing else');

  // Nothing typed: nothing is borrowed from the customer or from another site.
  await db.pool.query("UPDATE customers SET contact_person='Head Office',phone='021-111' WHERE id=$1",[f.customer_id]);
  const second=await create('CONTACT-2'),b=await issue(second.id,'CHP-CONTACT-2');
  assert.deepEqual(await contact(b.siteId),poc('',''));

  // Direct PO on a saved branch: the reviewed contact belongs to this order, not to the branch register.
  await db.pool.query("UPDATE project_workflow_records SET data=data||jsonb_build_object('directPoDetails',jsonb_build_object('values',jsonb_build_object('siteContact','Sana (PO)','sitePhone','0321 5550000'),'sourceText','SECRET-PRICE')) WHERE id=$1",[second.id]);
  assert.deepEqual(await contact(b.siteId),poc('Sana (PO)','0321 5550000'));

  // Atif corrects the contact later, on a new request for the same branch: the first order shows the new one.
  const site=(await db.pool.query("SELECT * FROM sites WHERE code='CONTACT-1'")).rows[0];
  await create('CONTACT-1',{siteId:site.id,siteVersion:site.version,confirmSiteChange:true,siteName:site.name,siteAddress:site.location,region:site.region,siteContact:'Usman Tariq',sitePhone:'0333-7654321'});
  assert.deepEqual(await contact(a.siteId),poc('Usman Tariq','0333-7654321'));

  // Same for a Direct PO contact; a later change of the address alone does not replace it.
  const branch=async()=>(await db.pool.query("SELECT * FROM sites WHERE code='CONTACT-2'")).rows[0];
  let s=await branch();
  const third=await create('CONTACT-2',{siteId:s.id,siteVersion:s.version,confirmSiteChange:true,siteName:s.name,siteAddress:'New address',region:s.region,siteContact:s.contact_person,sitePhone:s.contact_phone});
  assert.deepEqual(await contact(b.siteId),poc('Sana (PO)','0321 5550000'));
  await issue(third.id,'CHP-CONTACT-3');s=await branch();
  await create('CONTACT-2',{siteId:s.id,siteVersion:s.version,confirmSiteChange:true,siteName:s.name,siteAddress:s.location,region:s.region,siteContact:'Hina',sitePhone:'0345-1112223'});
  assert.deepEqual(await contact(b.siteId),poc('Hina','0345-1112223'));

  // An older register site has the POC once it is linked to its IPO, and "nothing saved" without a link, even with the same name.
  const register=async(id:string,extra:object)=>{await db.pool.query('INSERT INTO operations_board_sites(id,created_by) VALUES($1,$2)',[id,owner]);await db.pool.query("INSERT INTO operations_board_versions(site_id,version,snapshot,action,reason,request_key,created_by) VALUES($1,1,$2,'Source imported','SIMULATION',$3,$4)",[id,{id,name:'Branch CONTACT-1',ipo:'CHP-CONTACT-1',stage:'received',documents:[],operationsTeam:'south',...extra},randomUUID(),owner]);};
  await register('registered-linked',{legacySourceReferences:{ipoId:a.ipoId}});await register('registered-alone',{});
  assert.deepEqual(await contact('registered-linked'),poc('Usman Tariq','0333-7654321'));
  assert.deepEqual(await contact('registered-alone'),poc('',''));

  // Same scope as the site page.
  assert.deepEqual(await board.siteContact(south,'registered-linked'),poc('Usman Tariq','0333-7654321'));
  await assert.rejects(board.siteContact(central,'registered-linked'),/not found in your assigned team/);
  await assert.rejects(board.siteContact(accounts,'registered-linked'));
  await assert.rejects(board.siteContact(atif,'registered-linked'),/not assigned/);

  // Procurement: every reservation line carries its own order's contact, read in one query for all orders.
  let reads=0;const counting={query:(...args:any[])=>{if(String(args[0]).includes('corrected_later'))reads++;return (db.pool.query as any)(...args);}} as any;
  const lines=await receivedIpoReservations(counting,[]);
  const line=(ipoId:string)=>lines.find(l=>l.ipoId===ipoId);
  assert.ok(line(b.ipoId),'the open order is reserved');
  assert.deepEqual(poc(line(b.ipoId)!.pocName,line(b.ipoId)!.pocPhone),poc('Hina','0345-1112223'));
  assert.equal(reads,1);
  assert.doesNotMatch(JSON.stringify(lines),/SECRET-PRICE/);
  assert.equal((await siteContactsByIpo(db.pool,[])).size,0);

  // Reading never writes a site version.
  const versions=(await db.pool.query('SELECT count(*)::int n FROM operations_board_versions')).rows[0].n;
  await contact(a.siteId);assert.equal((await db.pool.query('SELECT count(*)::int n FROM operations_board_versions')).rows[0].n,versions);assert.ok(versions>=boardBefore);
 }finally{
  await db.close();
  if(previous===undefined)delete process.env.ENABLE_DEFERRED_UPS_WORKFLOW;else process.env.ENABLE_DEFERRED_UPS_WORKFLOW=previous;
 }
});

test('the POC route is read-only and inside the Operations board',async()=>{
 const http=await readFile('server/operations-board/http.ts','utf8');
 assert.match(http,/r\.get\('\/sites\/:id\/contact'/);
 assert.doesNotMatch(http,/r\.post\('\/sites\/:id\/contact/);
});
