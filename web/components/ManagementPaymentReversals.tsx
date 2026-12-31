import {Loader} from '../ui/Loader.js';
import {useCallback,useEffect,useState} from 'react';
import {api,type Session} from '../api.js';
import {Button} from '../ui/Button.js';
import {Field} from '../ui/Field.js';
import {FinancialValue} from '../ui/FinancialValue.js';

/** A recorded payment Accounts asks to take back (migration 339). */
type PendingReversal={id:string;reason:string;requestedBy:string;requestedAt:string;invoice:string;site:string;ipo:string;customer:string;invoiceType:string|null;amount:string;transactionId:string;paymentDate:string;recordedAt:string;outstandingNow:string|null;outstandingAfter:string|null};

/** Management queue of payment reversals: loaded on open and after each decision. */
export function usePaymentReversalApprovals(enabled:boolean){
 const [rows,setRows]=useState<PendingReversal[]>(),[error,setError]=useState(''),[revision,setRevision]=useState(0);
 useEffect(()=>{if(!enabled)return;let active=true;void api<{requests:PendingReversal[]}>('/accounts-workspace/payment-reversals/pending').then(v=>{if(active){setRows(v.requests);setError('');}}).catch(e=>{if(active)setError((e as Error).message);});return()=>{active=false;};},[enabled,revision]);
 return {rows,error,reload:useCallback(()=>setRevision(v=>v+1),[])};
}
export function PaymentReversalBucket({count,selected,onSelect}:{count?:number;selected:boolean;onSelect:()=>void}){
 return <button type="button" className={`stage-card${selected?' selected':''}`} aria-expanded={selected} aria-controls="management-payment-reversals" onClick={onSelect}><span>Payment reversals</span><strong>{count??'—'}</strong><small>Payments recorded by mistake · awaiting your approval</small></button>;
}
const balance=(value:string|null)=>value===null?'Not recorded':<FinancialValue places={0} value={value}/>;
export function PaymentReversalQueue({session,rows,error,onDecided}:{session:Session;rows?:PendingReversal[];error:string;onDecided:()=>void}){
 const [open,setOpen]=useState(''),[notes,setNotes]=useState(''),[busy,setBusy]=useState(false),[failure,setFailure]=useState(''),[notice,setNotice]=useState('');
 async function decide(row:PendingReversal,decision:'Approved'|'Returned'){
  if(busy)return;setBusy(true);setFailure('');
  try{await api(`/accounts-workspace/payment-reversals/${row.id}/decision`,{csrf:session.csrfToken,body:{decision,notes:notes.trim()}});
   setNotice(decision==='Approved'?`${row.invoice}: payment reversed. The invoice is outstanding again.`:`${row.invoice}: returned to ${row.requestedBy}. The payment stays recorded.`);setOpen('');onDecided();}
  catch(e){setFailure((e as Error).message);}finally{setBusy(false);}
 }
 return <section id="management-payment-reversals" className="pz-panel pz-stack" aria-label="Payment reversals awaiting approval">
  <h2>Payment reversals awaiting approval</h2>
  {notice&&<p role="status" className="ob-success">{notice}</p>}{error&&<p role="alert" className="form-error">{error}</p>}
  {!rows?!error&&<Loader>Loading payment reversals…</Loader>:!rows.length?<p>No payment reversals are waiting for approval.</p>:
  <div className="pz-table-scroll"><table className="master-table pz-item-prices"><thead><tr><th>SR#</th><th>Invoice / site</th><th>Payment</th><th className="num">Payment · PKR</th><th className="num">Outstanding now</th><th className="num">After approval</th><th>Requested by</th><th>Decision</th></tr></thead><tbody>
   {rows.map((row,index)=><tr key={row.id} className="pz-top-aligned-row">
    <td>{index+1}</td>
    <td><span className="pz-quotation-price-primary">{row.invoice}</span><small className="pz-quotation-price-note">{[row.site,row.ipo,row.invoiceType,row.customer].filter(Boolean).join(' · ')}</small></td>
    <td><span className="pz-quotation-price-primary">{row.transactionId}</span><small className="pz-quotation-price-note">Paid {row.paymentDate} · recorded {new Date(row.recordedAt).toLocaleDateString()}</small></td>
    <td className="num"><span className="pz-quotation-price-primary">{balance(row.amount)}</span></td>
    <td className="num"><span className="pz-quotation-price-primary">{balance(row.outstandingNow)}</span></td>
    <td className="num"><span className="pz-quotation-price-primary"><strong>{balance(row.outstandingAfter)}</strong></span></td>
    <td><span className="pz-quotation-price-primary">{row.requestedBy}</span><small className="pz-quotation-price-note">{new Date(row.requestedAt).toLocaleString()}</small><small className="pz-quotation-price-note">{row.reason}</small></td>
    <td>{open!==row.id?<Button variant="secondary" aria-label={`Review reversal for ${row.invoice}`} onClick={()=>{setOpen(row.id);setNotes('');setFailure('');setNotice('');}}>Review</Button>:<div className="pz-stack" style={{minWidth:'13rem'}}>
     <Field id={'reversal-notes-'+row.id} label="Reason (required to return)"><textarea id={'reversal-notes-'+row.id} maxLength={1000} value={notes} disabled={busy} onChange={e=>setNotes(e.target.value)}/></Field>
     {failure&&<p role="alert" className="form-error">{failure}</p>}
     <div className="pz-action-row"><Button variant="success" loading={busy} onClick={()=>void decide(row,'Approved')}>Approve reversal</Button><Button variant="warning" disabled={busy||notes.trim().length<3} onClick={()=>void decide(row,'Returned')}>Return</Button><Button variant="neutral" disabled={busy} onClick={()=>setOpen('')}>Close</Button></div>
    </div>}</td>
   </tr>)}
  </tbody></table></div>}
 </section>;
}
