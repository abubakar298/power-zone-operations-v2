import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {testDatabase} from './database.js';
import {createDashboardSamples} from '../server/coordinator/samples.js';
import {CoordinatorRepository} from '../server/coordinator/repository.js';
import {ProjectWorkflowRepository} from '../server/project-workflow/repository.js';

type Db=Awaited<ReturnType<typeof testDatabase>>;
import {OrdersRepository} from '../server/orders/repository.js';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {registerHooks} from 'node:module';
import {IpoRevisionRepository} from '../server/project-workflow/ipo-revisions.js';
import {bucketCounts,inIposShared} from '../web/workspaces/bucket-counts.js';

registerHooks({load:(url,context,next)=>(url.endsWith('.css')||url.endsWith('?url'))?{format:'module',source:"export default ''",shortCircuit:true}:next(url,context)});
const {IpoRevisionPanel}=await import('../web/components/IpoRevisionPanel.js');

/** Stand in for "Save Revision" on the quotation screen: the revised quotation is saved but not sent. */
async function saveRevisedQuotation(db:Db,sourceId:string,requestId:string,actor:string){
 const id=randomUUID();
 await db.pool.query(`INSERT INTO quotation_versions(id,pricing_id,boq_revision_id,version,number,snapshot,fingerprint,request_key,created_by)
  SELECT $1,pricing_id,boq_revision_id,(SELECT max(version)+1 FROM quotation_versions WHERE boq_revision_id=q.boq_revision_id),number||'-S'||$5,snapshot,fingerprint,$2,$3 FROM quotation_versions q WHERE id=$4`,[id,randomUUID(),actor,sourceId,id.slice(0,4)]);
 await db.pool.query('INSERT INTO quotation_revision_links(quotation_id,request_id) VALUES($1,$2)',[id,requestId]);
 return id;
}

test('IPO revision: a saved revised quotation is sent from the panel, and the site waits in Management Review until Management decides',async()=>{
 const db=await testDatabase();try{
  const users:Record<string,string>={};
  for(const [key,role] of [['owner','Coordinator'],['manager','Management'],['other','Coordinator']]){users[key]=randomUUID();await db.pool.query("INSERT INTO users(id,email,display_name,password_hash,role) VALUES($1,$2,$3,'isolated-test',$4)",[users[key],key+'@example.test',key,role]);}
  const samples=await createDashboardSamples(db.pool,users.owner,users.manager);
  const source=samples.find((r:any)=>r.quotationId&&r.stage===7)!;
  const q=(await db.pool.query('SELECT q.snapshot,b.customer_id FROM quotation_versions q JOIN boq_revisions br ON br.id=q.boq_revision_id JOIN boqs b ON b.id=br.boq_id WHERE q.id=$1',[source.quotationId])).rows[0];
  const recordId=randomUUID(),workflow=new ProjectWorkflowRepository(db.pool),repo=new IpoRevisionRepository(db.pool),coordinator=new CoordinatorRepository(db.pool);
  await db.pool.query("INSERT INTO project_workflow_records(id,customer_id,site_name,site_code,route,stage,coordinator_id,data,request_key,created_by) VALUES($1,$2,'Saved revision fixture',$3,'quick-quote','customer_tracking',$4,$5,$6,$4)",[recordId,q.customer_id,q.snapshot.siteCode,users.owner,{quotationId:source.quotationId},randomUUID()]);
  const evidence=await workflow.attach(users.owner,recordId,{kind:'PO / confirmation',filename:'approval.pdf',mime:'application/pdf',base64:Buffer.from('%PDF-1.4\n% Disposable approval\n%%EOF').toString('base64')});
  const invoiceCompany=(await new OrdersRepository(db.pool).defaults(source.quotationId)).invoiceCompany;
  const detail=await workflow.detail(users.owner,recordId);
  await workflow.action(users.owner,recordId,{version:detail.record.version,requestKey:randomUUID(),action:'receipt',input:{reference:'WA-SAVE-'+recordId.slice(0,8),date:'2026-10-16',evidenceId:evidence.id,basisType:'quotation',quotationId:source.quotationId,confirmationType:'WhatsApp approval',reviewed:true,notes:'Customer approval; disposable test.',saleDetails:{invoiceCompany,salesPerson:'owner',poNumber:''}}});

  const started=await repo.start(users.owner,recordId,{route:'commercial',reason:'Customer needs a GST invoice for this site.',requestKey:randomUUID()});
  const revised=await saveRevisedQuotation(db,source.quotationId,started.quotationRevisionRequestId,users.owner);
  let s=await repo.status(users.owner,recordId);
  assert.equal(s.revisions[0].status,'Revising quotation');
  assert.equal(s.revisions[0].revisedQuotation?.id,revised);assert.equal(s.revisions[0].revisedQuotation?.status,null,'saved, not sent');
  assert.equal((await repo.pending(users.manager)).revisions.length,0,'not with Management while only saved');
  // Coordinator tabs: the site stays in IPOs Shared while the revision is only saved...
  const tab=async()=>{
   const listed=(await workflow.list(users.owner,'coordination','mine')).records.find((r:any)=>r.id===recordId)!;
   const single=(await workflow.detail(users.owner,recordId)).record;
   assert.equal(single.coordinationBucket,listed.coordinationBucket,'list and single-site views agree');
   const counts=bucketCounts('coordination',[listed]);
   return {bucket:listed.coordinationBucket,iposShared:inIposShared(listed),review:counts['Submitted for Management Review'],shared:counts['IPOs Shared']};
  };
  assert.deepEqual(await tab(),{bucket:'IPOs Shared',iposShared:true,review:0,shared:1});

  // The panel offers Send to Management (and a preview) for the saved revised quotation.
  const session={csrfToken:'t',user:{id:users.owner,role:'Coordinator',displayName:'owner'}} as any;
  const html=(status:any)=>renderToStaticMarkup(React.createElement(IpoRevisionPanel,{session,recordId,status,onChanged:()=>undefined}));
  const saved=html(s);
  assert.match(saved,/Send to Management/);assert.match(saved,/saved, not sent to Management yet/);
  assert.ok((saved.match(/Revised quotation [^<:]*-S/g)??[]).length>=2,"caption and preview of the revised quotation");

  // The button uses the normal send action: only the quotation's author (or Management) can send it.
  await assert.rejects(coordinator.event(users.other,revised,'Submitted',''),/own quotation/);
  await coordinator.event(users.owner,revised,'Submitted','');
  s=await repo.status(users.owner,recordId);
  assert.equal(s.revisions[0].status,'Awaiting Management approval');
  assert.doesNotMatch(html(s),/Send to Management/,'no second send once it is with Management');
  // ...moves to Management Review while Management decides...
  assert.deepEqual(await tab(),{bucket:'Submitted for Management Review',iposShared:false,review:1,shared:0});
  const pending=(await repo.pending(users.manager)).revisions;
  assert.equal(pending.length,1);assert.equal(pending[0].quotationId,revised);
  const decision=await repo.decideSubmitted(users.manager,started.id,{decision:'Approved',note:'',requestKey:randomUUID()});
  assert.ok(decision.revisedIpoId,'one approval issues the revised IPO');
  // ...and returns to IPOs Shared once approved.
  assert.deepEqual(await tab(),{bucket:'IPOs Shared',iposShared:true,review:0,shared:1});
 }finally{await db.close();}
});
