import test from 'node:test';
import assert from 'node:assert/strict';
import {accountsHealth,coordinationHealth,designHealth,inventoryHealth,operationsHealth,stuckLongest} from '../web/workspaces/department-health.js';
import {bucketCounts,bucketMembers} from '../web/workspaces/bucket-counts.js';
import {bucketLabel,coordinationBuckets,designBuckets} from '../web/workspaces/project-routes.js';
import {boardCounts,stageNames,type Site} from '../web/pages/operations-board/types.js';
import {groupDispatchDocumentSites,type DispatchDocumentRow} from '../shared/dispatch-document-status.js';

test('Coordination and Design cards use the sidebar bucket counts and names, without IPOs Shared or Cancelled Sites',()=>{
 const list={records:[{id:'1',stage:'survey_requested',data:{}},{id:'2',stage:'issued',data:{ipoShared:true}}],legacyTasks:[]};
 const coordination=coordinationHealth(list),counts=bucketCounts('coordination',list.records,[]);
 assert.deepEqual(coordination.rows,coordinationBuckets.slice(0,6).map(b=>({label:bucketLabel(b),count:counts[b]??0})));
 assert.ok(!coordination.rows.some(r=>/IPOs Shared|Cancelled/.test(r.label)));
 assert.equal(coordination.total,coordination.rows.reduce((n,r)=>n+r.count,0));
 const design=designHealth(list),designCounts=bucketCounts('design',list.records,[]);
 assert.deepEqual(design.rows,designBuckets.map(b=>({label:bucketLabel(b),count:designCounts[b]??0})));
});

test('Operations card counts open board stages the same way as the board',()=>{
 const sites=[{stage:'received'},{stage:'awaiting'},{stage:'awaiting'},{stage:'delivered'},{stage:'completed',completed:true},{stage:'awaiting',cancelled:true}] as unknown as Site[];
 const card=operationsHealth(sites),counts=boardCounts(sites);
 assert.deepEqual(card.rows.map(r=>r.label),[stageNames.received,stageNames.intimated,stageNames.awaiting,stageNames.delivered]);
 assert.deepEqual(card.rows.map(r=>r.count),[counts.received??0,counts.intimated??0,counts.awaiting??0,counts.delivered??0]);
 assert.equal(card.total,card.rows.reduce((n,r)=>n+r.count,0));
});

test('Inventory card uses the dashboard document grouping and counts only purchases with quantity still due',()=>{
 const documents:DispatchDocumentRow[]=[];
 const card=inventoryHealth(documents,[{lines:[{due:'0'}]},{lines:[{due:'0'},{due:'2.5'}]},{lines:[{due:'1'}]}]);
 const grouped=groupDispatchDocumentSites(documents);
 assert.deepEqual(card.rows,[
  {label:'Dispatched — Awaiting QC',count:grouped.filter(s=>s.status==='awaiting').length},
  {label:'Material Returns & Reconciliation',count:grouped.filter(s=>s.status==='ready').length},
  {label:'PRAs Received',count:2},
 ]);
});

test('Accounts card shows the My Workspace queue counts',()=>{
 const card=accountsHealth({invoicesToSubmit:4,paymentsToRecord:7});
 assert.deepEqual(card.rows,[{label:'Invoices to Submit',count:4},{label:'Payments to Record',count:7}]);
 assert.equal(card.total,11);
});

test('bucket members are exactly what the sidebar counts',()=>{
 const records=[{id:'a',stage:'survey_scheduled',designBucket:'Scheduled Surveys',data:{}},{id:'b',stage:'quotation',coordinationBucket:'Revisions Required',data:{}},{id:'c',stage:'issued',data:{ipoShared:true}}];
 const legacy=[{id:'t',kind:'Survey / BOQ',status:'Draft'}];
 for(const department of ['design','coordination'] as const){
  const counts=bucketCounts(department,records,legacy),members=bucketMembers(department,records,legacy);
  assert.deepEqual(Object.keys(members),Object.keys(counts));
  for(const [bucket,m] of Object.entries(members))assert.equal(m.records.length+m.legacy.length,counts[bucket],bucket);
 }
});

test('stuck list: open jobs only, longest without a change first, each job once',()=>{
 const now=Date.parse('2026-12-14T12:00:00Z'),ago=(days:number)=>new Date(now-days*86_400_000).toISOString();
 const scheduled={id:'r1',stage:'survey_scheduled',designBucket:'Scheduled Surveys',site:'Gulberg',siteCode:'UBL-1',customer:'UBL',started_at:ago(30),data:{}};
 const coordination={records:[scheduled,{id:'r2',stage:'quotation',coordinationBucket:'Revisions Required',site:'Clifton',siteCode:'MBL-2',customer:'MBL',started_at:ago(12),data:{}},{id:'r3',stage:'issued',site:'Shared',started_at:ago(90),data:{ipoShared:true}}],legacyTasks:[]};
 const design={records:[scheduled],legacyTasks:[]};
 const operations=[{id:'s1',ipo:'CHP-1',name:'DHA',stage:'awaiting',updatedAt:ago(20)},{id:'s2',ipo:'CHP-2',name:'Done',stage:'completed',completed:true,updatedAt:ago(200)},{id:'s3',ipo:'CHP-3',name:'Gone',stage:'awaiting',cancelled:true,updatedAt:ago(300)},{id:'s4',ipo:'CHP-4',name:'No date',stage:'received'}] as unknown as Site[];
 const list=stuckLongest({coordination,design,operations},now);
 assert.deepEqual(list.map(j=>[j.key,j.department,j.step,j.site,j.days]),[
  ['record:r1','Design',bucketLabel('Scheduled Surveys'),'Gulberg · UBL-1',30],
  ['site:s1','Operations',stageNames.awaiting,'DHA · CHP-1',20],
  ['record:r2','Project Coordination',bucketLabel('Revisions Required'),'Clifton · MBL-2',12],
 ]);
 assert.equal(stuckLongest({coordination,design,operations},now,2).length,2);
 assert.deepEqual(stuckLongest({},now),[]);
});
