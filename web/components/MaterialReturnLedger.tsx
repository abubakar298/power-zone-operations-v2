import {Loader} from '../ui/Loader.js';
import {useEffect,useRef,useState} from 'react';
import {Decimal} from 'decimal.js';
import {api,type Session} from '../api.js';
import {Button} from '../ui/Button.js';
import {FileUpload} from '../ui/FileUpload.js';
import {decimalDisplay} from '../numbers.js';
import {useSave} from '../pages/operations-board/forms.js';
import {useUnsavedChanges,confirmLeaveWorkspace} from '../hooks/useUnsavedChanges.js';
import {dispatchSiteRemovalText,type DispatchDocumentSiteRow} from '../../shared/dispatch-document-status.js';
import {MaterialDocuments} from './MaterialDocuments.js';
import {EvidencePreview} from './EvidencePreview.js';
import {DeleteButton} from '../ui/DeleteButton.js';
const qty=(v:string|null|undefined)=>v==null?'Pending':decimalDisplay(v).replace(/\.00$/,'').replace(/(\.\d)0$/,'$1');
export function MaterialReturnLedger({site,session,onChanged,onBusyChange}:{onBusyChange:(busy:boolean)=>void;site:DispatchDocumentSiteRow;session:Session;onChanged:()=>void}){
 const choices=[...new Map(site.dispatches.flatMap(({dispatch:d,site:s})=>(d.preparationIds??[d.draftId]).map(id=>[id,{id,siteId:s.siteId,label:d.number+' · '+(d.parent?'Parent pool':(d.preparationKinds?.[id]??'issued')+' items')+' · '+d.warehouse} as const]))).values()];
 const [busy,setBusy]=useState(false);
 const [selected,setSelected]=useState(choices[0]?.id??''),[data,setData]=useState<any>(),[error,setError]=useState(''),[revision,setRevision]=useState(0);
 useEffect(()=>{let active=true;setData(undefined);setError('');void api('/material-dispatches/drafts/'+selected+'/return-ledger').then(v=>{if(active)setData(v);}).catch(e=>{if(active)setError(e.message);});return()=>{active=false;};},[selected,revision]);
 return <section className="pz-stack"><label>Issued material ledger<select disabled={busy} value={selected} onChange={e=>{if(confirmLeaveWorkspace())setSelected(e.target.value);}}>{choices.map(c=><option key={c.id} value={c.id}>{c.label}</option>)}</select></label>{error?<p role="alert" className="form-error">{error}</p>:!data?<Loader>Loading QC usage and warehouse returns…</Loader>:<ReturnRecord key={selected+':'+revision} data={data} siteId={choices.find(c=>c.id===selected)!.siteId} session={session} onBusyChange={v=>{setBusy(v);onBusyChange(v);}} onSaved={()=>{setRevision(v=>v+1);onChanged();}}/>}</section>;
}
function ReturnRecord({data,siteId,session,onSaved,onBusyChange}:{onBusyChange:(busy:boolean)=>void;data:any;siteId:string;session:Session;onSaved:()=>void}){
 const uploaded=useRef<{file:File;id:string}|null>(null);
 const [uploading,setUploading]=useState(false);
 const [returning,setReturning]=useState(false),[stock,setStock]=useState<any>(),[counts,setCounts]=useState<Record<string,string>>({}),[note,setNote]=useState(''),[file,setFile]=useState<File>(),[loadError,setLoadError]=useState('');
 const [approvals,setApprovals]=useState<ReturnApprovalList>();
 useEffect(()=>{let active=true;void api<ReturnApprovalList>('/material-dispatches/drafts/'+data.draft.id+'/returns').then(v=>{if(active)setApprovals(v);}).catch(()=>{if(active)setApprovals({canApprove:false,submissions:[]});});return()=>{active=false;};},[data.draft.id]);
 const waiting=approvals?.submissions.some(s=>s.status==='awaiting-approval')??false;
 const post=useSave(session),snapshot=data.draft.snapshot,parent=!!snapshot.parent,rows=data.reconciliation?.rows??[],closed=data.state.status==='closed';
 useEffect(()=>{onBusyChange(uploading||post.busy);},[uploading,post.busy]);
 const dirty=Object.values(counts).some(Boolean)||!!file||!!note;useUnsavedChanges(dirty||uploading||post.busy);
 useEffect(()=>{if(!returning)return;let active=true;void api('/material-dispatches/stock?warehouse='+encodeURIComponent(snapshot.warehouse)).then(v=>{if(active)setStock(v);}).catch(e=>{if(active)setLoadError(e.message);});return()=>{active=false;};},[returning,snapshot.warehouse]);
 async function receive(){
  if(uploading||post.busy)return;
  post.setError('');if(!file||!stock?.authority||stock.authority.state!=='active'){post.setError('Upload the counted, signed Return IGP. The warehouse stock register must be active.');return;}
  if(file.size>15*1024*1024||!['application/pdf','image/png','image/jpeg'].includes(file.type)){post.setError('Choose a signed PDF, PNG or JPEG up to 15 MB.');return;}
  const lines=Object.entries(counts).filter(([,q])=>q!=='').map(([lineKey,quantity])=>{const r=rows.find((v:any)=>v.key===lineKey),p=stock.positions.find((v:any)=>v.itemId===r.itemId&&v.unit===r.unit);return {lineKey,quantity,ledgerRevision:p?.ledgerRevision};});
  if(!lines.length||note.trim().length<3){post.setError('Enter the actual quantities counted on this trip and a verification note.');return;}
  setUploading(true);try{
   const base64=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onerror=()=>reject(Error('The signed file could not be read.'));reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.readAsDataURL(file);});
   if(uploaded.current?.file!==file){const evidence=await api<{id:string}>('/material-dispatches/evidence',{csrf:session.csrfToken,body:{warehouse:snapshot.warehouse,filename:file.name,mediaType:file.type,base64}});uploaded.current={file,id:evidence.id};}
   await post.save('/material-dispatches/receipts',{draftId:data.draft.id,sourceSha256:stock.authority.source_sha256,authorityVersion:stock.authority.version,evidenceId:uploaded.current.id,reason:note,lines,qcUsageVersions:data.reports.map((r:any)=>({siteId:r.site_id,version:r.version}))},()=>{setCounts({});setFile(undefined);setNote('');setReturning(false);onSaved();});
  }catch(e){post.setError((e as Error).message);}finally{setUploading(false);}
 }
 async function decide(action:string){if(note.trim().length<3){post.setError('Enter a closure or review note.');return;}await post.save('/material-dispatches/return-reconciliation',{id:data.draft.id,version:data.state.version,draftVersion:data.draft.version,action,reason:note},()=>{setNote('');onSaved();});}
 return <div className="pz-stack"><header><h3>{data.references.join(' · ')||'Material ledger'}</h3><p>{snapshot.warehouse} · {parent?'Shared Parent DO pool':'Individual site DO'}</p></header>{data.siteRemovals?.map((r:any)=><div key={r.dispatchId+':'+r.siteId}><strong>{r.number} · {snapshot.sites.find((s:any)=>s.siteId===r.siteId)?.siteName}</strong><p className="pz-caption">{dispatchSiteRemovalText(r)}</p></div>)}<p>{parent?'Issued and return balances cover the full Parent pool. This site’s QC usage is shown underneath total use; no per-site issue is invented. Other sites may still be pending.':'Usage is read from QC. Inventory records only material physically counted back at the warehouse.'}</p>
 <div className="pz-table-scroll"><table className="ob-table material-return-table"><thead><tr><th>SR#</th><th>Item / description</th><th>UOM</th><th>{parent?'Pool issued':'Issued'}</th><th>Used</th><th>Expected return</th><th>Already returned</th><th>Outstanding return</th></tr></thead><tbody>{rows.map((r:any,n:number)=>{const siteUsed=data.reports.find((p:any)=>p.site_id===siteId)?.snapshot.lines.find((l:any)=>l.lineKey===r.key)?.used;return <tr key={r.key}><td>{n+1}</td><td><strong>{r.itemId}</strong><small>{r.description}</small></td><td>{r.unit}</td><td>{qty(r.warehouseOut)}</td><td>{qty(r.used)}{parent&&<small>This site: {r.removedSiteIds?.includes(siteId)?'Removed from trip':qty(siteUsed)}</small>}</td><td>{qty(r.expectedReturn)}</td><td>{qty(r.verifiedWarehouseReturn)}</td><td>{qty(r.remaining)}<small>{r.status}</small></td></tr>;})}</tbody></table></div>
 <p>QC quantities are read-only here. Local purchases are handled separately by Accounts.</p>
 <div className="ob-actions"><MaterialDocuments disabled={uploading||post.busy} triggerLabel="Print Return IGP" documents={[{id:data.draft.id,label:'Return IGP · latest ledger',url:'/api/material-dispatches/drafts/'+data.draft.id+'/return-worksheet.pdf?version='+data.draft.version}]}/>{!closed&&!waiting&&<Button variant="secondary" disabled={post.busy||uploading} onClick={()=>setReturning(v=>!v)}>Record counted return & upload signed IGP</Button>}</div>
 <p className="pz-caption">Print the latest sheet for each trip. Actual return stays blank for warehouse counting and signature. Partial returns are allowed. Stock is credited only after the Inventory head approves the signed IGP.</p>
 {approvals&&<ReturnApprovals approvals={approvals} rows={rows} session={session} onDecided={onSaved}/>}
 {!!approvals?.returnedDos?.length&&<ReturnedDos dos={approvals.returnedDos} canDelete={approvals.canApprove} session={session} onDeleted={onSaved}/>}
 {returning&&!closed&&!waiting&&<section className="pz-stack"><h3>Actual return counted this trip</h3>{loadError&&<p role="alert" className="form-error">{loadError}</p>}{!stock&&!loadError?<Loader>Loading current warehouse balances…</Loader>:<>{stock?.authority?.state!=='active'&&<p role="alert">Management must activate this warehouse stock register before returns can be credited.</p>}<div className="pz-table-scroll"><table className="ob-table material-return-table material-return-count-table"><thead><tr><th>SR#</th><th>Item</th><th>UOM</th><th>Actual return</th></tr></thead><tbody>{rows.filter((r:any)=>new Decimal(r.warehouseOut).gt(r.verifiedWarehouseReturn??0)).map((r:any,n:number)=><tr key={r.key}><td>{n+1}</td><td>{r.itemId}</td><td>{r.unit}</td><td><input aria-label={'Actual return '+r.itemId} inputMode="decimal" disabled={post.busy||uploading} value={counts[r.key]??''} onChange={e=>setCounts(old=>({...old,[r.key]:e.target.value}))}/></td></tr>)}</tbody></table></div><label>Signed and stamped Return IGP<FileUpload disabled={post.busy||uploading} accept="application/pdf,image/png,image/jpeg" selectedFiles={file?[file]:[]} onClear={()=>setFile(undefined)} onChange={e=>setFile(e.target.files?.[0])}/></label></>}
 </section>}
 {!closed&&<><label>{returning?'Return verification / review note':'Reconciliation / review note'}<textarea disabled={post.busy||uploading} maxLength={2000} value={note} onChange={e=>setNote(e.target.value)}/></label><div className="ob-actions">{returning&&<Button variant="primary" loading={post.busy||uploading} disabled={uploading||!file||stock?.authority?.state!=='active'} onClick={()=>void receive()}>Send signed IGP to Inventory head</Button>}<Button variant="success" disabled={uploading||post.busy||(!data.reconciliation?.ready||data.linkedReconciliationReady===false)} onClick={()=>void decide('close')}>Close {parent?'Parent DO':'reconciliation'}</Button><Button variant="warning" disabled={post.busy||data.state.status==='management-review'} onClick={()=>void decide('review')}>Send to Management for review</Button>{data.management&&data.state.status==='management-review'&&<><Button variant="warning" disabled={post.busy||uploading} onClick={()=>void decide('return')}>Return for correction</Button><Button variant="danger" disabled={post.busy||uploading} onClick={()=>void decide('accept-variance')}>Accept variance & close ledger</Button></>}</div>{(!data.reconciliation?.ready||data.linkedReconciliationReady===false)&&<small>Close is available once QC usage and all counted returns balance across this DO’s linked ledgers. No Return IGP is needed when no material is due back.</small>}</>}
 {closed&&<p role="status">Reconciliation closed. Records are preserved.</p>}{data.state.status==='management-review'&&<p role="status">Awaiting Management review. No shortage has been written off.</p>}{post.error&&<p role="alert" className="form-error">{post.error}</p>}
 {!!data.dispatch.receipts.length&&<section className="pz-stack"><h3>Verified return IGPs</h3>{data.dispatch.receipts.map((r:any)=><EvidencePreview key={r.id} url={'/api/material-dispatches/evidence/'+r.evidenceId} title={r.reference}/>)}</section>}
 </div>;
}
/** User rule (22 Dec 2026): once everything on a cancelled or delayed site's DO is back, the Inventory
 * head deletes the DO, and Operations can then cancel the site or plan it again. */
function ReturnedDos({dos,canDelete,session,onDeleted}:{dos:{id:string;number:string;blocker:string|null}[];canDelete:boolean;session:Session;onDeleted:()=>void}){
 const post=useSave(session),[reason,setReason]=useState('');useUnsavedChanges(!!reason.trim()||post.busy);
 const ready=dos.filter(d=>!d.blocker);
 async function remove(id:string){if(reason.trim().length<3){post.setError('Enter the reason for deleting this DO.');return;}await post.save('/material-dispatches/issued/'+id+'/delete-returned',{reason},()=>{setReason('');onDeleted();});}
 return <section className="pz-stack" aria-label="Returned DO"><h3>Delete the returned DO</h3>
  {dos.filter(d=>d.blocker).map(d=><p key={d.id}><strong>{d.number}</strong> cannot be deleted yet: {d.blocker}.</p>)}
  {!!ready.length&&<p role="status">All material on {ready.map(d=>d.number).join(', ')} is back in the warehouse. {canDelete?'Delete the DO so Operations can cancel the site or plan it again. Its signed copy and stock history stay saved.':'Waiting for the Inventory head to delete the DO.'}</p>}
  {canDelete&&!!ready.length&&<><label>Reason for deleting the DO<textarea disabled={post.busy} maxLength={2000} value={reason} onChange={e=>{setReason(e.target.value);post.setError('');}}/></label>
   <div className="ob-actions">{ready.map(d=><DeleteButton labelled label={`Delete ${d.number}`} key={d.id} loading={post.busy} disabled={post.busy} onClick={()=>void remove(d.id)}/>)}</div></>}
  {post.error&&<p role="alert" className="form-error">{post.error}</p>}
 </section>;
}
type ReturnApprovalList={canApprove:boolean;returnedDos?:{id:string;number:string;blocker:string|null}[];submissions:{id:string;evidenceId:string;reason:string;lines:{lineKey:string;quantity:string}[];submittedAt:string;submittedBy:string;status:'awaiting-approval'|'approved'|'rejected';decisionReason:string|null;decidedAt:string|null;decidedBy:string|null;receiptNumber:string|null}[]};
const when=(v:string)=>new Date(v).toLocaleString('en-GB',{day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'});
const statusLabel={'awaiting-approval':'Waiting for Inventory head','approved':'Approved · stock credited','rejected':'Rejected · not credited'} as const;
/** Owner rule (27 Nov 2026): a counted, signed Return IGP waits here until the Inventory head
 * approves it into stock or rejects it with a reason. */
function ReturnApprovals({approvals,rows,session,onDecided}:{approvals:ReturnApprovalList;rows:any[];session:Session;onDecided:()=>void}){
 const post=useSave(session),[reason,setReason]=useState('');useUnsavedChanges(!!reason.trim()||post.busy);
 if(!approvals.submissions.length)return null;
 const pending=approvals.submissions.find(s=>s.status==='awaiting-approval');
 async function decide(decision:'approve'|'reject'){if(!pending)return;if(reason.trim().length<3){post.setError(decision==='approve'?'Enter an approval note.':'Enter the reason for rejecting this count.');return;}await post.save('/material-dispatches/receipts/decisions',{submissionId:pending.id,decision,reason},()=>{setReason('');onDecided();});}
 const item=(key:string)=>rows.find((r:any)=>r.key===key);
 return <section className="pz-stack"><h3>Returned-material IGPs</h3>
  {pending&&<p role="status">{approvals.canApprove?'This counted return is waiting for your approval. Approving credits the counted quantities to warehouse stock.':'Waiting for the Inventory head to approve. Stock is not credited yet.'}</p>}
  <div className="pz-table-scroll"><table className="ob-table material-return-table return-approval-table"><thead><tr><th>SR#</th><th>Status</th><th>Counted return</th><th>Counted by</th><th>Decision</th><th>Signed IGP</th></tr></thead><tbody>{approvals.submissions.map((s,n)=><tr key={s.id}><td>{n+1}</td>
   <td><strong>{statusLabel[s.status]}</strong>{s.receiptNumber&&<small>{s.receiptNumber}</small>}</td>
   <td>{s.lines.map(l=><div key={l.lineKey}><strong>{item(l.lineKey)?.itemId??'Returned item'} · {qty(l.quantity)} {item(l.lineKey)?.unit??''}</strong></div>)}<small>{s.reason}</small></td>
   <td><strong>{s.submittedBy}</strong><small>{when(s.submittedAt)}</small></td>
   <td>{s.decidedBy?<><strong>{s.decidedBy}</strong><small>{when(s.decidedAt!)}</small><small>{s.decisionReason}</small></>:<strong>Pending</strong>}</td>
   <td><EvidencePreview url={'/api/material-dispatches/evidence/'+s.evidenceId} title={'Signed Return IGP '+(n+1)} label="View"/></td></tr>)}</tbody></table></div>
  {pending&&approvals.canApprove&&<><label>Inventory head note<textarea disabled={post.busy} maxLength={2000} value={reason} onChange={e=>setReason(e.target.value)}/></label>
   <div className="ob-actions"><Button variant="success" loading={post.busy} disabled={post.busy} onClick={()=>void decide('approve')}>Approve & credit stock</Button><Button variant="danger" disabled={post.busy} onClick={()=>void decide('reject')}>Reject count</Button></div></>}
  {post.error&&<p role="alert" className="form-error">{post.error}</p>}
 </section>;
}
