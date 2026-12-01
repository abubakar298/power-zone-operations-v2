import {useCallback,useEffect,useState} from 'react';
import {api,type Session} from '../../api.js';
import {Button} from '../../ui/Button.js';
import {Field} from '../../ui/Field.js';
import {Editor,Section,useSave} from './forms.js';
import {bucket,day,type Access,type Site} from './types.js';
import {intimationReasons,intimationChannels,intimationStages,intimationReasonLabel,intimationChannelLabel,blockedDays,karachiToday,type IntimationRecord,type IntimationReason,type IntimationChannel} from '../../../shared/operations-intimation.js';

/** "Client intimation" on the site page: the client asked to start work, but a blocker stops it. */
export function SiteIntimation({site,access,session,onChanged}:{site:Site;access:Access;session:Session;onChanged:()=>void}){
 const [history,setHistory]=useState<IntimationRecord[]>(),[error,setError]=useState(''),[editor,setEditor]=useState<'record'|'clear'|null>(null);
 const path=`/operations-board/sites/${encodeURIComponent(site.id)}/intimations`;
 const load=useCallback(async()=>{try{setHistory((await api<{history:IntimationRecord[]}>(path)).history);setError('');}catch(e){setError((e as Error).message);}},[path]);
 useEffect(()=>{void load();},[load]);
 const editorRole=['owner','head','lead'].includes(access.kind),open=history?.find(r=>!r.clearedAt),past=history?.filter(r=>r.clearedAt)??[];
 const eligible=site.cancelled!==true&&intimationStages.includes(bucket(site));
 if(!history&&!error)return null;
 if(!open&&!past.length&&!(editorRole&&eligible))return null;
 function done(){setEditor(null);void load();onChanged();}
 const action=editorRole&&!editor?open?<Button variant="neutral" onClick={()=>setEditor('clear')}>Clear blocker</Button>:eligible?<Button variant="neutral" onClick={()=>setEditor('record')}>Record client intimation</Button>:undefined:undefined;
 return <Section title="Client intimation" action={action}>
  {error&&<p role="alert" className="form-error">{error}</p>}
  {open?<div className="pz-stack">
   <p>The client asked to start work, but it is blocked. This site shows under <strong>Intimated but Blocked</strong> until the blocker is cleared.</p>
   <div className="ob-facts">
    <div><span>Blocker</span><strong>{intimationReasonLabel(open)}</strong></div>
    <div><span>Client intimated on</span><strong>{day(open.intimatedOn)}</strong><small>{intimationChannelLabel(open.channel)}</small></div>
    <div><span>Blocked for</span><strong>{daysText(blockedDays(open.intimatedOn))}</strong></div>
    <div><span>Recorded by</span><strong>{open.recordedBy}</strong><small>{day(open.recordedAt)}</small></div>
   </div>
   {editor==='clear'&&<ClearForm path={`${path}/${encodeURIComponent(open.id)}/clear`} session={session} onSaved={done} onCancel={()=>setEditor(null)}/>}
  </div>:editor==='record'?<RecordForm path={path} session={session} onSaved={done} onCancel={()=>setEditor(null)}/>:<p>Record it here when the client asks for delivery or installation but the work cannot be aligned yet, for example because the site is not ready.</p>}
  {past.length>0&&<div className="pz-stack"><h3>Earlier blockers</h3>{past.map(r=><article className="ob-history" key={r.id}><strong>{intimationReasonLabel(r)}</strong><small>Client intimated {day(r.intimatedOn)} by {intimationChannelLabel(r.channel)} · recorded by {r.recordedBy} on {day(r.recordedAt)}</small><small>Cleared by {r.clearedBy} on {day(r.clearedAt)}{r.clearNote?` · ${r.clearNote}`:''}</small></article>)}</div>}
 </Section>;
}
const daysText=(days:number)=>days===0?'Since today':`${days} ${days===1?'day':'days'}`;
function RecordForm({path,session,onSaved,onCancel}:{path:string;session:Session;onSaved:()=>void;onCancel:()=>void}){
 const today=karachiToday(),[date,setDate]=useState(today),[channel,setChannel]=useState<IntimationChannel>('whatsapp'),[reason,setReason]=useState<IntimationReason>('site-not-ready'),[detail,setDetail]=useState(''),[dirty,setDirty]=useState(false),post=useSave(session);
 const change=<T,>(set:(value:T)=>void)=>(value:T)=>{set(value);setDirty(true);};
 return <Editor dirty={dirty} busy={post.busy} error={post.error} label="Save blocker" onCancel={onCancel} onSubmit={()=>void post.save(path,{intimatedOn:date,channel,reason,detail:reason==='other'?detail:''},onSaved)}>
  <div className="pz-form-grid">
   <Field id="ob-intimated-on" label="Client intimated on"><input id="ob-intimated-on" type="date" required max={today} value={date} onChange={e=>change(setDate)(e.target.value)}/></Field>
   <Field id="ob-intimated-by" label="How the client got in touch"><select id="ob-intimated-by" value={channel} onChange={e=>change(setChannel)(e.target.value as IntimationChannel)}>{intimationChannels.map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></Field>
   <Field id="ob-intimation-reason" label="What is blocking the work"><select id="ob-intimation-reason" value={reason} onChange={e=>change(setReason)(e.target.value as IntimationReason)}>{intimationReasons.map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></Field>
   {reason==='other'&&<Field id="ob-intimation-other" label="Describe the blocker"><input id="ob-intimation-other" required minLength={3} maxLength={500} value={detail} onChange={e=>change(setDetail)(e.target.value)}/></Field>}
  </div>
 </Editor>;
}
function ClearForm({path,session,onSaved,onCancel}:{path:string;session:Session;onSaved:()=>void;onCancel:()=>void}){
 const [note,setNote]=useState(''),post=useSave(session);
 return <Editor dirty={!!note} busy={post.busy} error={post.error} label="Clear blocker" onCancel={onCancel} onSubmit={()=>void post.save(path,{note},onSaved)}>
  <p>The site goes back to its normal stage. This record stays in the site's history.</p>
  <Field id="ob-intimation-clear" label="What changed (optional)"><input id="ob-intimation-clear" maxLength={500} value={note} onChange={e=>setNote(e.target.value)}/></Field>
 </Editor>;
}
