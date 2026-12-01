import {useEffect,useState} from 'react';
import {Button} from '../ui/Button.js';
// The green "done" message at the top right. Any screen shows it with showActionDone (web/action-feedback.ts),
// and web/workflow-feedback.ts shows it after the portal's main actions. The time underneath tells the user
// when it was saved; the message stays a little longer so it is not missed.
export function WorkflowToast(){
 const [notice,setNotice]=useState<{message:string;sequence:number;at:string}|null>(null);
 useEffect(()=>{const receive=(event:any)=>setNotice({message:event.detail.message,sequence:Date.now(),at:new Date().toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})});window.addEventListener('pz:workflow-completed',receive);return()=>window.removeEventListener('pz:workflow-completed',receive);},[]);
 useEffect(()=>{if(!notice)return;const timer=window.setTimeout(()=>setNotice(null),8000);return()=>window.clearTimeout(timer);},[notice]);
 return <div className="pz-workflow-toast-region" aria-live="polite" aria-atomic="true">{notice&&<div className="pz-workflow-toast" key={notice.sequence}><span aria-hidden="true">✓</span><span>{notice.message}<small>Done at {notice.at}</small></span><Button variant="neutral" aria-label="Dismiss notification" onClick={()=>setNotice(null)}>×</Button></div>}</div>;
}
