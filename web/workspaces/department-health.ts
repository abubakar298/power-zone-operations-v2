import {Decimal} from 'decimal.js';
import {bucketCounts} from './bucket-counts.js';
import {bucketLabel,designBuckets,coordinationBuckets} from './project-routes.js';
import {boardCounts,stageNames,type Site} from '../pages/operations-board/types.js';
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
