import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {testDatabase} from './database.js';
import {OperationsBoardRepository} from '../server/operations-board/repository.js';
import {OperationsNotificationProjector} from '../server/notifications/operations-projector.js';
import {ProcurementRepository} from '../server/procurement/repository.js';

test('Operations handover: Hamza Mir gets Operations and keeps Procurement, Moaz keeps neither, and nothing changes without one clear match',async()=>{
 const db=await testDatabase();
 try{
  const sql=await readFile('migrations/338_operations_head_handover.sql','utf8');
  const run=async()=>{const c=await db.pool.connect();try{await c.query('BEGIN');await c.query(sql);await c.query('COMMIT');}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}};
  const add=async(name:string,role:string,email=randomUUID()+'@example.test')=>{const id=randomUUID();await db.pool.query("INSERT INTO users(id,email,display_name,role,password_hash) VALUES($1,$2,$3,$4,'isolated-test')",[id,email,name,role]);return id;};
  const buyer=(id:string)=>db.pool.query("INSERT INTO procurement_access(user_id,capability,granted_reason) VALUES($1,'buyer','test')",[id]);
  const board=async(id:string)=>(await db.pool.query('SELECT kind,team FROM operations_board_access WHERE user_id=$1',[id])).rows[0];
  const owner=await add('Owner','Admin'),moaz=await add('Moaz Ahsan','Operations','moaz@powerzone.com.pk'),other=await add('Hamza Butt','Operations');
  await db.pool.query("INSERT INTO operations_board_access(user_id,kind,team,granted_by) VALUES($1,'head',NULL,$3),($2,'lead','south',$3)",[moaz,other,owner]);
  await db.pool.query("INSERT INTO operations_boq_viewers(user_id,granted_reason) VALUES($1,'test')",[moaz]);
  await buyer(moaz);await buyer(other);
  await db.pool.query("INSERT INTO procurement_access(user_id,capability,granted_reason) VALUES($1,'notify','test')",[moaz]);
  await db.pool.query("INSERT INTO operations_notification_route_versions(audience,user_id,version,active,reviewed_by,reason) VALUES('operations-head',$1,1,true,$2,'test')",[moaz,owner]);

  // Moaz already received the notice of one saved event before the handover.
  await db.pool.query("INSERT INTO operations_notification_policy_versions(version,enabled,activated_at,reviewed_by,reason) VALUES(2,true,now()-interval '1 hour',$1,'test')",[owner]);
  await db.pool.query("INSERT INTO operations_board_sites(id,created_by) VALUES('handover-site',$1)",[owner]);
  const event=async(version:number)=>{
   await db.pool.query("INSERT INTO operations_board_versions(site_id,version,snapshot,action,reason,request_key,created_by) VALUES('handover-site',$1,$2,'test','',$3,$4)",[version,{ipo:'FICTIONAL',name:'Fictional site'},randomUUID(),owner]);
   await db.pool.query("INSERT INTO operations_board_events(id,site_id,site_version,kind,audiences,created_by) VALUES($1,'handover-site',$2,'Installation completed',$3,$4)",[randomUUID(),version,JSON.stringify(['operations-head']),owner]);
  };
  // One second ahead: the database saves microseconds, so an event of this same millisecond would count as the future.
  const sync=async()=>{const c=await db.pool.connect();try{await c.query('BEGIN');await new OperationsNotificationProjector().sync(c,new Date(Date.now()+1000).toISOString());await c.query('COMMIT');}finally{c.release();}};
  const noticed=async(id:string)=>(await db.pool.query('SELECT 1 FROM operations_notification_intents WHERE user_id=$1',[id])).rowCount;
  await event(1);await sync();assert.equal(await noticed(moaz),1);

  // No Hamza Mir, or two of them: Moaz stays head.
  await run();assert.deepEqual(await board(moaz),{kind:'head',team:null});
  const hamza=await add('Hamza Mir','Operations');await buyer(hamza);
  const twin=await add('Hamza  Mir','Operations');await buyer(twin);
  await run();assert.deepEqual(await board(moaz),{kind:'head',team:null});assert.equal(await board(hamza),undefined);
  await db.pool.query('UPDATE users SET active=false WHERE id=$1',[twin]);

  // An earlier team-only assignment is replaced by the head role.
  await db.pool.query("INSERT INTO operations_board_access(user_id,kind,team,granted_by) VALUES($1,'lead','central',$2)",[hamza,owner]);
  await run();
  assert.deepEqual(await board(hamza),{kind:'head',team:null});assert.equal(await board(moaz),undefined);
  assert.deepEqual(await board(other),{kind:'lead',team:'south'});
  const operations=new OperationsBoardRepository(db.pool),procurement=new ProcurementRepository(db.pool);
  assert.equal((await operations.sites(hamza)).access.kind,'head');assert.equal(await operations.boqViewer(hamza),true);
  await assert.rejects(operations.sites(moaz),/not assigned/);assert.equal(await operations.boqViewer(moaz),false);
  const mine=await procurement.me(hamza);assert.equal(mine.buyer,true);assert.equal(mine.operationsBoard,true);
  const his=await procurement.me(moaz);assert.equal(his.buyer,false);assert.equal(his.operationsBoard,false);
  assert.equal((await db.pool.query('SELECT 1 FROM procurement_access WHERE user_id=$1',[moaz])).rowCount,0);
  const routes=(await db.pool.query('SELECT user_id,active FROM operations_notification_routes_current')).rows;
  assert.equal(routes.find(r=>r.user_id===hamza)?.active,true);assert.equal(routes.find(r=>r.user_id===moaz)?.active,false);
  assert.equal((await db.pool.query('SELECT active FROM users WHERE id=$1',[moaz])).rows[0].active,true);
  assert.equal((await db.pool.query("SELECT 1 FROM audit_log WHERE action LIKE 'operations.handover.%'")).rowCount,2);

  // Hamza gets the next notice, not the ones Moaz already had.
  await sync();assert.equal(await noticed(hamza),0);
  await event(2);await sync();assert.equal(await noticed(hamza),1);assert.equal(await noticed(moaz),1);

  // Running it again changes nothing.
  await run();assert.deepEqual(await board(hamza),{kind:'head',team:null});
 }finally{await db.close();}
});
