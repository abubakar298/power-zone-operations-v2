import {useCallback,useEffect,useState,type ReactNode} from 'react';
import {api,type Session} from '../api.js';
import {Button} from '../ui/Button.js';
import {Field} from '../ui/Field.js';
import {Loader} from '../ui/Loader.js';
import {SearchInput} from '../ui/SearchInput.js';
import {StatusBadge} from '../ui/StatusBadge.js';
import {PagedTableBody} from '../ui/PagedTableBody.js';
import {BackStep} from '../components/BackStep.js';
import {PageHeadingActions} from '../components/PageHeadingActions.js';
import {SearchPickField} from '../inventory-approved/SearchPickField.js';
import {confirmLeaveWorkspace} from '../hooks/useUnsavedChanges.js';
import {usePageChoice} from '../navigation/page-steps.js';
import {Editor,EvidenceLinks,EvidencePicker,Section,useSave} from './operations-board/forms.js';
import {day,type Evidence} from './operations-board/types.js';
import {karachiToday} from '../../shared/operations-intimation.js';
import {replacementStages,timeBetween,type ReplacementAccess,type ReplacementEvent,type ReplacementRequest,type ReplacementStage} from '../../shared/replacement-requests.js';
import './operations-board/operations-board.css';
import '../components/warehouse-movements.css';
import './replacements.css';

type SiteChoice={id:string;name:string;ipo:string;customer:string;completedOn:string|null};
type Opened={access:ReplacementAccess;request:ReplacementRequest;history:ReplacementEvent[]};
const base='/replacements';
const tone=(stage:ReplacementStage)=>stage==='finished'?'success':stage==='cancelled'?'danger':stage==='check'?'warning':'pending';
const actions:Record<string,string>={reported:'Recorded',decided:'Decision saved','warranty-case':'Inventory opened the replacement','job-linked':'New job linked','not-returned':'Old device not returned',cancelled:'Cancelled'};
const photoUrl=(file:Evidence)=>`/api${base}/files/${encodeURIComponent(file.id)}`;
const siteOption=(s:SiteChoice)=>({value:s.id,primary:s.name,detail:s.ipo,secondary:[s.customer,s.completedOn&&`Completed ${day(s.completedOn)}`].filter(Boolean).join(' · ')});
const Fact=({label,children}:{label:string;children:ReactNode})=><div><span>{label}</span><strong>{children}</strong></div>;

/** Failed devices at finished sites: one list for Coordination, Operations and Management.
 * `heading`: this portal has no page heading of its own. `slot`: where the portal keeps its heading buttons. */
export function Replacements({session,heading=false,slot}:{session:Session;heading?:boolean;slot?:HTMLElement|null}){
 const query=new URLSearchParams(location.search);
 const [data,setData]=useState<{access:ReplacementAccess;requests:ReplacementRequest[]}>(),[error,setError]=useState(''),[search,setSearch]=useState('');
 const [stage,setStage]=usePageChoice('replacementStage',['',...Object.keys(replacementStages)],'');
 const [creating,setCreating]=useState(()=>query.get('new')??''),[openId,setOpenId]=useState(()=>query.get('open')??''),[notice,setNotice]=useState('');
 const load=useCallback(async()=>{try{setData(await api(base));setError('');}catch(e){setError((e as Error).message);}},[]);
 useEffect(()=>{void load();},[load]);
 const newButton=data?.access.create&&!creating&&!openId?<Button variant="primary" onClick={()=>{setNotice('');setCreating('new');}}>New replacement</Button>:null;
 const top=heading?<div className="ob-page-title"><div><h1>Replacements</h1></div><div className="ob-actions">{newButton}</div></div>:<PageHeadingActions slot={slot}>{newButton}</PageHeadingActions>;
 function saved(value:Opened,message:string){setCreating('');setOpenId(value.request.id);setNotice(message);void load();window.scrollTo(0,0);}
 if(creating&&data?.access.create)return <div className="pz-stack">{top}<BackStep onBack={()=>{if(confirmLeaveWorkspace())setCreating('');}}/><NewReplacement session={session} initialSite={creating==='new'?'':creating} onSaved={v=>saved(v,`${v.request.reference} saved`)} onCancel={()=>setCreating('')}/></div>;
 if(openId)return <div className="pz-stack">{top}<BackStep onBack={()=>{if(confirmLeaveWorkspace()){setOpenId('');setNotice('');}}}/>{notice&&<p role="status" className="ob-success">{notice}</p>}<ReplacementDetail key={openId} id={openId} session={session} onChanged={message=>{setNotice(message);void load();}}/></div>;
 const words=search.trim().toLowerCase(),found=(data?.requests??[]).filter(r=>!words||[r.reference,r.site.name,r.site.ipo,r.site.customer,r.device,r.job?.ipo,r.job?.name,...r.warranty?.documents??[]].join(' ').toLowerCase().includes(words));
 const shown=found.filter(r=>!stage||r.stage===stage);
 return <div className="pz-stack">{top}{error&&<p role="alert" className="form-error">{error}</p>}
  {!data?!error&&<Loader>Loading replacements…</Loader>:<>
   <div className="replacement-stages" role="group" aria-label="Status"><Button variant="neutral" aria-pressed={!stage} onClick={()=>setStage('')}>All {found.length}</Button>{Object.entries(replacementStages).map(([id,label])=><Button variant="neutral" key={id} aria-pressed={stage===id} onClick={()=>setStage(stage===id?'':id)}>{label} {found.filter(r=>r.stage===id).length}</Button>)}</div>
   <section className="pz-panel pz-stack"><Field id="replacement-register-search" label="Search site, IPO or device"><SearchInput id="replacement-register-search" type="search" value={search} onChange={e=>setSearch(e.target.value)}/></Field>
    {!shown.length?<p>{data.requests.length?'No replacement matches.':'No replacements recorded.'}</p>:<div className="pz-table-scroll"><table className="ob-table replacement-table"><thead><tr><th>SR#</th><th>Replacement</th><th>Original site</th><th>Failed device</th><th>Status</th><th>Action</th></tr></thead><PagedTableBody label="replacements">{shown.map((r,n)=><tr key={r.id}><td>{n+1}</td><td><strong>{r.reference}</strong><small>{day(r.reportedOn)}</small></td><td><strong>{r.site.name}</strong><small>{[r.site.ipo,r.site.customer].filter(Boolean).join(' · ')}</small></td><td><strong>{r.device}</strong><small>Quantity {r.quantity}</small></td><td><StatusBadge tone={tone(r.stage)}>{replacementStages[r.stage]}</StatusBadge>{r.job&&<small>New job {r.job.ipo}</small>}</td><td><Button variant="secondary" aria-label={`Open ${r.reference}`} onClick={()=>{setNotice('');setOpenId(r.id);}}>Open</Button></td></tr>)}</PagedTableBody></table></div>}
   </section></>}
 </div>;
}

function NewReplacement({session,initialSite,onSaved,onCancel}:{session:Session;initialSite:string;onSaved:(value:Opened)=>void;onCancel:()=>void}){
 const [sites,setSites]=useState<SiteChoice[]>(),[siteId,setSiteId]=useState(initialSite),[device,setDevice]=useState(''),[quantity,setQuantity]=useState('1'),[fault,setFault]=useState(''),[kind,setKind]=useState(''),[serial,setSerial]=useState(''),[date,setDate]=useState(karachiToday()),[photos,setPhotos]=useState<Evidence[]>([]),[uploading,setUploading]=useState(false),post=useSave(session);
 useEffect(()=>{void api<{sites:SiteChoice[]}>(base+'/sites').then(r=>setSites(r.sites)).catch(e=>post.setError(e.message));},[]);
 const site=sites?.find(s=>s.id===siteId);
 return <Section title="New replacement"><Editor dirty={!!(device||fault||kind||serial||photos.length||uploading)} busy={post.busy} error={post.error} label="Save replacement" onCancel={()=>{if(confirmLeaveWorkspace())onCancel();}} onSubmit={()=>{
  if(uploading)return;if(!site)return post.setError('Select the original site from the list.');
  if(kind&&!photos.length)return post.setError('Attach a photo of the failed device.');
  void post.save<Opened>(base,{siteId,device,quantity:Number(quantity),fault,reportedOn:date,serial,...(kind?{kind}:{}),photoIds:photos.map(p=>p.id)},onSaved);}}>
  <div className="pz-form-grid">
   <Field id="replacement-new-site" label="Original site" hint={site?.completedOn?`Completed ${day(site.completedOn)}`:undefined}><SearchPickField id="replacement-new-site" options={(sites??[]).map(siteOption)} value={siteId} disabled={!sites||photos.length>0||uploading} placeholder={sites?'Search a finished site or IPO':'Loading sites'} emptyText="No finished site matches." onSelect={setSiteId}/></Field>
   <Field id="replacement-new-device" label="Failed device"><input id="replacement-new-device" required minLength={2} maxLength={300} value={device} onChange={e=>setDevice(e.target.value)}/></Field>
   <Field id="replacement-new-quantity" label="Quantity"><input id="replacement-new-quantity" type="number" required min={1} max={9999} step={1} value={quantity} onChange={e=>setQuantity(e.target.value)}/></Field>
   <Field id="replacement-new-date" label="Complaint date"><input id="replacement-new-date" type="date" required max={karachiToday()} value={date} onChange={e=>setDate(e.target.value)}/></Field>
  </div>
  <Field id="replacement-new-fault" label="Fault"><textarea id="replacement-new-fault" required minLength={3} maxLength={2000} value={fault} onChange={e=>setFault(e.target.value)}/></Field>
  <KindChoice value={kind} onChange={next=>setKind(kind===next?'':next)}/>
  <div className="pz-form-grid"><Field id="replacement-new-serial" label="Serial number (optional)"><input id="replacement-new-serial" maxLength={200} value={serial} onChange={e=>setSerial(e.target.value)}/></Field></div>
  {site&&<EvidencePicker session={session} siteId={site.id} label={kind?'Photo of the failed device (required)':'Photos (optional)'} multiple value={photos} onChange={files=>{setPhotos(files);post.setError('');}} onBusy={setUploading} uploadPath={`${base}/sites/${encodeURIComponent(site.id)}/files`} downloadUrl={photoUrl}/>}
 </Editor></Section>;
}

function ReplacementDetail({id,session,onChanged}:{id:string;session:Session;onChanged:(message:string)=>void}){
 const [data,setData]=useState<Opened>(),[error,setError]=useState(''),[editor,setEditor]=useState('');
 useEffect(()=>{let active=true;void api<Opened>(`${base}/${encodeURIComponent(id)}`).then(v=>{if(active)setData(v);}).catch(e=>{if(active)setError(e.message);});return()=>{active=false;};},[id]);
 if(!data)return error?<p role="alert" className="form-error">{error}</p>:<Loader>Opening replacement…</Loader>;
 const {request:r,access,history}=data,started=!!(r.warranty||r.job),open=!['finished','cancelled'].includes(r.stage);
 const done=(value:Opened,message:string)=>{setData(value);setEditor('');onChanged(message);};
 const form={session,request:r,onCancel:()=>{if(confirmLeaveWorkspace())setEditor('');}};
 const age=r.site.completedOn?timeBetween(r.site.completedOn,r.reportedOn):'';
 return <>
  <Section title={`${r.reference} · ${r.device}`} action={<div className="ob-actions">{access.create&&open&&!started&&!editor&&<Button variant="danger" onClick={()=>setEditor('cancel')}>Cancel request</Button>}<StatusBadge tone={tone(r.stage)}>{replacementStages[r.stage]}</StatusBadge></div>}>
   {editor==='cancel'&&<ReasonForm {...form} action="cancel" label="Reason for cancelling" button="Cancel request" deletes onSaved={v=>done(v,`${r.reference} cancelled`)}/>}
   <div className="ob-facts"><Fact label="Original site">{r.site.name}</Fact><Fact label="Original IPO">{r.site.ipo||'Not recorded'}</Fact><Fact label="Customer">{r.site.customer||'Not recorded'}</Fact><Fact label="Site completed">{r.site.completedOn?day(r.site.completedOn):'Not recorded'}</Fact><Fact label="Used before the fault">{age||'Not known'}</Fact><Fact label="Quantity">{r.quantity}</Fact><Fact label="Complaint date">{day(r.reportedOn)}</Fact><Fact label="Recorded by">{r.reportedBy}</Fact><Fact label="Fault">{r.fault}</Fact></div>
   {r.photos.length>0&&<EvidenceLinks siteId={r.site.id} files={r.photos} downloadUrl={photoUrl}/>}
  </Section>
  {r.stage!=='cancelled'&&<Section title="Warranty or paid" action={access.decide&&open&&!started&&r.kind&&!editor?<Button variant="neutral" onClick={()=>setEditor('decide')}>Change</Button>:undefined}>
   {access.decide&&open&&!started&&(!r.kind||editor==='decide')?<DecisionForm {...form} onCancel={r.kind?form.onCancel:undefined} onSaved={v=>done(v,v.request.kind==='warranty'?'Warranty saved. Inventory can now send the device.':'Paid saved. Coordination can now make the new job.')}/>:
    r.kind?<div className="ob-facts"><Fact label="Decision">{r.kind==='warranty'?'Warranty · free':'Paid by the customer'}</Fact><Fact label="Cause">{r.cause}</Fact><Fact label="Serial number">{r.serial||'Not recorded'}</Fact></div>:<p>Waiting for the decision.</p>}
  </Section>}
  {r.kind==='warranty'&&r.stage!=='cancelled'&&<Section title="Replacement device" action={access.closeReturn&&r.stage==='return'&&!r.warranty!.oldReturned&&!r.warranty!.notReturnedReason&&!editor?<Button variant="neutral" onClick={()=>setEditor('not-returned')}>Old device not returned</Button>:undefined}>
   {editor==='not-returned'&&<ReasonForm {...form} action="not-returned" label="Why did the old device not come back?" button="Save" onSaved={v=>done(v,'Saved')}/>}
   {!r.warranty?<p>Waiting for Inventory to send the device.</p>:<div className="ob-facts"><Fact label="New device">{r.warranty.sent?'Sent':'Being prepared'}</Fact><Fact label="Customer signature">{r.warranty.customerSigned?'Received':'Waiting'}</Fact><Fact label="Old device">{r.warranty.oldReturned?'Received as faulty':r.warranty.notReturnedReason?`Not returned: ${r.warranty.notReturnedReason}`:'Waiting'}</Fact><Fact label="Inventory documents">{r.warranty.documents.join(', ')||'None yet'}</Fact></div>}
  </Section>}
  {r.kind==='paid'&&r.stage!=='cancelled'&&<Section title="New job">
   {r.job&&<div className="ob-facts"><Fact label="New IPO">{r.job.ipo}</Fact><Fact label="Site">{r.job.name}</Fact><Fact label="Job">{r.job.cancelled?'Cancelled':r.stage==='finished'?'Completed':'In progress'}</Fact></div>}
   {r.stage==='job'&&(access.linkJob?<LinkJobForm {...form} onSaved={v=>done(v,'New job linked')}/>:<p>Waiting for Coordination to make the new job.</p>)}
  </Section>}
  <Section title="History"><ol className="replacement-history">{history.map(e=><li key={e.version}><strong>{actions[e.action]??e.action}{e.action==='decided'?`: ${e.data.kind==='warranty'?'Warranty':'Paid'}`:''}</strong><small>{e.by} · {new Date(e.at).toLocaleString('en-GB',{timeZone:'Asia/Karachi',dateStyle:'medium',timeStyle:'short'})}</small>{e.data.reason&&<p>{e.data.reason}</p>}</li>)}</ol></Section>
 </>;
}
const KindChoice=({value,onChange}:{value:string;onChange:(kind:string)=>void})=><div className="replacement-choice" role="group" aria-label="Warranty or paid"><Button variant="neutral" aria-pressed={value==='warranty'} onClick={()=>onChange('warranty')}>Warranty (free)</Button><Button variant="neutral" aria-pressed={value==='paid'} onClick={()=>onChange('paid')}>Paid</Button></div>;
type Step={session:Session;request:ReplacementRequest;onSaved:(value:Opened)=>void};
const stepPath=(r:ReplacementRequest)=>`${base}/${encodeURIComponent(r.id)}/steps`;
function DecisionForm({session,request:r,onSaved,onCancel}:Step&{onCancel?:()=>void}){
 const [kind,setKind]=useState<string>(r.kind??''),[cause,setCause]=useState(r.cause),[serial,setSerial]=useState(r.serial),[photos,setPhotos]=useState<Evidence[]>([]),[uploading,setUploading]=useState(false),post=useSave(session);
 return <Editor dirty={kind!==(r.kind??'')||cause!==r.cause||serial!==r.serial||photos.length>0||uploading} busy={post.busy} error={post.error} label="Save decision" onCancel={onCancel} onSubmit={()=>{
  if(uploading)return;if(!kind)return post.setError('Choose Warranty or Paid.');
  void post.save<Opened>(stepPath(r),{action:'decide',version:r.version,kind,cause,serial,photoIds:photos.map(p=>p.id)},onSaved);}}>
  <KindChoice value={kind} onChange={setKind}/>
  <Field id="replacement-cause" label="Cause of the fault"><textarea id="replacement-cause" required minLength={3} maxLength={2000} value={cause} onChange={e=>setCause(e.target.value)}/></Field>
  <div className="pz-form-grid"><Field id="replacement-serial" label="Serial number (optional)"><input id="replacement-serial" maxLength={200} value={serial} onChange={e=>setSerial(e.target.value)}/></Field></div>
  <EvidencePicker session={session} siteId={r.site.id} label={r.photos.length?'More photos (optional)':'Photo of the failed device (required)'} multiple value={photos} onChange={files=>{setPhotos(files);post.setError('');}} onBusy={setUploading} uploadPath={`${base}/sites/${encodeURIComponent(r.site.id)}/files`} downloadUrl={photoUrl}/>
 </Editor>;
}
function LinkJobForm({session,request:r,onSaved}:Step){
 const [jobs,setJobs]=useState<SiteChoice[]>(),[siteId,setSiteId]=useState(''),post=useSave(session);
 useEffect(()=>{void api<{jobs:SiteChoice[]}>(`${base}/${encodeURIComponent(r.id)}/jobs`).then(v=>setJobs(v.jobs)).catch(e=>post.setError(e.message));},[r.id]);
 return <Editor dirty={!!siteId} busy={post.busy} error={post.error} label="Link new job" onSubmit={()=>{if(!siteId)return post.setError('Select the new job from the list.');void post.save<Opened>(stepPath(r),{action:'link-job',version:r.version,siteId},onSaved);}}>
  <Field id="replacement-job" label="New job" hint="Create the quotation and IPO as usual, then select the new IPO here."><SearchPickField id="replacement-job" options={(jobs??[]).map(j=>({value:j.id,primary:j.ipo,detail:j.name,secondary:j.customer}))} value={siteId} disabled={!jobs} placeholder={jobs?'Search the new IPO or site':'Loading jobs'} emptyText="No new IPO found since the complaint date." onSelect={setSiteId}/></Field>
 </Editor>;
}
function ReasonForm({session,request:r,action,label,button,deletes=false,onSaved,onCancel}:Step&{action:'cancel'|'not-returned';label:string;button:string;deletes?:boolean;onCancel:()=>void}){
 const [reason,setReason]=useState(''),post=useSave(session);
 return <Editor dirty={!!reason} deletes={deletes} busy={post.busy} error={post.error} label={button} onCancel={onCancel} onSubmit={()=>void post.save<Opened>(stepPath(r),{action,version:r.version,reason},onSaved)}>
  <Field id="replacement-reason" label={label}><textarea id="replacement-reason" required minLength={3} maxLength={2000} value={reason} onChange={e=>setReason(e.target.value)}/></Field>
 </Editor>;
}
/** The original site's page: every replacement recorded for it. */
export function SiteReplacements({siteId,canAdd,onOpen}:{siteId:string;canAdd:boolean;onOpen:(query:string)=>void}){
 const [rows,setRows]=useState<ReplacementRequest[]>();
 useEffect(()=>{let active=true;setRows(undefined);void api<{requests:ReplacementRequest[]}>(base).then(v=>{if(active)setRows(v.requests.filter(r=>r.site.id===siteId));}).catch(()=>{if(active)setRows([]);});return()=>{active=false;};},[siteId]);
 if(!rows||!rows.length&&!canAdd)return null;
 return <Section title="Replacements" action={canAdd?<Button variant="neutral" onClick={()=>onOpen('?new='+encodeURIComponent(siteId))}>New replacement</Button>:undefined}>
  {!rows.length?<p>No replacements recorded.</p>:rows.map(r=><div className="ob-section-title site-replacement" key={r.id}><div><strong>{r.reference} · {r.device}</strong><small>{day(r.reportedOn)}{r.job?` · New job ${r.job.ipo}`:''}</small></div><div className="ob-actions"><StatusBadge tone={tone(r.stage)}>{replacementStages[r.stage]}</StatusBadge><Button variant="secondary" aria-label={`Open ${r.reference}`} onClick={()=>onOpen('?open='+r.id)}>Open</Button></div></div>)}
 </Section>;
}
