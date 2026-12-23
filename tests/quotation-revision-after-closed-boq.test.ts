import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import type {Pool} from 'pg';
import {testDatabase} from './database.js';
import {createDashboardSamples} from '../server/coordinator/samples.js';
import {CoordinatorRepository} from '../server/coordinator/repository.js';
import {closeRevisionRequest} from '../server/coordinator/revision-closures.js';
import {CommercialRepository} from '../server/commercial/repository.js';
import {BoqRepository,fingerprint} from '../server/boq/repository.js';
import {calculate} from '../server/boq/engine.js';
import {MastersRepository} from '../server/masters/repository.js';
import {surveySchema} from '../server/boq/schema.js';

async function setup(c:Pool){
 const owner=randomUUID(),manager=randomUUID();
 for(const [id,role]of [[owner,'Coordinator'],[manager,'Management']])await c.query("INSERT INTO users(id,email,display_name,password_hash,role) VALUES($1,$2,$3,'isolated',$4)",[id,`${id}@example.test`,role,role]);
 const quotes=(await createDashboardSamples(c,owner,manager)).filter((r:any)=>r.stage===4);
 const commercial=new CommercialRepository(c),boqs=new BoqRepository(c);
 const revise=(quotationId:string,technical=true)=>commercial.revisionStart(owner,quotationId,'Customer',technical,'Customer changed the scope','Customer',randomUUID());
 const save=async(draftId:string)=>{
  const d=(await c.query('SELECT * FROM survey_drafts WHERE id=$1',[draftId])).rows[0];
  return boqs.save(owner,draftId,d.version,fingerprint(calculate(surveySchema.parse(d.inputs),await new MastersRepository(c).list())),true);
 };
 const close=(id:string)=>closeRevisionRequest(c,owner,id,{reason:'Handled again in a new revision',requestKey:randomUUID()});
 /** Pricing and quotation on a saved BOQ, with the source quotation's own settings. */
 const quote=async(sourceId:string,boqRevisionId:string,revisionRequestId?:string)=>{
  const source=(await c.query('SELECT q.snapshot,p.snapshot AS pricing FROM quotation_versions q JOIN commercial_pricing_versions p ON p.id=q.pricing_id WHERE q.id=$1',[sourceId])).rows[0];
  const pricing={...source.pricing.input,boqRevisionId,...(revisionRequestId?{revisionRequestId}:{})};
  const priced=await commercial.pricingSave(owner,pricing,(await commercial.pricingPreview(owner,pricing)).fingerprint,randomUUID());
  const input={...source.snapshot.input,pricingId:priced.id,acknowledgePriceChange:true,...(revisionRequestId?{revisionRequestId}:{})};
  return commercial.quotationSave(owner,input,(await commercial.quotationPreview(owner,input)).fingerprint,randomUUID());
 };
 return {owner,quotes,revise,save,close,quote};
}

// User, 23 Dec 2026 (Sindhi Hotel): revise, save the BOQ, close the revision, revise again. The second revision could
// never be saved ("A newer BOQ revision exists"), because it starts from the quotation's own, older BOQ.
test('a quotation can be revised again after an earlier revision was closed with a saved BOQ',async()=>{
 const db=await testDatabase();try{
  const c=db.pool,{owner,quotes,revise,save,close,quote}=await setup(c),source=quotes[0];
  const first=await revise(source.quotationId),unused=await save(first.draft_id);
  await close(first.id);
  const kept=JSON.stringify((await c.query('SELECT * FROM boq_revisions WHERE id=$1',[unused.id])).rows[0]);
  const second=await revise(source.quotationId);
  await c.query("UPDATE survey_drafts SET inputs=jsonb_set(inputs,'{location}','\"Changed in the second revision\"') WHERE id=$1",[second.draft_id]);
  const saved=await save(second.draft_id);
  assert.equal(saved.boq_id,unused.boq_id,'Same BOQ family.');
  assert.equal(saved.revision,unused.revision+1);
  assert.notEqual(saved.number,unused.number);
  assert.equal(saved.snapshot.survey.location,'Changed in the second revision','The new revision keeps its own content.');
  assert.equal(JSON.stringify((await c.query('SELECT * FROM boq_revisions WHERE id=$1',[unused.id])).rows[0]),kept,'The unused BOQ is unchanged.');
  // Saving again before the quotation exists updates this BOQ and adds no other one.
  assert.equal((await save(second.draft_id)).id,saved.id);
  const quotation=await quote(source.quotationId,saved.id,second.id);
  assert.equal((await c.query('SELECT request_id FROM quotation_revision_links WHERE quotation_id=$1',[quotation.id])).rows[0].request_id,second.id);
  const tasks=(await new CoordinatorRepository(c).overview(owner,false,true)).tasks;
  assert.equal(tasks.some((t:any)=>t.id===source.quotationId||t.id===second.id),false,'The old quotation and the revision leave the lists.');
  assert.equal(tasks.filter((t:any)=>t.kind==='Sale confirmation'&&t.id===quotation.id).length,1);
 }finally{await db.close();}
});

test('a revision is still refused when the newer BOQ is in use',async()=>{
 const db=await testDatabase();try{
  const c=db.pool,{owner,quotes,revise,save,close,quote}=await setup(c),source=quotes[0];
  const first=await revise(source.quotationId),newer=await save(first.draft_id);
  // A draft that is not a quotation revision keeps the old rule.
  const loose=randomUUID();
  await c.query("INSERT INTO survey_drafts(id,owner_id,inputs,base_revision_id,revision_reason,revision_origin) SELECT $1,$2,inputs,base_revision_id,'Loose draft',revision_origin FROM survey_drafts WHERE id=$3",[loose,owner,first.draft_id]);
  await assert.rejects(save(loose),/A newer BOQ revision exists/);
  // The newer BOQ belongs to another open revision.
  const other=randomUUID();
  await c.query("INSERT INTO quotation_revision_requests(id,source_quotation_id,origin,costing_change,reason,requested_by,created_by,request_key,draft_id) VALUES($1,$2,'Customer',true,'Second open revision','Customer',$3,$4,$5)",[other,source.quotationId,owner,randomUUID(),loose]);
  await assert.rejects(save(loose),/Another open revision/);
  // The newer BOQ has its own quotation.
  const quotation=await quote(source.quotationId,newer.id,first.id);
  await assert.rejects(save(loose),(e:any)=>e.status===409&&e.message.includes(quotation.number));
  assert.equal((await c.query('SELECT count(*)::int n FROM boq_revisions WHERE boq_id=$1',[newer.boq_id])).rows[0].n,2);
  await close(other);
 }finally{await db.close();}
});
