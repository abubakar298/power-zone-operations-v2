import test from 'node:test';
import assert from 'node:assert/strict';
import {accountsHealth,coordinationHealth,designHealth,inventoryHealth,operationsHealth} from '../web/workspaces/department-health.js';
import {bucketCounts} from '../web/workspaces/bucket-counts.js';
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
