import {Loader} from '../../ui/Loader.js';
import {BackButton} from '../../components/BackButton.js';
import {recentFirst} from '../../../shared/recent-records.js';
import {ListPagination,useListPage,paginateRows} from '../../ui/ListPagination.js';
import {OperationsPhysicalDocuments} from './PhysicalDocuments.js';
import {operationsCompletionDate} from '../../../shared/operations-completion-date.js';
import {staffNavigationIcon} from '../../components/staff-navigation-icons.js';
import {WorkspaceAccountMenu} from '../../components/WorkspaceAccountMenu.js';
import {OperationsProcurementSwitcher} from '../../components/OperationsProcurementSwitcher.js';
import {departmentContext} from '../../department-view.js';
import {ManagementHeaderSwitcher} from '../../components/ManagementHeaderSwitcher.js';
import {RegionalDirectory} from './RegionalDirectory.js';
import {showOperationsSite} from '../../../shared/operations-site-visibility.js';
import {useCallback,useEffect,useRef,useState} from 'react';
import {usePageChoice} from '../../navigation/page-steps.js';
import {api,type Session} from '../../api.js';
import {Brand} from '../../components/Brand.js';
import {NotificationCenter} from '../../components/OperationsNotificationCenter.js';
import {Icon} from '../../components/Icon.js';
import {Button} from '../../ui/Button.js';
import {StatusBadge} from '../../ui/StatusBadge.js';
import {Field} from '../../ui/Field.js';
import {confirmLeaveWorkspace} from '../../hooks/useUnsavedChanges.js';
import {intimationReasonLabel,intimationChannelLabel,blockedFor} from '../../../shared/operations-intimation.js';
import {normalise,boardBucket,boardCounts,matchesSiteSearch,matchesSiteButtons,stageNames,teamName,accessTeamsName,day,sitePath,type Site,type Board} from './types.js';
import {SiteDetail} from './SiteDetail.js';
import {Replacements} from '../Replacements.js';
import {Targets,Alerts} from './Workspaces.js';
import {Batches} from './Batches.js';
import './operations-board.css';
import {SearchInput} from '../../ui/SearchInput.js';
const links=[['sites','site','Site updates'],['physical-documents','file','Physical Documents'],['vendors','users','Vendors'],['members','users','Team members'],['vehicles','route','Vehicles'],['alerts','bell','Alerts'],['targets','target','Stage targets'],['batches','route','Batch planning'],['replacements','replacement','Replacements']] as const;
const qcPendingStage='qc-usage-pending';
const qcStageNames={
 received:stageNames.received,intimated:stageNames.intimated,awaiting:stageNames.awaiting,delivered:stageNames.delivered,
 [qcPendingStage]:'Completed Jobs Awaiting QC',completed:stageNames.completed,cancelled:stageNames.cancelled,total:'Total sites',
};
/** "Total sites" counts and lists every site in the tab, cancelled included. */
const boardStageNames={...stageNames,total:'Total sites'};
const stageHints:Record<string,string>={
 received:'Prepare the team and dispatch',intimated:'Client ready · work blocked',awaiting:'Delivery evidence due',delivered:'Installation or QC pending',
 [qcPendingStage]:'Record material usage',completed:'Work complete · track originals',cancelled:'Customer cancelled · history kept',total:'Every stage · cancelled included',
};
function route(){const parts=location.pathname.split('/').filter(Boolean);let id:string|undefined;try{id=parts[1]==='sites'&&parts[2]?decodeURIComponent(parts[2]):undefined;}catch{}return {page:parts[1]??'sites',id};}
export function OperationsBoard({session,onLogout}:{session:Session;onLogout:()=>void}){
 const [data,setData]=useState<Board>(),[error,setError]=useState(''),[loading,setLoading]=useState(true),[where,setWhere]=useState(route),[search,setSearch]=useState(''),[type,setType]=usePageChoice('boardType',null,''),[bank,setBank]=usePageChoice('boardBank',['','UBL','MBL'],''),[jobKind,setJobKind]=usePageChoice('boardJobs',['','original','replacement'],''),[team,setTeam]=useState(''),[stage,setStage]=usePageChoice('boardStage',null,''),[mobile,setMobile]=useState(false),[notice,setNotice]=useState('');
 const [canOpenProcurement,setCanOpenProcurement]=useState(false);
 useEffect(()=>{let active=true;setCanOpenProcurement(false);if(session.user.role==='Operations'&&!departmentContext())void api<{buyer:boolean;operationsBoard?:boolean}>('/procurement/me').then(me=>{if(active)setCanOpenProcurement(me.buyer===true&&me.operationsBoard===true);}).catch(()=>{});return()=>{active=false;};},[session.user.id,session.user.role]);
 const currentPath=useRef(location.pathname+location.search);
 const load=useCallback(async()=>{setLoading(true);setError('');try{const result=await api<Board>('/operations-board/sites');setData({...result,sites:result.sites.map(normalise)});}catch(e){setError((e as Error).message);}finally{setLoading(false);}},[]);
 useEffect(()=>{void load();},[load]);
 useEffect(()=>{const change=()=>{if(location.pathname+location.search===currentPath.current)return;if(!confirmLeaveWorkspace()){history.pushState(null,'',currentPath.current);return;}currentPath.current=location.pathname+location.search;setWhere(route());};window.addEventListener('popstate',change);return()=>window.removeEventListener('popstate',change);},[]);
 function go(path:string){if(!confirmLeaveWorkspace())return false;history.pushState(null,'',path);currentPath.current=path;setWhere(route());setMobile(false);setNotice('');window.scrollTo(0,0);return true;}
 function saved(value:Site){setData(old=>old?{...old,sites:old.sites.map(s=>s.id===value.id?normalise({...value,replacementOf:s.replacementOf}):s)}:old);setNotice(`Saved ${value.ipo} · version ${value.version}`);}
 async function logout(){if(!confirmLeaveWorkspace())return;try{await api('/auth/logout',{csrf:session.csrfToken,body:{}});onLogout();}catch(e){setError((e as Error).message);}}
 const access=data?.access,supervisor=access?.kind==='owner'||access?.kind==='head';
 const qcView=access?.kind==='qc'||access?.qcDelegated===true;
 const labels:Record<string,string>=qcView?qcStageNames:boardStageNames;
 const currentStage=stage===qcPendingStage&&!qcView?'':stage;
 const displayBucket=(site:Site)=>{
  const original=boardBucket(site);
  return qcView&&original==='completed'&&site.qcUsagePending?qcPendingStage:original;
 };
 const completionDateView=currentStage==='completed'||currentStage===qcPendingStage;
 const scoped=(data?.sites??[]).filter(s=>showOperationsSite(s)&&(!team||(team==='unassigned'?!s.operationsTeam:s.operationsTeam===team))&&matchesSiteButtons(s,type,bank)&&(!jobKind||!!s.replacementOf===(jobKind==='replacement')));
 // Cancelled sites leave All sites; they show under Cancelled or when searched for.
 const intimatedView=currentStage==='intimated';
 // The cards count the same searched sites as the list (search, team, tab and bank), so a search such as an IPO number shows its own stage counts.
 const searched=scoped.filter(s=>matchesSiteSearch(s,search));
 const matching=searched.filter(s=>currentStage==='total'||(currentStage?displayBucket(s)===currentStage:displayBucket(s)!=='cancelled'||!!search.trim()));
 const [page,setPage]=useListPage(JSON.stringify([stage,search,team,type,bank,jobKind]));
 const ordered=completionDateView?[...matching].sort((a,b)=>(operationsCompletionDate(b)??'').localeCompare(operationsCompletionDate(a)??'')||a.name.localeCompare(b.name)||a.id.localeCompare(b.id)):recentFirst(matching);
 const pagination=paginateRows(ordered,page),visible=pagination.rows,counts=boardCounts(searched,displayBucket);
 const restricted=access?.kind==='qc'&&['vendors','members','vehicles','batches'].includes(where.page)||!supervisor&&where.page==='targets';
 const selected=where.id?data?.sites.find(s=>s.id===where.id):undefined;
 return <div className="operations-theme ob-shell">
  <header className="ob-header"><Button variant="neutral" className="ob-brand" onClick={()=>go('/operations/sites')}><Brand compact/></Button><Button variant="neutral" className="ob-mobile-toggle" aria-label="Toggle navigation" onClick={()=>setMobile(!mobile)}><Icon name="menu"/></Button><div className="ob-header-actions"><NotificationCenter session={session} onOpenPath={go} onOpen={()=>{setNotice('Open the relevant workspace to review this notification.');return false;}} />{canOpenProcurement&&!session.user.supportAccess&&<OperationsProcurementSwitcher area="operations"/>}<ManagementHeaderSwitcher session={session} value="operations"/><WorkspaceAccountMenu name={access?.name??session.user.displayName} csrfToken={session.csrfToken} label={access?.kind==='qc'?'Quality control':access?.kind==='lead'?teamName(access.team):'Operations'} onSignOut={()=>void logout()}/></div></header>
  <aside data-staff-sidebar className={`ob-sidebar ${mobile?'is-open':''}`}><p className="ob-nav-caption">WORKSPACE</p><nav aria-label="Operations workspace">{access&&links.filter(([key])=>!['vendors','members','vehicles','batches'].includes(key)||access?.kind!=='qc').filter(([key])=>key!=='targets'||supervisor).map(([key,icon,label])=><Button variant="neutral" key={key} className={where.page===key?'is-active':''} aria-current={where.page===key?'page':undefined} onClick={()=>go('/operations/'+key)}><Icon name={staffNavigationIcon(label)}/><span>{label}</span></Button>)}</nav><small className="ob-sidebar-foot">Power Zone · Operations</small></aside>
  <main className="ob-main" id="operations-main"><div className="pz-page-back"><BackButton/></div>
   {notice&&<p role="status" className="ob-success">{notice}</p>}
   {loading&&!data?<Loader>Loading assigned sites…</Loader>:error?<section className="pz-panel pz-stack"><h1>Operations</h1><p className="form-error" role="alert">{error}</p><Button variant="primary" onClick={()=>void load()}>Try again</Button></section>:data&&<>
    {restricted?<section className="pz-panel pz-stack"><h1>Page unavailable</h1><p>This page is managed by your Operations lead.</p><Button variant="primary" onClick={()=>go('/operations/sites')}>Open assigned sites</Button></section>:where.id?<SiteDetail key={where.id} site={selected} siteId={where.id} access={data.access} session={session} onSaved={value=>{saved(value);if(qcView)void load();}} onMaterialUsageSaved={()=>void load()} onIntimationChanged={()=>void load()} onBack={()=>go('/operations/sites')} onBatches={()=>go('/operations/batches')} onReplacements={query=>go('/operations/replacements'+query)}/>:
    where.page==='sites'?<>
     <div className="ob-page-title"><div><h1>Site updates</h1>{!supervisor&&<p>{accessTeamsName(access)} · assigned sites</p>}</div></div>
     <div className="ob-type-filters" role="group" aria-label="Project type and bank">{[['solar','Solar'],['ups','UPS'],['delivery','Delivery-Only']].map(([id,label])=><Button variant="neutral" key={id} aria-pressed={type===id} className={type===id?'selected':''} onClick={()=>setType(type===id?'':id)}>{label}</Button>)}{(['UBL','MBL'] as const).map(id=><Button variant="neutral" key={id} aria-pressed={bank===id} className={bank===id?'selected':''} onClick={()=>setBank(bank===id?'':id)}>{id}</Button>)}{([['original','Original sites'],['replacement','Replacement jobs']] as const).map(([id,label])=><Button variant="neutral" key={id} aria-pressed={jobKind===id} className={jobKind===id?'selected':''} onClick={()=>setJobKind(jobKind===id?'':id)}>{label}</Button>)}</div>
     {search.trim()&&<p role="status">Cards show only sites matching “{search.trim()}”. Clear the search to see every site.</p>}
     <section className="ob-buckets" aria-label="Site stages">
      {Object.entries(labels).map(([id,label])=>{
       const count=counts[id]??0;
       const pulse=id===qcPendingStage&&count>0;
       return <Button variant="neutral" key={id}
        className={['ob-bucket',currentStage===id?'selected':'',pulse?'ob-bucket-usage-due':''].filter(Boolean).join(' ')}
        aria-pressed={currentStage===id} onClick={()=>setStage(currentStage===id?'':id)}>
        <strong>{count}</strong><span>{label}</span><small>{stageHints[id]}</small>
       </Button>;
      })}
     </section>
     <section className="pz-panel pz-stack"><div className="ob-section-title"><h2>{currentStage?labels[currentStage]:'All sites'}</h2><span>{visible.length<matching.length?`Showing ${visible.length} of ${matching.length} sites`:`${visible.length} sites`}</span></div><div className="ob-search-row"><Field id="ob-search" label="Search site, IPO or customer PO"><SearchInput id="ob-search" type="search" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Site name or reference"/></Field>{supervisor&&<Field id="ob-team-filter" label="Operations team"><select id="ob-team-filter" value={team} onChange={e=>setTeam(e.target.value)}><option value="">All teams</option><option value="unassigned">Unassigned sites</option><option value="central">Central Operations</option><option value="south">South Operations</option></select></Field>}{<Button variant="neutral" disabled={!stage&&!type&&!bank&&!jobKind&&!search&&!team} onClick={()=>{setStage('');setJobKind('');setType('');setBank('');setSearch('');setTeam('');}}>Clear filters</Button>}</div>
      <div className="pz-table-scroll"><table className="ob-table"><thead><tr><th>Site / IPO</th><th>Operations team</th><th>Stage</th><th>{completionDateView?'Completed date':intimatedView?'Intimated on':'Planned date'}</th><th>Action</th></tr></thead><tbody>{visible.map(s=>{const siteStage=displayBucket(s);return <tr key={s.id}><td><strong>{s.name}</strong><small>{s.ipo}{s.program?` · ${s.program}`:''}</small>{s.replacementOf&&<small><StatusBadge>{s.replacementOf}</StatusBadge></small>}</td><td>{teamName(s.operationsTeam)}</td><td><StatusBadge tone={siteStage==='completed'?'success':siteStage==='cancelled'?'danger':siteStage==='intimated'||s.scopePending?'warning':'pending'}>{siteStage!=='cancelled'&&siteStage!=='intimated'&&s.scopePending?'Scope needs confirmation':labels[siteStage]}</StatusBadge>{siteStage==='intimated'&&s.intimation&&<small>{intimationReasonLabel(s.intimation)} · {blockedFor(s.intimation.intimatedOn)}</small>}</td><td>{intimatedView&&s.intimation?<><strong>{day(s.intimation.intimatedOn)}</strong><small>{intimationChannelLabel(s.intimation.channel)} · recorded by {s.intimation.recordedBy}</small></>:<><strong>{day(completionDateView?operationsCompletionDate(s):s.installationPlanDate??s.dispatchDate)}</strong><small>{s.installation===false?'Delivery':'Installation'}</small></>}</td><td><Button variant="secondary" onClick={()=>go(sitePath(s.id))}>Open site</Button></td></tr>;})}</tbody></table>{!visible.length&&<div className="ob-empty"><h3>No matching sites</h3><p>{data.sites.length?'Clear a filter or search another reference.':'Sites appear here when they are assigned to your team.'}</p></div>}</div>
     <ListPagination pagination={pagination} onPageChange={setPage} label="sites"/></section>
    </>:where.page==='physical-documents'?<OperationsPhysicalDocuments sites={data.sites} session={session} loading={loading} onRefresh={()=>void load()} onSaved={saved}/>:where.page==='members'?<RegionalDirectory session={session} access={data.access} kind="member"/>:where.page==='vehicles'?<RegionalDirectory session={session} access={data.access} kind="vehicle"/>:where.page==='vendors'?<RegionalDirectory session={session} access={data.access}/>:where.page==='targets'?<Targets session={session} access={data.access}/>:where.page==='alerts'?<Alerts onOpen={id=>go(sitePath(id))}/>:where.page==='replacements'?<Replacements key={location.search} session={session} heading/>:where.page==='batches'?<Batches sites={data.sites} session={session} access={data.access} onSaved={()=>void load()}/>:<section className="pz-panel"><h1>Page not found</h1><Button variant="primary" onClick={()=>go('/operations/sites')}>Open site updates</Button></section>}
   </>}
  </main>
 </div>;
}
