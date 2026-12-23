import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import type {Pool} from 'pg';
import {testDatabase} from './database.js';
import {sitesAwaitingQcUsage} from '../server/inventory/qc-usage-pending.js';
import {qcReviewedDispatchIds} from '../server/inventory/qc-dispatch-review.js';

// 23 December 2026: the Operations site list of a QC login passed the 10-second database limit, because this
// search read every DO again for each prepared site. Only the tables it reads are created here.
const schema=`
CREATE TABLE inventory_material_drafts(id uuid PRIMARY KEY);
CREATE TABLE inventory_material_draft_versions(draft_id uuid,version int,snapshot jsonb,PRIMARY KEY(draft_id,version));
CREATE TABLE inventory_material_dispatches(id uuid PRIMARY KEY,draft_id uuid,snapshot jsonb);
CREATE TABLE inventory_material_dispatch_lines(dispatch_id uuid,line_key uuid,quantity numeric(20,6),PRIMARY KEY(dispatch_id,line_key));
CREATE TABLE inventory_material_site_usage_versions(draft_id uuid,site_id uuid,version int,snapshot jsonb,PRIMARY KEY(draft_id,site_id,version));
CREATE TABLE inventory_retrospective_dispatches(dispatch_id uuid PRIMARY KEY);
CREATE TABLE inventory_signed_dispatch_pending(document_kind text,document_id uuid,PRIMARY KEY(document_kind,document_id));
CREATE TABLE inventory_signed_dispatch_postings(document_kind text,document_id uuid,PRIMARY KEY(document_kind,document_id));
CREATE TABLE inventory_historical_qc_issue_usage(site_id text,version int,snapshot jsonb);
CREATE TABLE inventory_reports(id uuid PRIMARY KEY);
CREATE TABLE inventory_report_versions(report_id uuid,version int,stage text,snapshot jsonb);
CREATE VIEW inventory_material_dispatches_active AS SELECT * FROM inventory_material_dispatches d WHERE coalesce(d.snapshot->>'cancelled','false')<>'true';
CREATE VIEW inventory_material_dispatch_lines_active AS SELECT l.* FROM inventory_material_dispatch_lines l JOIN inventory_material_dispatches_active d ON d.id=l.dispatch_id;`;

test('the QC worklist keeps its answers and reads the DOs once, however many sites are prepared',async()=>{
 const db=await testDatabase({skipMigrations:true});
 try{
  await db.pool.query(schema);
  const run=(sql:string,values:unknown[])=>db.pool.query(sql,values);
  async function prepare(boardId:string){
   const draft=randomUUID(),ipo=randomUUID(),key=randomUUID();
   const snapshot={kind:'variable',parent:false,sites:[{registeredSiteId:boardId,siteId:ipo}],lines:[{key,itemId:'CH-CBL-AC-16MM/4C-PK',description:'AC cable',unit:'m',out:'2',sites:[ipo]}]};
   await run('INSERT INTO inventory_material_drafts VALUES($1)',[draft]);
   await run('INSERT INTO inventory_material_draft_versions VALUES($1,1,$2)',[draft,snapshot]);
   return {boardId,draft,ipo,key};
  }
  type Prepared=Awaited<ReturnType<typeof prepare>>;
  async function dispatch(site:Prepared,options:{id?:string;link?:'direct'|'fixedDraftId'|'variableDraftId';cancelled?:boolean;signature?:'pending'|'posted'}={}){
   const id=options.id??randomUUID(),link=options.link??'direct';
   const snapshot={...(options.cancelled?{cancelled:true}:{}),...(link==='direct'?{}:{combinedPlan:{[link]:site.draft}})};
   await run('INSERT INTO inventory_material_dispatches VALUES($1,$2,$3)',[id,link==='direct'?site.draft:randomUUID(),snapshot]);
   await run('INSERT INTO inventory_material_dispatch_lines VALUES($1,$2,2)',[id,site.key]);
   if(options.signature)await run("INSERT INTO inventory_signed_dispatch_pending VALUES('dispatch',$1)",[id]);
   if(options.signature==='posted')await run("INSERT INTO inventory_signed_dispatch_postings VALUES('dispatch',$1)",[id]);
   return id;
  }
  const report=(site:Prepared,quantity:string)=>run('INSERT INTO inventory_material_site_usage_versions VALUES($1,$2,1,$3)',
   [site.draft,site.ipo,{state:'signed',qcDispatchQuantities:JSON.stringify([[site.key,quantity]]),lines:[{lineKey:site.key,used:'1'}]}]);

  const expected=new Set<string>(),sites:Prepared[]=[];
  const add=async(id:string,pending:boolean)=>{const site=await prepare(id);sites.push(site);if(pending)expected.add(id);return site;};
  await dispatch(await add('direct',true));
  await dispatch(await add('combined-fixed',true),{link:'fixedDraftId'});
  await dispatch(await add('combined-variable',true),{link:'variableDraftId'});
  await dispatch(await add('gate-copy-posted',true),{signature:'posted'});
  await dispatch(await add('gate-copy-missing',false),{signature:'pending'});
  await dispatch(await add('cancelled-do',false),{cancelled:true});
  await add('no-do',false);
  const retrospective=await dispatch(await add('retrospective',true),{signature:'pending'});
  await run('INSERT INTO inventory_retrospective_dispatches VALUES($1)',[retrospective]);
  // A DO reviewed for QC counts for its own site before the gate copy, and never for another site.
  const reviewedSite='registered-UBL:UPS:176/250',[own,shared]=qcReviewedDispatchIds(reviewedSite);
  await dispatch(await add(reviewedSite,true),{id:own,signature:'pending'});
  await dispatch(await add('other-site',false),{id:shared,signature:'pending'});
  // Two DOs of one site add up: 2 + 2 = 4.
  const complete=await add('two-dos-reported',false);await dispatch(complete);await dispatch(complete,{link:'variableDraftId'});await report(complete,'4');
  const outdated=await add('report-before-second-do',true);await dispatch(outdated);await dispatch(outdated);await report(outdated,'2');

  const asked:{sql:string;values:unknown[]}[]=[];
  const recording={query:(sql:string,values:unknown[])=>{asked.push({sql,values});return run(sql,values);}} as unknown as Pool;
  assert.deepEqual(await sitesAwaitingQcUsage(recording,sites.map(s=>({id:s.boardId,ipo:'CHP-TEST'}))),expected);

  // Counts the reads instead of timing them, so a slow or fast machine gives the same result.
  await run('ANALYZE',[]);
  const plan=(await run('EXPLAIN (ANALYZE, FORMAT JSON) '+asked[0].sql,asked[0].values)).rows[0]['QUERY PLAN'][0].Plan;
  const reads:number[]=[];
  const visit=(node:any)=>{if(node['Relation Name']==='inventory_material_dispatches')reads.push(node['Actual Loops']);for(const child of node.Plans??[])visit(child);};
  visit(plan);
  assert.deepEqual(reads,[1],'Every DO must be read once in total, not once for each prepared site.');
 }finally{await db.close();}
});
