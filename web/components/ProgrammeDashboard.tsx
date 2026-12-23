import {Loader} from '../ui/Loader.js';
import {recentFirst} from '../../shared/recent-records.js';
import {PagedTableBody} from '../ui/PagedTableBody.js';
import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {api} from '../api.js';
import {programmeNavigation,programmeNavigationHash} from '../../shared/programme-navigation.js';
import {extraOrderLabel} from '../../shared/extra-programme-orders.js';
import {Button} from '../ui/Button.js';
import {FinancialValue} from '../ui/FinancialValue.js';
import {StatusBadge} from '../ui/StatusBadge.js';
import './programme-dashboard.css';

import type {ManagementProgrammes,ProgrammeRow as ProgrammeRowModel,ProgrammeMetric,ManagementProgramme} from '../../server/director/management-programmes.js';
import {SearchInput} from '../ui/SearchInput.js';
export type ProgrammeRow=ProgrammeRowModel;
type Metric=ProgrammeMetric;
type Summary=ManagementProgramme['summary'];
type Dashboard=ManagementProgrammes;
const options=[['ubl-solar-70','UBL Solar 70'],['ubl-ups-250','UBL UPS 250'],['mbl-ups-80','MBL UPS 80'],['mbl-ups-20','MBL UPS 20'],['mbl-ups-60','MBL UPS 60'],['all-ups','Combined all UPS']] as const;
const buckets=[['active','Active POs received'],['installed','Installed sites'],['pendingDelivery','Delivery outstanding'],['installationPending','Delivered · installation pending'],['invoicePending','Installed · invoice submission pending'],['paymentPending','Invoiced · payment pending']] as const;
const navigation=()=>programmeNavigation(location.hash,options.map(([key])=>key));
type Selection={key:string;label:string;metric:Metric};
function Amount({metric}:{metric:Metric}){return <><span className="programme-amount">{metric.amount===null?'Amount pending':<>{metric.missingSites>0?'Known PKR ':'PKR '}<FinancialValue places={0} value={metric.amount}/></>}</span>{metric.missingSites>0&&<small>{metric.missingSites} {metric.missingSites===1?'site amount':'site amounts'} pending</small>}</>;}
function AmountOnly({value}:{value:string|null|undefined}){return value==null?<span>Amount pending</span>:<>PKR <FinancialValue places={0} value={value}/></>;}
function status(row:ProgrammeRow){return row.cancelled?'Cancelled':row.transferred?'Transferred':row.installed?'Installed':row.delivered?'Delivered · installation pending':row.partialDelivery?'Part delivered':'Awaiting delivery';}

/** The target, the running count of every order received and the valid orders are different numbers, so they
 * are shown side by side (never as a fraction such as 257/250). Cancelled orders stay counted. */
export function OrderCounts({orders}:{orders:ManagementProgramme['orders']}){
 const items:[string,number][]=[['Target sites',orders.target],['Orders issued',orders.issued],['Cancelled',orders.cancelled],...(orders.transferred?[['Transferred',orders.transferred] as [string,number]]:[]),['Valid orders',orders.valid],['Completed',orders.completed],['Pending',orders.pending],['Remaining sites',orders.remaining],...(orders.extra?[[`Extra orders (${orders.target}+)`,orders.extra] as [string,number]]:[])];
 return <dl className="programme-orders" aria-label="Order count">{items.map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}

/** Read-only programme projection. All counts, financial rules and bucket membership are server-owned. */
export function ProgrammeDashboard({userId,onOpenSite,endpoint='/director/programmes',title='Bank programmes'}:{userId:string;endpoint?:string;title?:string;onOpenSite?:(row:ProgrammeRow)=>void}){
 const [data,setData]=useState<Dashboard>(),[loading,setLoading]=useState(true),[error,setError]=useState(''),[programmeKey,setProgrammeKey]=useState(()=>navigation().programme),[selectionKey,setSelectionKey]=useState(()=>navigation().bucket),[search,setSearch]=useState(()=>navigation().search);
 const generation=useRef(0),mounted=useRef(false),lastLoaded=useRef(0);
 const load=useCallback(async()=>{const current=++generation.current;setLoading(true);try{const next=await api<Dashboard>(endpoint);if(mounted.current&&current===generation.current){setData(next);setError('');lastLoaded.current=Date.now();}}catch(e){if(mounted.current&&current===generation.current)setError((e as Error).message);}finally{if(mounted.current&&current===generation.current)setLoading(false);}},[endpoint]);
 useEffect(()=>{mounted.current=true;setData(undefined);const initial=navigation();setProgrammeKey(initial.programme);setSearch(initial.search);setSelectionKey(initial.bucket);void load();const focus=()=>{if(Date.now()-lastLoaded.current>30000)void load();};window.addEventListener('focus',focus);return()=>{mounted.current=false;generation.current++;window.removeEventListener('focus',focus);};},[userId,load]);
 const programme=data?.programmes.find(p=>p.key===programmeKey);
 const selections=useMemo(()=>{if(!programme)return [];const list:Selection[]=buckets.map(([key,label])=>({key,label,metric:programme.summary[key]}));if(programme.milestones)for(const [phase,milestone] of Object.entries(programme.milestones))for(const [key,label] of [['submitted','Invoice submitted'],['received','Payment received'],['pending','Payment pending'],['toSubmit','Invoice submission pending'],['future',phase==='advance'?'Yet to deliver':'Yet to complete']] as const)list.push({key:phase+':'+key,label:(phase==='advance'?'Delivery milestone':'Completion milestone')+' · '+label,metric:milestone[key]});return list;},[programme]);
 const selection=selections.find(s=>s.key===selectionKey)??selections[0];
 const rows=useMemo(()=>{if(!programme||!selection)return [];const included=new Set(selection.metric.siteKeys),term=search.trim().toLowerCase();return programme.rows.filter(r=>included.has(r.key)&&(!term||[r.ipo,r.orderNumber,r.site,r.siteCode,r.po,...r.invoiceReferences,...r.accountsReferences].join(' ').toLowerCase().includes(term)));},[programme,selection,search]);
 function remember(programme:string,bucket:string,term:string,step=false){const next=location.pathname+location.search+programmeNavigationHash(location.hash,{programme,bucket,search:term});if(step)history.pushState({...(history.state??{})},'',next);else history.replaceState(null,'',next);}
 // Each bucket or milestone card chosen is a Back step; programme and search changes are not.
 function choose(key:string){if(key===selectionKey)return;setSelectionKey(key);remember(programmeKey,key,search,true);}
 useEffect(()=>{const restore=()=>{const state=navigation();setProgrammeKey(state.programme);setSelectionKey(state.bucket);setSearch(state.search);};window.addEventListener('popstate',restore);window.addEventListener('hashchange',restore);return()=>{window.removeEventListener('popstate',restore);window.removeEventListener('hashchange',restore);};},[]);
 const cardNote=(key:string)=>{
  if(!programme)return null;const metric=programme.summary[key as keyof Summary];
  if(key==='active'&&!programme.key.startsWith('mbl-')&&programme.summary.advanceReceived.knownSites>0)return <><AmountOnly value={programme.summary.advanceReceived.amount}/> received in advance</>;
  if(key==='installed')return programme.key==='ubl-ups-250'?'50% balance value · includes settled sites':programme.key.startsWith('mbl-')?'100% installation value':programme.key==='ubl-solar-70'?'Outstanding completion value':'Remaining entitlement · includes settled sites';
  if(metric?.receivedSites)return <>{metric.receivedSites} {metric.receivedSites===1?'site payment':'site payments'} received</>;
  if(key==='pendingDelivery')return 'Outstanding until customer-signed DO is received';
  if(key==='pendingDelivery'&&programme.summary.partialDelivery.sites)return <>{programme.summary.partialDelivery.sites} partly delivered</>;
  return key==='active'?'Contract value including tax':'Outstanding value including tax';
 };
 return <section className="programme-dashboard" aria-label="Bank programme progress" aria-busy={loading}>
  <div className="programme-heading"><div><h2>{title}</h2><p>Delivery, installation and payments</p></div></div>
  {error&&<p className="form-error" role="alert">{error}{data?' Showing the last successful refresh.':''}</p>}
  <div className="programme-toolbar"><label>Programme<select value={programmeKey} onChange={e=>{setProgrammeKey(e.target.value);setSelectionKey('active');setSearch('');remember(e.target.value,'active','');}}>{options.map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label><label>Search sites<SearchInput type="search" value={search} onChange={e=>{setSearch(e.target.value);remember(programmeKey,selectionKey,e.target.value);}} maxLength={200} placeholder="IPO, order, site, customer PO or invoice"/></label></div>
  {!data&&!error?<Loader>Loading programme progress…</Loader>:!programme?<p role="status">This programme is not available in the current record. Refresh to check again.</p>:<>
   <OrderCounts orders={programme.orders}/>
   <div className="programme-buckets">{buckets.map(([key,label])=><Button key={key} variant="neutral" className={'programme-bucket'+(selectionKey===key?' is-selected':'')} aria-pressed={selectionKey===key} onClick={()=>choose(key)}><span className="programme-bucket-label">{label}</span><strong className="programme-count">{programme.summary[key].sites}</strong><div className="programme-bucket-value"><Amount metric={programme.summary[key]}/></div><small className="programme-bucket-note">{cardNote(key)}</small></Button>)}</div>
   {programme.milestones&&<section className="programme-panel" aria-label="Solar invoice milestones"><div className="programme-section-heading"><h3>Invoice milestones</h3><span>50% delivery · 50% completion · including tax</span></div>{(['advance','completion'] as const).map(phase=><div className="programme-milestone" key={phase}><h4>{phase==='advance'?'Delivery milestone':'Completion milestone'}</h4><div className="programme-milestone-cards">{selections.filter(s=>s.key.startsWith(phase+':')).map(s=><Button key={s.key} variant="neutral" aria-pressed={selectionKey===s.key} className={'programme-milestone-card'+(selectionKey===s.key?' is-selected':'')} onClick={()=>choose(s.key)}><span>{s.label.split(' · ')[1]}</span><strong>{s.metric.sites} sites</strong><div><Amount metric={s.metric}/></div></Button>)}</div></div>)}</section>}
   <section className="programme-panel" aria-label="Programme site details"><div className="programme-section-heading"><div><h3>{selection?.label??'Site details'}</h3><p role="status">{rows.length} {rows.length===1?'site':'sites'} shown{search?' matching your search':''}</p></div>{selectionKey!=='active'&&<Button variant="neutral" onClick={()=>choose('active')}>All active sites</Button>}</div>
    {!rows.length?<p>No sites match this selection{search?' and search':''}.</p>:<div className="pz-table-scroll"><table className="programme-table"><thead><tr><th>IPO / order</th><th>Site / customer PO</th><th>Delivery</th><th>Installation</th><th>Invoice</th><th>Remaining payable · PKR</th>{onOpenSite&&<th>Action</th>}</tr></thead><PagedTableBody label="sites and documents">{recentFirst(rows).map(row=><tr key={row.key}><td><strong>{row.orderNumber||row.ipo||'Not recorded'}</strong><small>{row.program}{row.ipo&&row.ipo!==row.orderNumber?' · '+row.ipo:''}{extraOrderLabel(row.orderNumber)?' · '+extraOrderLabel(row.orderNumber):''}</small></td><td><strong>{row.site}</strong><small>{[row.siteCode,row.po].filter(Boolean).join(' · ')||'Customer PO not recorded'}</small>{(row.flags.length>0||/review|held|mismatch|ambiguous/i.test(row.mappingStatus))&&<details className="programme-review"><summary>Review notes</summary>{row.mappingStatus&&<p>{row.mappingStatus}</p>}{row.flags.map((flag,i)=><p key={i}>{flag}</p>)}</details>}</td><td><strong>{row.delivered?'Delivered':row.partialDelivery?'Part delivered':row.scheduled?'Scheduled':'Awaiting delivery'}</strong><small>{row.deliveryDate||'Date not recorded'}</small></td><td><strong>{row.installationRequired===false?'Not required':row.installed?'Installed':'Pending installation'}</strong><small>{row.installationDate||'Date not recorded'}</small></td><td><strong>{row.invoiceSubmitted?'Submitted':'Submission pending'}</strong><small>{row.invoiceReferences.join(' · ')||'Invoice reference not recorded'}</small>{row.accountsReferences.length>0&&<small>Accounts: {row.accountsReferences.join(' · ')}</small>}</td><td className="programme-money"><strong><AmountOnly value={row.remainingPayable}/></strong><small>{row.paymentReceived===true?'Payment received':row.paymentReceived===false?'Payment pending':'Payment status pending'}</small></td>{onOpenSite&&<td><Button variant="secondary" onClick={()=>onOpenSite(row)}>Open site</Button></td>}</tr>)}</PagedTableBody></table></div>}
   </section>
   {(programme.cancelled.length>0||programme.transferred.length>0)&&<section className="programme-panel" aria-label="Cancelled PO outcomes"><div className="programme-section-heading"><h3>{programme.cancelled.length?'Cancelled POs':'Transferred orders'}</h3><span>{programme.cancelled.length?programme.cancelled.length+' cancelled':programme.transferred.length+' transferred'} · retained separately</span></div><div className="pz-table-scroll"><table className="programme-table programme-outcomes"><thead><tr><th>Order</th><th>Site</th><th>Customer PO</th><th>What happened to the site</th></tr></thead><tbody>{[...new Map([...programme.cancelled,...programme.transferred].map(row=>[row.key,row])).values()].map(row=><tr key={row.key}><td><strong>{row.orderNumber||row.ipo||'Not recorded'}</strong><small><StatusBadge tone="warning">{status(row)}</StatusBadge></small></td><td><strong>{row.site}</strong><small>{row.program}</small></td><td><strong>{row.po||'Not recorded'}</strong></td><td><strong>{row.cancellationOutcome||'Outcome awaiting confirmation'}</strong></td></tr>)}</tbody></table></div></section>}
   {data?.sourceDate&&<p className="programme-asof">Finance source: {data.sourceDate}{data.operationsAsOf&&<> · Operations updates: {new Date(data.operationsAsOf).toLocaleDateString('en-GB',{timeZone:'Asia/Karachi',day:'2-digit',month:'short',year:'numeric'})}</>}</p>}
  </>}
 </section>;
}
