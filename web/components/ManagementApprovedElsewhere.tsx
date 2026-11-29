import {useEffect,useState} from 'react';
import {api} from '../api.js';
import {recentFirst} from '../../shared/recent-records.js';
import {PagedTableBody} from '../ui/PagedTableBody.js';
import {Button} from '../ui/Button.js';
import {StatusBadge} from '../ui/StatusBadge.js';
import {DocumentListDetails} from './DocumentListDetails.js';
import {approvalsRefreshIntervalMs} from '../workspaces/dashboard-refresh.js';

export type ApprovedElsewhere={id:string;kind:string;reference:string;site:string|null;customer:string|null;approved_at:string;approved_by:string;approval_route:string;sent:boolean;documentAmount:string|null;solutionType:string};

/** Quotations approved without a Management decision, so Management still sees every quotation. View only. */
export function useApprovedElsewhere(userId:string){
 const [rows,setRows]=useState<ApprovedElsewhere[]>(),[error,setError]=useState('');
 useEffect(()=>{let active=true,inFlight=false;
  const load=async()=>{if(inFlight||document.visibilityState==='hidden')return;inFlight=true;try{const data=await api<{quotations:ApprovedElsewhere[]}>('/coordinator/approved-without-management');if(active){setRows(data.quotations);setError('');}}catch(e){if(active)setError((e as Error).message);}finally{inFlight=false;}};
  void load();window.addEventListener('focus',load);document.addEventListener('visibilitychange',load);const timer=setInterval(load,approvalsRefreshIntervalMs);
  return()=>{active=false;clearInterval(timer);window.removeEventListener('focus',load);document.removeEventListener('visibilitychange',load);};
 },[userId]);
 return {rows,error};
}

export function ApprovedElsewhereBucket({count,selected,onSelect}:{count?:number;selected:boolean;onSelect:()=>void}){
 return <button type="button" className={`stage-card${selected?' selected':''}`} aria-expanded={selected} aria-controls="management-approved-elsewhere" onClick={onSelect}><span>Quotations approved without you</span><strong>{count??'—'}</strong><small>For your information · no approval needed</small></button>;
}

export function ApprovedElsewhereList({rows,error,onOpen,onClose}:{rows?:ApprovedElsewhere[];error:string;onOpen:(task:any)=>void;onClose:()=>void}){
 const [search,setSearch]=useState('');
 const visible=(rows??[]).filter(q=>[q.customer,q.site,q.reference,q.solutionType,q.documentAmount,q.approved_by].join(' ').toLowerCase().includes(search.trim().toLowerCase()));
 return <section id="management-approved-elsewhere" className="pz-stack" aria-label="Quotations approved without Management">
  <p className="pz-caption">Coordination approved these within the approved discount, or on a recorded customer or Management instruction. They went straight to Ready to Send. Nothing here needs your approval.</p>
  <div className="pz-ups-toolbar"><label className="pz-field">Search quotations<input type="search" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Customer, site, quotation, amount or approver"/></label><Button variant="neutral" onClick={()=>{setSearch('');onClose();}}>Back to approvals</Button></div>
  {error&&<p role="alert" className="form-error">This list could not refresh: {error}</p>}
  {!rows&&!error&&<p role="status">Loading quotations…</p>}
  {rows&&<><p className="pz-caption" role="status">{visible.length} of {rows.length} quotations</p><div className="pz-table-scroll"><table className="master-table"><thead><tr><th>SR#</th><th>Customer / site</th><th>Quotation / solution / amount</th><th>Approved</th><th>Status</th><th>Next actions</th></tr></thead><PagedTableBody label="sites and documents">{recentFirst(visible).map((q,index)=><tr key={`${q.kind}:${q.id}`}><td style={{verticalAlign:'top'}}>{index+1}</td><td style={{verticalAlign:'top'}}><strong>{q.customer||'Customer not entered'}</strong><br/>{q.site||'Site not entered'}</td><td style={{verticalAlign:'top'}}>{q.reference}<DocumentListDetails record={q}/></td><td style={{verticalAlign:'top'}}>{Number.isFinite(+new Date(q.approved_at))?new Date(q.approved_at).toLocaleDateString('en-PK',{timeZone:'Asia/Karachi'}):'Not entered'}<p className="pz-caption">{q.approved_by} · {q.approval_route}</p></td><td style={{verticalAlign:'top'}}><StatusBadge tone={q.sent?'success':'pending'}>{q.sent?'Sent to customer':'Ready to Send'}</StatusBadge></td><td style={{verticalAlign:'top'}}><Button variant="secondary" onClick={()=>onOpen({...q,target:'quotes'})}>Review quotation</Button></td></tr>)}{!visible.length&&<tr><td colSpan={6}>{search?'No quotations match this search.':'No quotations have been approved without you.'}</td></tr>}</PagedTableBody></table></div></>}
 </section>;
}
