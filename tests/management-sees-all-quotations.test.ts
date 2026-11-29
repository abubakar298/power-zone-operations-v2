import {test} from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
import {createElement} from 'react';import {renderToStaticMarkup} from 'react-dom/server';
import {testDatabase} from './database.js';
import {createDashboardSamples} from '../server/coordinator/samples.js';
import {CoordinatorRepository} from '../server/coordinator/repository.js';
import {ApprovedElsewhereList,ApprovedElsewhereBucket} from '../web/components/ManagementApprovedElsewhere.js';

test('Management sees quotations a Coordinator approved without them, and not the ones Management approved',async()=>{
 const db=await testDatabase();try{
  const owner=randomUUID(),manager=randomUUID();
  for(const[id,role,name]of [[owner,'Coordinator','Sample Coordinator'],[manager,'Management','Sample Manager']])await db.pool.query("INSERT INTO users(id,email,display_name,password_hash,role) VALUES($1,$2,$3,'isolated',$4)",[id,id+'@example.test',name,role]);
  const samples=await createDashboardSamples(db.pool,owner,manager);
  const repo=new CoordinatorRepository(db.pool);
  const managementApproved=samples.filter((r:any)=>r.stage>=6&&r.quotationId).map((r:any)=>r.quotationId);
  assert.ok(managementApproved.length,'samples include Management-approved quotations');
  assert.deepEqual(await repo.approvedWithoutManagement(),[],'Management-approved quotations are not repeated in this list');

  // A Coordinator approval within the standard discount allowance records Submitted then Approved by the Coordinator.
  const delegated=samples.find((r:any)=>r.stage===3&&r.quotationId)!.quotationId;
  await db.pool.query("INSERT INTO coordination_events(id,quotation_id,kind,notes,created_by,created_at) VALUES($1,$2,'Submitted','Standard policy',$3,now()),($4,$2,'Approved','Coordinator approval within standard discount allowance',$3,now()+interval '1 second')",[randomUUID(),delegated,owner,randomUUID()]);
  const before=JSON.stringify((await db.pool.query('SELECT kind,created_by FROM coordination_events WHERE quotation_id=$1 ORDER BY created_at',[delegated])).rows);

  const rows=await repo.approvedWithoutManagement();
  assert.equal(rows.length,1);
  assert.equal(rows[0].id,delegated);
  assert.equal(rows[0].approved_by,'Sample Coordinator');
  assert.equal(rows[0].approval_route,'Within approved discount');
  assert.equal(rows[0].sent,false);
  assert.ok(!managementApproved.includes(rows[0].id));
  // Read-only: the quotation's workflow is unchanged.
  assert.equal(JSON.stringify((await db.pool.query('SELECT kind,created_by FROM coordination_events WHERE quotation_id=$1 ORDER BY created_at',[delegated])).rows),before);

  const html=renderToStaticMarkup(createElement(ApprovedElsewhereList,{rows,error:'',onOpen:()=>{},onClose:()=>{}}));
  assert.match(html,/SR#/);assert.match(html,/Sample Coordinator · Within approved discount/);assert.match(html,/Ready to Send/);assert.match(html,/Review quotation/);
  assert.doesNotMatch(html,/>Approve</,'view only: no approve button');
  assert.match(renderToStaticMarkup(createElement(ApprovedElsewhereBucket,{count:1,selected:false,onSelect:()=>{}})),/no approval needed/);
 }finally{await db.close();}
});
