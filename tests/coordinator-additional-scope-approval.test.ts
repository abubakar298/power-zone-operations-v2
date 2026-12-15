import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {testDatabase} from './database.js';
import {CoordinatorRepository} from '../server/coordinator/repository.js';

// A Coordinator may approve their own quotation within the pre-approved discount allowance, but a quotation whose
// BOQ carries an additional costing item always goes to Management (owner request, 15 December 2026).
test('Coordinator self-approval: allowed within allowance, refused when the BOQ has an additional item',async()=>{
 const db=await testDatabase();try{
 const c=db.pool,actor=randomUUID();
 await c.query("INSERT INTO users(id,email,display_name,password_hash,role) VALUES($1,$2,'Atif','isolated','Coordinator')",[actor,`${actor}@example.test`]);
 const site=(await c.query('SELECT id,customer_id FROM sites LIMIT 1')).rows[0];
 const policy={costUpliftPercent:'5',preapprovedCostDiscountPercent:'5'};
 async function fixture(rows:{key:string}[],sequence:number){
  const draft=randomUUID(),boq=randomUUID(),revision=randomUUID(),pricing=randomUUID(),quote=randomUUID();
  await c.query("INSERT INTO survey_drafts(id,owner_id,inputs) VALUES($1,$2,'{}')",[draft,actor]);
  await c.query('INSERT INTO boqs(id,draft_id,site_id,customer_id,sequence,created_by) VALUES($1,$2,$3,$4,$5,$6)',[boq,draft,site.id,site.customer_id,sequence,actor]);
  await c.query("INSERT INTO boq_revisions(id,boq_id,revision,number,snapshot,created_by) VALUES($1,$2,0,$3,'{}',$4)",[revision,boq,`ISOLATED-BOQ-${sequence}`,actor]);
  await c.query("INSERT INTO commercial_pricing_versions(id,boq_revision_id,version,number,snapshot,fingerprint,request_key,created_by) VALUES($1,$2,1,$3,$4,'fixture',$5,$6)",[pricing,revision,`ISOLATED-PRICE-${sequence}`,{policy,discountAuthorization:{preapprovedBeforeTax:'100'},rows},randomUUID(),actor]);
  await c.query("INSERT INTO quotation_versions(id,pricing_id,boq_revision_id,version,number,snapshot,fingerprint,request_key,created_by) VALUES($1,$2,$3,1,$4,$5,'fixture',$6,$7)",[quote,pricing,revision,`ISOLATED-QUOTE-${sequence}`,{discountAuthorization:{requestedBeforeTax:'50'}},randomUUID(),actor]);
  return quote;
 }
 const repo=new CoordinatorRepository(c);
 const plain=await fixture([{key:'balance'}],9901);
 await repo.event(actor,plain,'Approved','within allowance');
 const extra=await fixture([{key:'balance'},{key:'additional'}],9902);
 await assert.rejects(repo.event(actor,extra,'Approved','within allowance'),/management access/);
 }finally{await db.close();}
});
