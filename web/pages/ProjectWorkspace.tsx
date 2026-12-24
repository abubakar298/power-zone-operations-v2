import {Loader} from '../ui/Loader.js';
import {BackStep} from '../components/BackStep.js';
import {recentFirst} from '../../shared/recent-records.js';
import {ProjectDocumentActions} from '../components/ProjectDocumentActions.js';
import type {Session} from '../api.js';
import {useEffect,useState} from 'react';
import {usePageChoice} from '../navigation/page-steps.js';
import {api} from '../api.js';
import {Button} from '../ui/Button.js';
import {StatusBadge} from '../ui/StatusBadge.js';
import {LibraryDocumentPreview} from '../components/LibraryDocumentPreview.js';
import {displayDateTime} from '../../server/display/dates.js';
import {ProjectFileView} from '../components/ProjectFileView.js';
export const familyLabel=(value:string)=>({'solar-hybrid':'Solar Hybrid','bess-only':'BESS Only / UPS with Installation','direct-product':'Direct Product Sale','ci-bess':'C&I BESS'} as Record<string,string>)[value]??value;
export function ProjectWorkspace({projectKey,onBack,onOpen,session}:{projectKey:string;onBack:()=>void;onOpen:(task:any)=>void;session:Session}) {
 const [data,setData]=useState<any>(),[error,setError]=useState(''),[tab,setTab]=usePageChoice('projectTab',null,'Overview'),[preview,setPreview]=useState<any>();
 useEffect(()=>{let alive=true;setData(undefined);setError('');setPreview(undefined);api(`/coordinator/project?key=${encodeURIComponent(projectKey)}`).then(r=>{if(alive)setData(r)}).catch(e=>{if(alive)setError(e.message)});return()=>{alive=false}},[projectKey]);
 if(preview)return <LibraryDocumentPreview document={{...preview,pdfUrl:preview.pdf_url}} stage={preview.stage??'Saved version'} onBack={()=>setPreview(undefined)}/>;
 return <section className="pz-panel pz-stack" aria-busy={!data&&!error}>
 <div className="project-heading"><div><h2>Project Workspace</h2>{data&&<p><strong>{data.customer?.name??'Customer not entered'}</strong> · {data.site?.name}</p>}</div><BackStep onBack={onBack}/></div>
 {error&&<p role="alert" className="form-error">{error}</p>}{!data&&!error&&<Loader>Loading project documents and history…</Loader>}
 {data&&<><div className="pz-action-row project-tabs" role="group" aria-label="Project sections">{['Overview','Project file','Documents','Activity','Site Details'].map(t=><Button key={t} variant="neutral" aria-pressed={tab===t} onClick={()=>setTab(t)}>{t}</Button>)}</div>
 {tab==='Overview'&&<><h3>Project overview</h3><dl className="project-facts"><div><dt>Solution family</dt><dd>{data.families.map(familyLabel).join(' · ')}</dd></div><div><dt>Current workflow stage</dt><dd>{data.tasks.length?[...new Set(data.tasks.map((t:any)=>t.stage))].join(' · '):'No pending task'}</dd></div><div><dt>Responsible person / team</dt><dd>{data.tasks.length?[...new Set(data.tasks.map((t:any)=>t.responsibility))].join(' · '):'No pending responsibility'}</dd></div><div><dt>Documents</dt><dd>{data.documents.length} saved records / versions</dd></div></dl>
 <p>Approvals apply to the exact saved document version. Open Activity for recorded decisions and reasons.</p></>}
 {tab==='Project file'&&<ProjectFileView stages={data.file??[]} onPreview={(id)=>{const d=data.documents.find((x:any)=>x.id===id);if(!d?.pdf_url)return false;setPreview(d);return true;}}/>}
 {tab==='Documents'&&<><h3>Saved documents & versions</h3><div className="pz-table-scroll"><table className="pz-table project-documents-table"><thead><tr><th>Document</th><th>Type / version</th><th>Saved by / date</th><th>Actions</th></tr></thead><tbody>{recentFirst(data.documents).map((d:any)=><tr key={d.id}><td>{d.number||'Survey draft'}</td><td>{d.type} · {d.version}<br/><StatusBadge tone={d.stage==='Approved'||d.stage==='Issued'?'success':'pending'}>{d.stage}</StatusBadge>{d.version_status&&<><br/><span>{d.version_status}</span></>}{d.status_explanation&&<small>{d.status_explanation}</small>}</td><td>{d.actor}<br/>{displayDateTime(d.created_at)}</td><td>{session.user.role==='Coordinator'?<ProjectDocumentActions record={d} session={session} onOpen={onOpen} onPreview={()=>setPreview(d)}/>:<div className="pz-action-row">{(d.pdf_url||d.resource==='draft')&&<Button variant="neutral" onClick={async()=>{if(d.resource==='draft'){try{const drafts=await api<any>('/boqs/drafts');const saved=drafts.drafts.find((x:any)=>x.id===d.id);if(!saved)throw new Error('Saved survey draft is no longer available.');setPreview({...d,inputs:saved.inputs});}catch(e){setError((e as Error).message)}}else setPreview(d)}}>Preview / download</Button>}<Button variant="secondary" onClick={()=>onOpen(d.task)}>{d.type==='C&I proposal'?'Open current workflow':'Open workflow'}</Button>{d.type==='IPO / PT'&&<a className="pz-button pz-button--neutral" href={`/api/orders/${d.id}/peachtree.pdf`}>Download PT</a>}</div>}</td></tr>)}</tbody></table></div>
 <h3>Survey, customer approval & supporting attachments</h3>{data.attachments.length?<ul className="project-attachments">{data.attachments.map((a:any)=><li key={a.id}><a href={a.url} className="pz-button pz-button--neutral">Download {a.filename}</a><span>{a.type} · {displayDateTime(a.created_at)}</span></li>)}</ul>:<p>No attachments linked to your permitted project records.</p>}</>}
 {tab==='Activity'&&<><h3>Project activity · oldest first</h3><ol className="project-timeline">{data.events.map((e:any)=><li key={e.id}><strong>{e.action}</strong><p>{e.document||'Survey draft'} · Version {e.version??'—'}</p><small>{e.actor} · {displayDateTime(e.at)} (Pakistan time)</small>{e.reason&&<p>{e.reason}</p>}{e.approver&&<p>Actual approver: {e.approver} · Method: {e.approval_method??"Not available"} · Decision date: {e.decision_at?displayDateTime(e.decision_at):"Not available"} · Recorded by: {e.actor}</p>}</li>)}</ol></>}
 {tab==='Site Details'&&<><h3>Customer & site details</h3><dl className="project-facts">{[['Customer',data.customer?.name],['Customer code',data.customer?.id!=null?String(data.customer.id).padStart(4,'0'):null],['Customer short ID',data.customer?.short_code],['Contact person',data.customer?.contact_person],['Phone',data.customer?.phone],['Email',data.customer?.email],['Customer address',data.customer?.address],['Site',data.site?.name],['Site code',data.site?.code],['Site number',data.site?.site_number!=null?String(data.site.site_number).padStart(3,'0'):null],['Site location',data.site?.location],['Site status',data.site?.status]].map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value||'Not recorded'}</dd></div>)}</dl></>}
 </>}
 </section>;
}

