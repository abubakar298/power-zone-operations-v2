import {useState} from 'react';
import {api} from '../api.js';
import {Button} from '../ui/Button.js';
import {Field} from '../ui/Field.js';
import {FinancialValue} from '../ui/FinancialValue.js';
import {invoiceType} from '../../shared/accounts-invoice-display.js';
import {useUnsavedChanges,confirmLeaveWorkspace} from '../hooks/useUnsavedChanges.js';
import {AccountsRecordDialog} from './AccountsRecordDialog.js';
import {reversalFor} from './payment-reversal-state.js';

/** Accounts asks Management to take back one recorded payment of this invoice. */
export function PaymentReversalDialog({invoice,data,onClose,onSaved}:{invoice:any;data:any;onClose:()=>void;onSaved:(message:string)=>void|Promise<void>}){
 const payments=(data.receipts??[]).filter((r:any)=>invoice.receiptIds?.includes(r.id)),open=payments.filter((r:any)=>reversalFor(data,r.id)?.status!=='Awaiting Management');
 const [receiptId,setReceiptId]=useState<string>(open.length===1?open[0].id:''),[reason,setReason]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[requestKey]=useState(()=>crypto.randomUUID());
 useUnsavedChanges(!!reason.trim());
 async function send(){
  if(busy)return;setBusy(true);setError('');
  try{const session=await api<any>('/auth/session');
   await api('/accounts-workspace/payment-reversals',{csrf:session.csrfToken,body:{receiptId,reason:reason.trim(),requestKey}});
   await onSaved('Reversal sent to Management. The balance returns when Management approves it.');onClose();
  }catch(e){setError((e as Error).message);}finally{setBusy(false);}
 }
 return <AccountsRecordDialog title="Reverse Payment" reference={invoice.invoice} subtitle={invoice.site+' · '+invoiceType(invoice)} onClose={()=>{if(!busy&&confirmLeaveWorkspace())onClose();}}>
  <form className="pz-stack" onSubmit={e=>{e.preventDefault();void send();}}>
   <div className="pz-table-scroll"><table aria-label="Recorded payments of this invoice"><thead><tr><th>SR#</th><th>Payment</th><th>Transaction ID</th><th className="accounts-money">Amount · PKR</th></tr></thead><tbody>{payments.map((r:any,i:number)=>{const waiting=reversalFor(data,r.id)?.status==='Awaiting Management';return <tr key={r.id} style={{verticalAlign:'top'}}><td>{i+1}</td><td>{payments.length>1?<label><input type="radio" name="reverse-payment" value={r.id} checked={receiptId===r.id} disabled={busy||waiting} onChange={()=>setReceiptId(r.id)}/> {r.payment_date}</label>:r.payment_date}{waiting&&<small style={{display:'block'}}>Reversal waiting for Management</small>}</td><td>{r.transaction_id}</td><td className="accounts-money"><FinancialValue places={0} value={r.amount}/></td></tr>;})}</tbody></table></div>
   <Field id="payment-reversal-reason" label="Why must this payment be reversed?"><textarea id="payment-reversal-reason" required maxLength={1000} value={reason} disabled={busy||!open.length} onChange={e=>setReason(e.target.value)}/></Field>
   <p className="pz-caption">The balance returns only after Management approves. Correct Peachtree separately if this payment was entered there.</p>
   {error&&<p role="alert" className="form-error">{error}</p>}
   <Button variant="primary" type="submit" loading={busy} disabled={!receiptId||reason.trim().length<3}>Send to Management</Button>
  </form>
 </AccountsRecordDialog>;
}
