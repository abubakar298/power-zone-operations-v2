import {Loader} from '../ui/Loader.js';
import {useEffect,useState,type ReactNode} from 'react';
import {Decimal} from 'decimal.js';
import {api,type Session} from '../api.js';
import {Button} from '../ui/Button.js';
import {FinancialValue} from '../ui/FinancialValue.js';
import {unallocatedInvoiceValue} from '../../server/accounts/billing-model.js';
import type {ManagementProgrammes,ProgrammeMetric} from '../../server/director/management-programmes.js';
import {useManagementReviews} from '../components/ManagementReviewQueues.js';
import {useIpoRevisionApprovals} from '../components/ManagementIpoRevisions.js';
import {useItemPriceApprovals} from '../components/ManagementItemPrices.js';
import {usePaymentReversalApprovals} from '../components/ManagementPaymentReversals.js';
import {awaitingQuotationApproval,salesPipeline,type ManagementCard} from '../workspaces/control-centre.js';
import {accountsHealth,coordinationHealth,designHealth,inventoryHealth,operationsHealth,stuckLongest,type DepartmentHealth} from '../workspaces/department-health.js';
import type {Board} from './operations-board/types.js';
import type {DispatchDocumentRow} from '../../shared/dispatch-document-status.js';

type Destination='receivables'|'project-tracking'|'purchase-approvals';
type Load<T>={data?:T;error:string};
const changeDate=new Intl.DateTimeFormat('en-GB',{day:'2-digit',month:'short',year:'numeric',timeZone:'Asia/Karachi'});
const bands=[['0-7','0–7 days'],['8-15','8–15 days'],['15+','Over 15 days'],['unknown','Date not recorded']] as const;
// Same total as the Receivables page: shared-stage balances counted once, plus each row's own pending amount.
const pendingTotal=(rows:any[])=>rows.reduce((n:Decimal,r:any)=>n.plus(r.pending??0),unallocatedInvoiceValue(rows,'pending'));

function useLoad<T>(path:string,refresh:number):Load<T>{
 const[state,setState]=useState<Load<T>>({error:''});
 useEffect(()=>{let live=true;setState(s=>({data:s.data,error:''}));api<T>(path).then(data=>{if(live)setState({data,error:''});}).catch(e=>{if(live)setState(s=>({data:s.data,error:e instanceof Error?e.message:'Could not load.'}));});return()=>{live=false;};},[path,refresh]);
 return state;
}

function Panel({title,caption,action,children}:{title:string;caption?:ReactNode;action?:ReactNode;children:ReactNode}){
 return <section className="pz-panel pz-stack control-centre-panel" aria-label={title}><header className="control-centre-panel-head"><div><h2>{title}</h2>{caption&&<p className="pz-caption">{caption}</p>}</div>{action}</header>{children}</section>;
}
const Status=({load,what}:{load:Load<unknown>;what:string})=>load.error?<p role="alert" className="form-error">{what} could not load: {load.error}{load.data?' Showing the last successful load.':''}</p>:!load.data?<Loader>Loading {what}…</Loader>:null;

/** Management's own home: decisions waiting, money, and where every project stands. Read-only; every
 * number comes from the same endpoint and rule as the screen its card opens. */
export function ControlCentre({session,purchaseWaiting,onOpenCard,onGo}:{session:Session;purchaseWaiting?:number;onOpenCard:(card:ManagementCard)=>void;onGo:(view:Destination)=>void}){
 const[refresh,setRefresh]=useState(0);
 const tasks=useLoad<{tasks:any[]}>('/coordinator?scope=team&includeTraining=false',refresh);
 const billing=useLoad<any>('/accounts-workspace/billing',refresh);
 const programmes=useLoad<ManagementProgrammes>('/accounts-workspace/programmes',refresh);
 const reviews=useManagementReviews(session.user.id);
 const ipoRevisions=useIpoRevisionApprovals(true);
 const itemPrices=useItemPriceApprovals(true);
 const paymentReversals=usePaymentReversalApprovals(true);
 const decisions:[ManagementCard|'purchase-approvals',string,number|undefined,string][]=[
  ['QUOTATIONS','Quotations',tasks.data?awaitingQuotationApproval(tasks.data.tasks).length:undefined,'Awaiting your approval'],
  ['IPO-REVISIONS','IPO revisions',ipoRevisions.rows?.length,'Revised quotation and IPO'],
  ['ITEM-PRICES','Item prices',itemPrices.rows?.length,'Buying prices to approve'],
  ['PAYMENT-REVERSALS','Payment reversals',paymentReversals.rows?.length,'Payments recorded by mistake'],
  ['TECHNICAL','Technical reviews',reviews.technical?reviews.technical.packages.length+reviews.technical.boqs.length:undefined,'Survey reports and BOQs'],
  ['CLOSURES','Jobs awaiting closure',reviews.closures?.length,'Accounts costing submitted'],
  ...(purchaseWaiting===undefined?[]:[['purchase-approvals','Purchase approvals',purchaseWaiting,'Procurement requests'] as ['purchase-approvals',string,number,string]]),
 ];
 const waiting=decisions.reduce((n,d)=>n+(d[2]??0),0),decisionsLoaded=decisions.every(d=>d[2]!==undefined);
 const decisionErrors=[tasks.error&&`Quotations: ${tasks.error}`,ipoRevisions.error&&`IPO revisions: ${ipoRevisions.error}`,itemPrices.error&&`Item prices: ${itemPrices.error}`,paymentReversals.error&&`Payment reversals: ${paymentReversals.error}`,reviews.technicalError&&`Technical reviews: ${reviews.technicalError}`,reviews.closureError&&`Closures: ${reviews.closureError}`].filter(Boolean);
 const pipeline=tasks.data?salesPipeline(tasks.data.tasks):undefined;
 const coordination=useLoad<{records:any[];legacyTasks?:any[]}>('/project-workflow?department=coordination&scope=team',refresh);
 const design=useLoad<{records:any[];legacyTasks?:any[]}>('/project-workflow?department=design&scope=team',refresh);
 const operations=useLoad<Board>('/operations-board/sites',refresh);
 const dispatches=useLoad<{rows:DispatchDocumentRow[]}>('/material-dispatches/document-status',refresh);
 const store=useLoad<{toReceive:{lines:{due:string}[]}[]}>('/procurement/store',refresh);
 const accounts=useLoad<{invoicesToSubmit:number;paymentsToRecord:number}>('/accounts-workspace/work-queues',refresh);
 const stuckReady=!!(coordination.data&&design.data&&operations.data);
 const stuck=stuckReady?stuckLongest({coordination:coordination.data,design:design.data,operations:operations.data?.sites},Date.now()):undefined;
 const stuckErrors=[coordination.error&&`Project Coordination: ${coordination.error}`,design.error&&`Design: ${design.error}`,operations.error&&`Operations: ${operations.error}`].filter(Boolean);
 const departments:[string,DepartmentHealth|undefined,string][]=[
  ['Project Coordination',coordination.data&&coordinationHealth(coordination.data),coordination.error],
  ['Design',design.data&&designHealth(design.data),design.error],
  ['Operations',operations.data&&operationsHealth(operations.data.sites),operations.error],
  ['Inventory',dispatches.data&&store.data?inventoryHealth(dispatches.data.rows,store.data.toReceive):undefined,dispatches.error||store.error],
  ['Accounts',accounts.data&&accountsHealth(accounts.data),accounts.error],
 ];
 return <div className="control-centre pz-stack">
  <div className="control-centre-intro"><p className="pz-caption">Live figures from the portal. Open any card to act on it.</p><Button variant="neutral" onClick={()=>{setRefresh(n=>n+1);reviews.reload();ipoRevisions.reload();itemPrices.reload();paymentReversals.reload();}}>Refresh</Button></div>

  <Panel title="Needs your decision" caption={decisionsLoaded?`${waiting} waiting for you`:'Counting…'}>
   <div className="stage-grid workspace-buckets control-centre-decisions">{decisions.map(([key,label,count,caption])=><button type="button" key={key} className="stage-card" onClick={()=>key==='purchase-approvals'?onGo('purchase-approvals'):onOpenCard(key)}><span>{label}</span><strong>{count??'—'}</strong><small>{caption}</small></button>)}</div>
   {decisionErrors.map(e=><p key={e} role="alert" className="form-error">{e}</p>)}
  </Panel>

  <Panel title="Departments · open work" caption="Work waiting in each department, counted the same way as that department's own page.">
   <div className="control-centre-departments">{departments.map(([title,h,error])=><article key={title} className="control-centre-dept" aria-label={title}>
    <header><h3>{title}</h3><strong>{h?h.total:'—'}</strong></header>
    {h?<dl>{h.rows.map(r=><div key={r.label}><dt>{r.label}</dt><dd>{r.count}</dd></div>)}</dl>:error?<p role="alert" className="form-error">Could not load: {error}</p>:<Loader/>}
   </article>)}</div>
  </Panel>

  <Panel title="Stuck the longest" caption="Open jobs in Coordination, Design and Operations with no saved change for the longest time. The date is the last change, not the day the step began.">
   {stuckErrors.map(e=><p key={e} role="alert" className="form-error">{e}</p>)}
   {!stuck&&!stuckErrors.length&&<Loader>Loading open jobs…</Loader>}
   {stuck&&<div className="pz-table-scroll"><table className="master-table control-centre-table"><thead><tr><th>SR#</th><th>Site</th><th>Department</th><th>Waiting at</th><th>Last change</th><th className="control-centre-num">Days without change</th></tr></thead><tbody>
    {stuck.map((j,n)=><tr key={j.key}><td>{n+1}</td><td><strong>{j.site}</strong>{j.customer&&<small>{j.customer}</small>}</td><td>{j.department}</td><td>{j.step}</td><td>{changeDate.format(new Date(j.since))}</td><td className={'control-centre-num'+(j.days>=15?' control-centre-late':'')}>{j.days}</td></tr>)}
    {!stuck.length&&<tr><td colSpan={6}>No open jobs.</td></tr>}
   </tbody></table></div>}
  </Panel>

  <Panel title="Money · customer receivables" caption={billing.data?<>PKR · as of {billing.data.asOf}. Original invoice totals are only partly loaded, so these are the amounts recorded so far.</>:'PKR'} action={<Button variant="neutral" onClick={()=>onGo('receivables')}>Open Receivables</Button>}>
   <Status load={billing} what="Receivables"/>
   {billing.data&&<Money data={billing.data}/>}
  </Panel>

  <Panel title="Sales pipeline" caption="Quotations and orders still in Coordination, by step." >
   <Status load={tasks} what="The sales pipeline"/>
   {pipeline&&<div className="stage-grid workspace-buckets control-centre-pipeline">{pipeline.map(s=><div key={s.stage} className="stage-card control-centre-step"><span>{s.label}</span><strong>{s.count}</strong><small>{s.owner}</small></div>)}</div>}
  </Panel>

  <Panel title="Bank programmes · after the sale" caption={programmes.data?`Orders, delivery, installation and billing per programme · source ${programmes.data.sourceDate}`:'Orders, delivery, installation and billing per programme'} action={<Button variant="neutral" onClick={()=>onGo('project-tracking')}>Open Project Tracking</Button>}>
   <Status load={programmes} what="Project tracking"/>
   {programmes.data&&<Programmes data={programmes.data}/>}
  </Panel>
 </div>;
}

function Money({data}:{data:any}){
 const customers:any[]=data.customers??[];
 const total=(key:string)=>customers.reduce((n:Decimal,c:any)=>n.plus(c[key]??0),new Decimal(0));
 const aged=(data.rows??[]).filter((r:any)=>r.submission==='Submitted');
 const ageing=bands.map(([id,label])=>({id,label,amount:pendingTotal(aged.filter((r:any)=>r.band===id))})).filter(b=>b.id!=='unknown'||b.amount.gt(0));
 const minimum=customers.some(c=>c.minimum);
 return <>
  <dl className="control-centre-figures">
   <div><dt>Submitted · payment pending</dt><dd><FinancialValue places={0} value={pendingTotal(aged).toFixed(2)}/></dd></div>
   <div><dt>Submission unconfirmed</dt><dd><FinancialValue places={0} value={total('awaitingSubmission').toFixed(2)}/></dd></div>
   <div><dt>Invoiced to date</dt><dd>{minimum?'≥ ':''}<FinancialValue places={0} value={total('invoiced').toFixed(2)}/></dd></div>
   {ageing.map(b=><div key={b.id} className={b.id==='15+'?'control-centre-overdue':undefined}><dt>Pending · {b.label}</dt><dd><FinancialValue places={0} value={b.amount.toFixed(2)}/></dd></div>)}
  </dl>
  <div className="pz-table-scroll"><table className="master-table control-centre-table"><thead><tr><th>SR#</th><th>Customer</th><th className="control-centre-num">Submitted · payment pending</th><th className="control-centre-num">Submission unconfirmed</th><th className="control-centre-num">Invoiced to date</th></tr></thead><tbody>
   {customers.map((c,n)=><tr key={c.customer}><td>{n+1}</td><td><strong>{c.customer}</strong><small>{c.count} invoice &amp; milestone records</small></td><td className="control-centre-num"><FinancialValue places={0} value={c.submittedPending}/></td><td className="control-centre-num"><FinancialValue places={0} value={c.awaitingSubmission}/></td><td className="control-centre-num">{c.minimum?'≥ ':''}<FinancialValue places={0} value={c.invoiced}/></td></tr>)}
   {!customers.length&&<tr><td colSpan={5}>No customer balances recorded yet.</td></tr>}
  </tbody></table></div>
 </>;
}

const sites=(m:ProgrammeMetric|undefined)=>m?.sites??0;
function Programmes({data}:{data:ManagementProgrammes}){
 const rows=data.programmes;
 const sum=(pick:(p:ManagementProgrammes['programmes'][number])=>number)=>rows.reduce((n,p)=>n+pick(p),0);
 const cols:[string,(p:ManagementProgrammes['programmes'][number])=>number][]=[
  ['Orders issued',p=>p.orders.issued],['Pending delivery',p=>sites(p.summary.pendingDelivery)],['Installation pending',p=>sites(p.summary.installationPending)],['Installed',p=>sites(p.summary.installed)],['Invoice to submit',p=>sites(p.summary.invoicePending)],['Payment pending',p=>sites(p.summary.paymentPending)]];
 return <>
  <dl className="control-centre-figures">{cols.map(([label,pick])=><div key={label}><dt>{label}</dt><dd>{sum(pick)}</dd></div>)}</dl>
  <div className="pz-table-scroll"><table className="master-table control-centre-table"><thead><tr><th>SR#</th><th>Programme</th>{cols.map(([label])=><th key={label} className="control-centre-num">{label}</th>)}</tr></thead><tbody>
   {rows.map((p,n)=><tr key={p.key}><td>{n+1}</td><td><strong>{p.label}</strong><small>Target {p.orders.target} orders</small></td>{cols.map(([label,pick])=><td key={label} className="control-centre-num">{pick(p)}</td>)}</tr>)}
   {!rows.length&&<tr><td colSpan={cols.length+2}>No bank programmes recorded.</td></tr>}
  </tbody>{rows.length>1&&<tfoot><tr><td></td><th scope="row">All programmes</th>{cols.map(([label,pick])=><td key={label} className="control-centre-num"><strong>{sum(pick)}</strong></td>)}</tr></tfoot>}</table></div>
  {data.issues.length>0&&<details><summary>{data.issues.length} data notes from Project Tracking</summary>{data.issues.map(i=><p key={i} className="pz-caption">{i}</p>)}</details>}
 </>;
}
