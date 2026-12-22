import {Loader} from '../ui/Loader.js';
import {useCallback,useEffect,useState} from 'react';
import {api,type Session} from '../api.js';
import {Button} from '../ui/Button.js';
import {Field} from '../ui/Field.js';
import {money} from '../numbers.js';

/** A price Coordination entered for an item added for quotations, waiting for Management (migration 325). */
export type PendingItemPrice={id:string;key:string;description:string;unit:string;basis:'Buying'|'Selling';price:string;currentPrice:string|null;requested_by:string;requested_at:string};

/** Management queue of item prices: loaded on open and after each decision. */
export function useItemPriceApprovals(enabled:boolean){
 const [rows,setRows]=useState<PendingItemPrice[]>(),[error,setError]=useState(''),[revision,setRevision]=useState(0);
 useEffect(()=>{if(!enabled)return;let active=true;void api<{requests:PendingItemPrice[]}>('/masters/item-price-requests/pending').then(v=>{if(active){setRows(v.requests);setError('');}}).catch(e=>{if(active)setError((e as Error).message);});return()=>{active=false;};},[enabled,revision]);
 return {rows,error,reload:useCallback(()=>setRevision(v=>v+1),[])};
}
export function ItemPriceBucket({count,selected,onSelect}:{count?:number;selected:boolean;onSelect:()=>void}){
 return <button type="button" className={`stage-card${selected?' selected':''}`} aria-expanded={selected} aria-controls="management-item-prices" onClick={onSelect}><span>Item prices</span><strong>{count??'—'}</strong><small>Prices entered for quotation items · awaiting your approval</small></button>;
}
export function ItemPriceQueue({session,rows,error,onDecided}:{session:Session;rows?:PendingItemPrice[];error:string;onDecided:()=>void}){
 const [open,setOpen]=useState(''),[reason,setReason]=useState(''),[busy,setBusy]=useState(false),[failure,setFailure]=useState(''),[notice,setNotice]=useState('');
 async function decide(row:PendingItemPrice,decision:'Approved'|'Rejected'){
  if(busy)return;setBusy(true);setFailure('');
  try{await api(`/masters/item-price-requests/${row.id}/decision`,{csrf:session.csrfToken,body:{decision,reason:reason.trim()}});
   setNotice(decision==='Approved'?`${row.key}: ${row.basis.toLowerCase()} price ${money(row.price)} approved. New quotations can use it.`:`${row.key}: price rejected and returned to ${row.requested_by} with your reason.`);setOpen('');onDecided();}
  catch(e){setFailure((e as Error).message);}finally{setBusy(false);}
 }
 return <section id="management-item-prices" className="pz-panel pz-stack" aria-label="Item prices awaiting approval">
  <h2>Item prices awaiting approval</h2>
  <p className="pz-caption">Buying prices receive the standard markup in quotations; selling prices (items saved before 14 December) are quoted as entered. An item cannot be used in a quotation until it has an approved price.</p>
  {notice&&<p role="status" className="ob-success">{notice}</p>}{error&&<p role="alert" className="form-error">{error}</p>}
  {!rows?<Loader>Loading item prices…</Loader>:!rows.length?<p>No item prices are waiting for approval.</p>:
  <div className="pz-table-scroll"><table className="master-table pz-item-prices"><thead><tr><th>SR#</th><th>Item ID</th><th>Price type</th><th className="num">Approved now</th><th className="num">Proposed</th><th>Requested by</th><th>Decision</th></tr></thead><tbody>
   {rows.map((row,index)=><tr key={row.id} className="pz-top-aligned-row">
    <td>{index+1}</td>
    <td><span className="pz-quotation-price-primary">{row.key}</span><small className="pz-quotation-price-note">{row.description}</small></td>
    <td><span className="pz-quotation-price-primary">{row.basis}</span><small className="pz-quotation-price-note">PKR per {row.unit}, before tax</small></td>
    <td className="num"><span className="pz-quotation-price-primary">{row.currentPrice===null?'None':money(row.currentPrice)}</span></td>
    <td className="num"><span className="pz-quotation-price-primary"><strong>{money(row.price)}</strong></span></td>
    <td><span className="pz-quotation-price-primary">{row.requested_by}</span><small className="pz-quotation-price-note">{new Date(row.requested_at).toLocaleString()}</small></td>
    <td>{open!==row.id?<Button variant="secondary" aria-label={`Review price for ${row.key}`} onClick={()=>{setOpen(row.id);setReason('');setFailure('');setNotice('');}}>Review</Button>:<div className="pz-stack">
     <Field id={'item-price-reason-'+row.id} label="Reason (required to reject)"><textarea id={'item-price-reason-'+row.id} maxLength={1000} value={reason} disabled={busy} onChange={e=>setReason(e.target.value)}/></Field>
     {failure&&<p role="alert" className="form-error">{failure}</p>}
     <div className="pz-action-row"><Button variant="success" loading={busy} onClick={()=>void decide(row,'Approved')}>Approve price</Button><Button variant="warning" disabled={busy||reason.trim().length<3} onClick={()=>void decide(row,'Rejected')}>Reject</Button><Button variant="neutral" disabled={busy} onClick={()=>setOpen('')}>Close</Button></div>
    </div>}</td>
   </tr>)}
  </tbody></table></div>}
 </section>;
}
