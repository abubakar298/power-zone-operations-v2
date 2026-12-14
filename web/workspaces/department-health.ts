import {Decimal} from 'decimal.js';
import {bucketCounts,bucketMembers} from './bucket-counts.js';
import {bucketLabel,designBuckets,coordinationBuckets} from './project-routes.js';
import {boardBucket,boardCounts,stageNames,type Site} from '../pages/operations-board/types.js';
import {groupDispatchDocumentSites,type DispatchDocumentRow} from '../../shared/dispatch-document-status.js';

/** One department's open work, counted by the same helper its own page uses, so each number matches what staff see. */
export type DepartmentHealth={key:'coordination'|'design'|'operations'|'inventory'|'accounts';title:string;rows:{label:string;count:number}[];total:number};
type WorkflowList={records:any[];legacyTasks?:any[]};
const health=(key:DepartmentHealth['key'],title:string,rows:{label:string;count:number}[]):DepartmentHealth=>({key,title,rows,total:rows.reduce((n,r)=>n+r.count,0)});

/** Coordination sidebar buckets that hold open work (IPOs Shared and Cancelled Sites are history, not work). */
export function coordinationHealth(list:WorkflowList):DepartmentHealth{
 const counts=bucketCounts('coordination',list.records,list.legacyTasks??[]);
 return health('coordination','Project Coordination',coordinationBuckets.slice(0,6).map(b=>({label:bucketLabel(b),count:counts[b]??0})));
}

export function designHealth(list:WorkflowList):DepartmentHealth{
 const counts=bucketCounts('design',list.records,list.legacyTasks??[]);
 return health('design','Design',designBuckets.map(b=>({label:bucketLabel(b),count:counts[b]??0})));
}

/** Operations board stages before completion, as the board's own stage cards count them. */
export function operationsHealth(sites:Site[]):DepartmentHealth{
 const counts=boardCounts(sites);
 return health('operations','Operations',(['received','intimated','awaiting','delivered'] as const).map(stage=>({label:stageNames[stage],count:counts[stage]??0})));
}

type Purchase={lines:{due:string}[]};
/** Inventory dashboard buckets that need no Inventory-only planning data (Upcoming Projects is left to its own page). */
export function inventoryHealth(documents:DispatchDocumentRow[],toReceive:Purchase[]):DepartmentHealth{
 const sites=groupDispatchDocumentSites(documents);
 return health('inventory','Inventory',[
  {label:'Dispatched — Awaiting QC',count:sites.filter(s=>s.status==='awaiting').length},
  {label:'Material Returns & Reconciliation',count:sites.filter(s=>s.status==='ready').length},
  {label:'PRAs Received',count:toReceive.filter(r=>r.lines.some(l=>new Decimal(l.due).gt(0))).length},
 ]);
}

export function accountsHealth(queues:{invoicesToSubmit:number;paymentsToRecord:number}):DepartmentHealth{
 return health('accounts','Accounts',[{label:'Invoices to Submit',count:queues.invoicesToSubmit},{label:'Payments to Record',count:queues.paymentsToRecord}]);
}

/** One open job and how long it has gone without any change. */
export type StuckJob={key:string;department:string;step:string;site:string;customer:string;since:string;days:number};
const dayMs=86_400_000;
const openStages=['received','intimated','awaiting','delivered'] as const;

/** Open jobs from the same lists the department cards count, longest without a change first.
 * "Since" is the last saved change (project record, older task or Operations board version), not the day the step began. */
export function stuckLongest({coordination,design,operations}:{coordination?:WorkflowList;design?:WorkflowList;operations?:Site[]},now:number,limit=10):StuckJob[]{
 const jobs=new Map<string,StuckJob>();
 const add=(key:string,department:string,step:string,site:unknown,customer:unknown,since:unknown)=>{
  const at=typeof since==='string'?Date.parse(since):NaN;
  if(jobs.has(key)||!Number.isFinite(at))return;
  jobs.set(key,{key,department,step,site:String(site??'')||'Site not named',customer:String(customer??''),since:new Date(at).toISOString(),days:Math.max(0,Math.floor((now-at)/dayMs))});
 };
 const fromList=(department:'design'|'coordination',title:string,list:WorkflowList|undefined,buckets:string[])=>{
  if(!list)return;
  const members=bucketMembers(department,list.records,list.legacyTasks??[]);
  for(const bucket of buckets){
   for(const r of members[bucket]?.records??[])add('record:'+r.id,title,bucketLabel(bucket),r.site&&r.siteCode?`${r.site} · ${r.siteCode}`:r.site,r.customer,r.started_at??r.created_at);
   for(const t of members[bucket]?.legacy??[])add('task:'+t.id,title,bucketLabel(bucket),t.site||t.reference,t.customer,t.started_at??t.created_at);
  }
 };
 fromList('design','Design',design,designBuckets);
 fromList('coordination','Project Coordination',coordination,coordinationBuckets.slice(0,6));
 for(const site of operations??[]){const stage=boardBucket(site);if((openStages as readonly string[]).includes(stage))add('site:'+site.id,'Operations',stageNames[stage as typeof openStages[number]],site.ipo?`${site.name} · ${site.ipo}`:site.name,(site as {customer?:unknown}).customer,(site as {updatedAt?:unknown}).updatedAt);}
 return [...jobs.values()].sort((a,b)=>b.days-a.days||a.since.localeCompare(b.since)||a.site.localeCompare(b.site)).slice(0,limit);
}
