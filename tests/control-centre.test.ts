import {test} from 'node:test';
import assert from 'node:assert/strict';
import {awaitingQuotationApproval,rememberCard,salesPipeline,takeCard} from '../web/workspaces/control-centre.js';

const task=(stage:string,status='',extra:Record<string,unknown>={})=>({stage,status,...extra});

test('Control Centre counts quotations awaiting approval with the Dashboard card rule',()=>{
 const tasks=[
  task('Quotation approval','Awaiting quotation approval'),
  task('Quotation approval','Awaiting quotation approval',{ipoRevision:true}),
  task('Quotation approval','Quotation changes requested'),
  task('Customer confirmation','Awaiting PO / sale confirmation'),
 ];
 assert.equal(awaitingQuotationApproval(tasks).length,1);
});

test('Control Centre sales pipeline keeps every coordination stage in business order, empty ones included',()=>{
 const tasks=[task('Survey & Costing Preparation'),task('Survey & Costing Preparation'),task('Customer confirmation'),task('Unknown stage')];
 const pipeline=salesPipeline(tasks);
 assert.deepEqual(pipeline.map(s=>s.label),['Survey & costing','Revision required','Quotation approval','Ready to send','With the customer','IPO approval','Handoff to Operations & Accounts']);
 assert.deepEqual(pipeline.map(s=>s.count),[2,0,0,0,1,0,0]);
 assert.equal(pipeline.find(s=>s.stage==='Quotation approval')?.owner,'You');
});

test('a card picked on the Control Centre opens once, and unknown values are ignored',()=>{
 const store=new Map<string,string>();
 const storage={getItem:(k:string)=>store.get(k)??null,setItem:(k:string,v:string)=>{store.set(k,v);},removeItem:(k:string)=>{store.delete(k);}};
 rememberCard('CLOSURES',storage);
 assert.equal(takeCard(storage),'CLOSURES');
 assert.equal(takeCard(storage),undefined);
 storage.setItem('pz:management-open-card','SOMETHING-ELSE');
 assert.equal(takeCard(storage),undefined);
 assert.equal(takeCard(undefined),undefined);
});
