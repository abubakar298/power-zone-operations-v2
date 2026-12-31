import {Loader} from '../ui/Loader.js';
import {recentFirst} from '../../shared/recent-records.js';
import {useIpoRevisionApprovals,IpoRevisionBucket,IpoRevisionQueue} from './ManagementIpoRevisions.js';
import {useItemPriceApprovals,ItemPriceBucket,ItemPriceQueue} from './ManagementItemPrices.js';
import {usePaymentReversalApprovals,PaymentReversalBucket,PaymentReversalQueue} from './ManagementPaymentReversals.js';
import './quotation-price.css';
import {PagedTableBody} from '../ui/PagedTableBody.js';
import {lazy,Suspense} from 'react';
import {useManagementReviews,ManagementReviewBuckets,ManagementClosureQueue,ManagementTechnicalQueue} from './ManagementReviewQueues.js';
const ClosureReview=lazy(()=>import('../pages/AccountsWorkspace.js').then(m=>({default:m.AccountsWorkspace})));
import {useEffect,useState} from 'react';
import {usePageChoice} from '../navigation/page-steps.js';
import {takeCard} from '../workspaces/control-centre.js';
import {api,type Session} from '../api.js';
import {Button} from '../ui/Button.js';
import {StatusBadge} from '../ui/StatusBadge.js';
import {ManagementApprovals} from './ManagementApprovals.js';
import {useManagementSolar,ManagementSolarBucket,ManagementSolarDetails} from './ManagementSolarDashboard.js';
import {dashboardCheckDue,dashboardRefreshIntervalMs,dashboardReturnGapMs} from '../workspaces/dashboard-refresh.js';
import {SearchInput} from '../ui/SearchInput.js';

type Row={key:string;customer:string;program:string;variant:string;section:string;orderNumber:string;sourceOrderLabel:string;site:string;siteCode:string;customerPo:string;poReceived:string;delivery:string;installation:string;accountsDelivery?:string;accountsInstallation?:string;accountsReferences:string[];invoiceReferences:string[];accountSourceRows:number[];sourceRow:number;sourceSheet:string;sourceUrl:string;accountsUrl:string;mappingStatus:string;flags:string[];cancelled:boolean;transferred:boolean;active:boolean;delivered:boolean;installed:boolean;remarks:string;suggestedAccounts:{order:string;site:string;invoice:string;row:number}[]};
type Received={rows:Row[];sourceDate:string;unallocatedAccounts:{customer:string;program:string;order:string;site:string;invoice:string;row:number}[]};
const groups=[{key:'UBL-6-10',customer:'UBL',variant:'6-10',label:'UBL UPS'},{key:'MBL-6-5',customer:'MBL',variant:'6-5',label:'Meezan UPS · 6 + 5'},{key:'MBL-6-10',customer:'MBL',variant:'6-10',label:'Meezan UPS · 6 + 10'}];
export function ManagementDashboard({session,onOpen,onOpenUps,onOpenSolar}:{session:Session;onOpen:(task:any)=>void;onOpenUps:()=>void;onOpenSolar:()=>void}){
 // A card picked on the Control Centre opens once here.
 const [opening]=useState(()=>takeCard());
 const [data,setData]=useState<Received>(),[error,setError]=useState(''),[selected,setSelected]=useState<string>(opening&&opening!=='QUOTATIONS'?opening:''),[filter,setFilter]=usePageChoice('poFilter',null,'active'),[search,setSearch]=useState('');
 // Background check every 2 minutes, never from a hidden tab; returning to the tab refreshes when the last check is a minute old.
 useEffect(()=>{let active=true,generation=0,inFlight=false,lastStartedAt:number|undefined;const load=async(minGapMs:number)=>{if(!dashboardCheckDue({hidden:document.visibilityState==='hidden',inFlight,lastStartedAt,now:Date.now(),minGapMs}))return;inFlight=true;lastStartedAt=Date.now();const n=++generation;try{const next=await api<Received>('/director/received-pos');if(active&&n===generation){setData(next);setError('');}}catch(e){if(active&&n===generation)setError((e as Error).message);}finally{inFlight=false;}};const returned=()=>void load(dashboardReturnGapMs);const reset=()=>{setSelected('');setFilter('active',true);setSearch('');void load(0);};void load(0);window.addEventListener('focus',returned);document.addEventListener('visibilitychange',returned);window.addEventListener('pz:workspace-open',reset);const timer=setInterval(returned,dashboardRefreshIntervalMs);return()=>{active=false;clearInterval(timer);window.removeEventListener('focus',returned);document.removeEventListener('visibilitychange',returned);window.removeEventListener('pz:workspace-open',reset);};},[session.user.id]);
 const solar=useManagementSolar(session.user.id);
 const reviews=useManagementReviews(session.user.id);
 const ipoRevisions=useIpoRevisionApprovals(true);
 const itemPrices=useItemPriceApprovals(true);
 const paymentReversals=usePaymentReversalApprovals(true);
 const [closureJob,setClosureJob]=useState<string>();
 useEffect(()=>{const reset=()=>setClosureJob(undefined);window.addEventListener('pz:workspace-open',reset);return()=>window.removeEventListener('pz:workspace-open',reset);},[]);
 const group=groups.find(g=>g.key===selected);
 const all=(data?.rows??[]).filter(r=>r.customer===group?.customer&&r.variant===group?.variant);
 const pending=(r:Row)=>r.active&&!r.delivered;
 const review=(r:Row)=>r.mappingStatus==='Mapping review required'||r.flags.some(f=>!f.startsWith('Transferred'));
 const filters=[['active','Active POs',(r:Row)=>r.active],['pending','Pending delivery',pending],['installed','Installed',(r:Row)=>r.active&&r.installed],['review','Mapping / status flags',review],['cancelled','Cancelled',(r:Row)=>r.cancelled],['transferred','Transferred',(r:Row)=>r.transferred],['all','All history',()=>true]] as const;
 const rows=all.filter(r=>(filters.find(f=>f[0]===filter)?.[2](r)??true)&&[r.site,r.siteCode,r.program,r.orderNumber,r.customerPo,...r.accountsReferences,...r.invoiceReferences].join(' ').toLowerCase().includes(search.trim().toLowerCase()));
 if(closureJob)return <Suspense fallback={<Loader>Opening submitted closure…</Loader>}><ClosureReview key={closureJob} session={session} initialJobKey={closureJob} managementReview onBack={()=>{setClosureJob(undefined);reviews.reload();}} onDecision={reviews.reload}/></Suspense>;
 return <ManagementApprovals session={session} onOpen={onOpen} initialExpanded={opening==='QUOTATIONS'} additionalBuckets={<><ManagementReviewBuckets data={reviews} selected={selected} onSelect={key=>setSelected(selected===key?'':key)}/><IpoRevisionBucket count={ipoRevisions.rows?.length} selected={selected==='IPO-REVISIONS'} onSelect={()=>{setSelected(selected==='IPO-REVISIONS'?'':'IPO-REVISIONS');ipoRevisions.reload();}}/><ItemPriceBucket count={itemPrices.rows?.length} selected={selected==='ITEM-PRICES'} onSelect={()=>{setSelected(selected==='ITEM-PRICES'?'':'ITEM-PRICES');itemPrices.reload();}}/><PaymentReversalBucket count={paymentReversals.rows?.length} selected={selected==='PAYMENT-REVERSALS'} onSelect={()=>{setSelected(selected==='PAYMENT-REVERSALS'?'':'PAYMENT-REVERSALS');paymentReversals.reload();}}/><ManagementSolarBucket rows={solar.rows} expanded={selected==='UBL-SOLAR'} onClick={()=>{setSelected(selected==='UBL-SOLAR'?'':'UBL-SOLAR');setFilter('active');setSearch('');}}/>{groups.map(g=>{const scoped=(data?.rows??[]).filter(r=>r.customer===g.customer&&r.variant===g.variant),received=scoped.filter(r=>!r.transferred),installed=scoped.filter(r=>r.active&&r.installed).length;return <button type="button" key={g.key} className={`stage-card${selected===g.key?' selected':''}`} aria-expanded={selected===g.key} aria-controls="management-received-pos" onClick={()=>{setSelected(selected===g.key?'':g.key);setFilter('active');setSearch('');}}><span>{g.label}</span><strong>{data?received.length:'—'}</strong><small>{data?`IPOs received · ${installed} sites installed`:'Loading received POs…'}</small>{data&&<small>{scoped.filter(pending).length} pending delivery · {scoped.filter(review).length} flagged{scoped.some(r=>r.cancelled)?` · ${scoped.filter(r=>r.cancelled).length} cancelled`:''}</small>}</button>;})}</>}>
  {selected==='CLOSURES'&&<ManagementClosureQueue rows={reviews.closures} error={reviews.closureError} onOpen={setClosureJob}/>}
  {selected==='TECHNICAL'&&<ManagementTechnicalQueue data={reviews.technical} error={reviews.technicalError} session={session} onOpen={onOpen} onDecided={reviews.reload}/>}{selected==='IPO-REVISIONS'&&<IpoRevisionQueue session={session} rows={ipoRevisions.rows} error={ipoRevisions.error} onDecided={ipoRevisions.reload}/>}{selected==='ITEM-PRICES'&&<ItemPriceQueue session={session} rows={itemPrices.rows} error={itemPrices.error} onDecided={itemPrices.reload}/>}{selected==='PAYMENT-REVERSALS'&&<PaymentReversalQueue session={session} rows={paymentReversals.rows} error={paymentReversals.error} onDecided={paymentReversals.reload}/>}
  {selected!=='CLOSURES'&&reviews.closureError&&<p role="alert" className="form-error">Job closure queue could not refresh: {reviews.closureError}</p>}
  {selected!=='TECHNICAL'&&reviews.technicalError&&<p role="alert" className="form-error">Technical review queue could not refresh: {reviews.technicalError}</p>}
  {selected!=='UBL-SOLAR'&&solar.error&&<p className="form-error" role="alert">UBL Solar could not refresh: {solar.error}</p>}
  {selected==='UBL-SOLAR'&&<ManagementSolarDetails rows={solar.rows} error={solar.error} onOpen={onOpenSolar}/>}
  {selected!=='UBL-SOLAR'&&error&&<p className="form-error" role="alert">Received PO register could not refresh: {error}{data?' Showing the last successful refresh.':''}</p>}
  {group&&<section id="management-received-pos" className="pz-stack" aria-label={`${group.label} received POs`}>
   <h2>{group.label} · POs received</h2>
   <p className="pz-caption">Atif’s IPO order number and Accounts’ invoicing reference are separate. Different numbers are expected; identity conflicts stay flagged. This bulk register is visible to Management only and has not been sent to IPOs Shared.</p>
   <div className="pz-action-row">{filters.map(([value,label,test])=><Button key={value} variant={filter===value?'secondary':'neutral'} aria-pressed={filter===value} onClick={()=>setFilter(value)}>{label} ({all.filter(test).length})</Button>)}{group.customer==='UBL'&&<Button variant="secondary" onClick={onOpenUps}>Open existing UBL UPS costing</Button>}</div>
   <label className="pz-field">Search received POs<SearchInput type="search" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Site, branch, IPO order, customer PO or invoice"/></label>
   <p className="pz-caption" role="status">{rows.length} orders shown · source checked {data?.sourceDate}. Transferred orders are retained in history and excluded from received totals. Cancelled orders are shown separately.</p>
   <div className="pz-table-scroll"><table className="master-table"><thead><tr><th>Site / branch</th><th>IPO · Atif’s order</th><th>Customer PO</th><th>Accounts’ reference · invoice</th><th>Delivery / installation</th><th>Mapping / evidence</th></tr></thead><PagedTableBody label="sites and documents">
    {recentFirst(rows).map(r=><tr key={r.key}><td><strong>{r.site}</strong>{r.siteCode&&<><br/>{r.siteCode}</>}<p className="pz-caption">{r.section}</p></td><td>{r.program}<br/><strong>{r.orderNumber}</strong></td><td>{r.customerPo||'Not recorded in Atif’s sheet'}<p className="pz-caption">PO received: {r.poReceived||'Date not recorded'}</p></td><td>{r.accountsReferences.join('; ')||(r.mappingStatus==='Mapping review required'?'Link held for review':'Not recorded yet')}<p className="pz-caption">{r.invoiceReferences.join('; ')}</p></td><td><StatusBadge tone={r.cancelled?'warning':r.transferred?'pending':r.installed?'success':'pending'}>{r.cancelled?'Cancelled':r.transferred?'Transferred':r.installed?'Installed':r.delivered?'Delivered · installation pending':'Pending delivery'}</StatusBadge><p className="pz-caption">Atif: {r.delivery||'No delivery date'} / {r.installation||'No installation date'}{r.accountsDelivery&&<><br/>Accounts: {r.accountsDelivery} / {r.accountsInstallation}</>}</p></td><td><StatusBadge tone={review(r)?'warning':undefined}>{r.mappingStatus}</StatusBadge>{r.flags.map(f=><p className="pz-caption" key={f}>{f}</p>)}<details><summary>Source details</summary><p><a href={r.sourceUrl} target="_blank" rel="noreferrer">Atif: {r.sourceSheet}, row {r.sourceRow}</a></p>{r.accountSourceRows.length>0&&<p><a href={r.accountsUrl} target="_blank" rel="noreferrer">Accounts source, rows {r.accountSourceRows.join(', ')}</a></p>}{r.suggestedAccounts.map(a=><p key={`${a.row}:${a.order}`}>Pending candidate: {a.order} · {a.site} · {a.invoice} (Accounts row {a.row})</p>)}{r.remarks&&<p>{r.remarks}</p>}</details></td></tr>)}
    {!rows.length&&<tr><td colSpan={6}>No orders match this selection.</td></tr>}
   </PagedTableBody></table></div>
   {data&&<details><summary>Unlinked Accounts references ({data.unallocatedAccounts.filter(a=>a.customer===group.customer&&all.some(r=>r.program===a.program)).length})</summary><p className="pz-caption">Preserved as invoice references, without creating another PO or moving costing and payments.</p>{data.unallocatedAccounts.filter(a=>a.customer===group.customer&&all.some(r=>r.program===a.program)).map(a=><p key={`${a.customer}:${a.row}`}>{a.program} · {a.order} · {a.site} · {a.invoice} (Accounts row {a.row})</p>)}</details>}
  </section>}
 </ManagementApprovals>;
}
