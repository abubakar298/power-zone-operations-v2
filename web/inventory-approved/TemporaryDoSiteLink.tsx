import {useRef,useState} from 'react';
import {api,type Session} from '../api.js';
import {Button} from '../ui/Button.js';
import {Field} from '../ui/Field.js';
import {SearchPickField} from './SearchPickField.js';

export type TemporaryDoLink={linkId:string;ipoId:string;ipo:string;siteName:string;linkedAt:string;replacedBy:{dispatchId:string;number:string}|null};
type Candidate={sourceKind:'store-boq'|'linked-ipo';basisId:string;siteId:string;registeredSiteId?:string;ipo:string|null;orderNumber?:string;siteName:string;customer:string};
const key=(c:Candidate)=>`${c.sourceKind}:${c.basisId}:${c.siteId}`;

/** Temporary DO → proper DO. Inventory links a TMP-OGP to the site it delivered to; that site then
 * stays open in Material issuance (even after Operations marks it delivered) until its proper DO
 * replaces the temporary DO. The temporary DO itself never posts stock. */
export function TemporaryDoSiteLink({documentId,number,link,canLink,session,onChanged}:{documentId:string;number:string;link?:TemporaryDoLink;canLink:boolean;session:Session;onChanged:(link:TemporaryDoLink|undefined,message:string)=>void}){
 const [open,setOpen]=useState(false),[candidates,setCandidates]=useState<Candidate[]>(),[choice,setChoice]=useState(''),[reason,setReason]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const request=useRef<{choice:string;key:string}|null>(null);
 async function start(){setOpen(true);setError('');setChoice('');setReason('');if(link)return;setCandidates(undefined);try{setCandidates((await api<{sites:Candidate[]}>(`/material-dispatches/temporary-documents/${documentId}/site-candidates`)).sites);}catch(e){setError((e as Error).message);}}
 async function save(){
  const selected=candidates?.find(c=>key(c)===choice);if(!selected||busy)return;
  if(request.current?.choice!==choice)request.current={choice,key:crypto.randomUUID()};
  setBusy(true);setError('');
  try{const saved=await api<{doLink:TemporaryDoLink}>(`/material-dispatches/temporary-documents/${documentId}/site-link`,{csrf:session.csrfToken,body:{requestKey:request.current.key,sourceKind:selected.sourceKind,basisId:selected.basisId,siteId:selected.siteId}});request.current=null;setOpen(false);onChanged(saved.doLink,`${number} is linked to ${saved.doLink.ipo} · ${saved.doLink.siteName}. Make its proper DO in Material issuance.`);}
  catch(e){setError((e as Error).message);}finally{setBusy(false);}
 }
 async function remove(){
  if(busy||reason.trim().length<3){setError('Give a reason of at least 3 characters.');return;}
  setBusy(true);setError('');
  try{await api(`/material-dispatches/temporary-documents/${documentId}/site-link/remove`,{csrf:session.csrfToken,body:{reason}});setOpen(false);onChanged(undefined,`${number} is no longer linked to a site.`);}
  catch(e){setError((e as Error).message);}finally{setBusy(false);}
 }
 if(!open)return canLink&&!link?.replacedBy?<Button variant="neutral" onClick={()=>void start()}>{link?'Remove site link':'Link to site'}</Button>:null;
 return <div className="temporary-do-link-panel">
  {link?<Field id={`temporary-unlink-${documentId}`} label={`Reason for removing the link to ${link.ipo}`}><input id={`temporary-unlink-${documentId}`} value={reason} onChange={e=>setReason(e.target.value)} placeholder="For example: linked to the wrong site"/></Field>
   :<div className="pz-field"><label htmlFor={`temporary-site-${documentId}`}>Site this temporary DO delivered to</label>
    <SearchPickField id={`temporary-site-${documentId}`} disabled={busy||!candidates} value={choice} onSelect={setChoice} placeholder={candidates?'Search IPO, site or customer':'Loading sites…'} emptyText="No open site without a proper DO matches this search."
     options={(candidates??[]).map(c=>({value:key(c),primary:c.ipo??'IPO not recorded',detail:c.siteName,secondary:[c.customer,c.orderNumber?'Order '+c.orderNumber:''].filter(Boolean).join(' · ')}))}/></div>}
  {error&&<p role="alert" className="form-error">{error}</p>}
  <div className="temporary-document-row-actions">{link?<Button variant="primary" disabled={busy} onClick={()=>void remove()}>Remove link</Button>:<Button variant="primary" disabled={busy||!choice} onClick={()=>void save()}>Save site link</Button>}<Button variant="neutral" disabled={busy} onClick={()=>setOpen(false)}>Cancel</Button></div>
 </div>;
}

/** One line under the temporary document: which site it covers and whether its proper DO exists. */
export function temporaryDoLinkText(link:TemporaryDoLink){
 return `${link.ipo} · ${link.siteName} · ${link.replacedBy?'Replaced by '+link.replacedBy.number:'Waiting for the proper DO'}`;
}
