import {useState} from 'react';
import {api,type Session} from '../api.js';
import {Button} from '../ui/Button.js';
import {money} from '../numbers.js';

const priceText=/^\d{1,14}(\.\d{1,4})?$/;

/** Item Descriptions price column (Coordinator). Shows the standard quotation price of one unit, worked out on the
 * server (server/masters/coordinator-view.ts); the buying price and markup never reach this page (owner request,
 * 23 December 2026). An item added for quotations still takes its buying price here (14 December 2026) and items saved
 * earlier as selling-price items a selling price (10 December 2026). Every price entered goes to Management for
 * approval (migration 325): until one is approved the item cannot be used in a BOQ, and a later change keeps the
 * approved price in use until approved. An Item ID with no price link can be brought into quotations here. */
export function QuotationPriceCell({item,rate,request,session,onSaved}:{item:any;rate:any;request?:any;session:Session;onSaved:()=>Promise<void>}) {
 const [editing,setEditing]=useState(false),[value,setValue]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const selling=rate?.pricing_basis==='selling',buying=!selling&&!!rate?.default_category,quotation=selling||buying,unlinked=!item.rate_key;
 const approved=quotation&&rate.status!=='Needs Rate',awaiting=quotation&&request?.status==='Awaiting approval',rejected=quotation&&request?.status==='Rejected',kind=selling?'Selling':'Buying';
 const canEdit=['Coordinator','Admin'].includes(session.user.role)&&!awaiting&&(quotation||unlinked);
 // Adding an unlinked item may leave the price blank (price pending); submitting a price needs a number.
 const valid=unlinked?value.trim()===''||priceText.test(value.trim()):priceText.test(value.trim());
 async function save(){
  if(!valid||busy)return;setBusy(true);setError('');
  try{
   if(unlinked)await api('/masters/catalogue-quotation-use',{csrf:session.csrfToken,body:{itemId:item.item_id,version:Number(item.version),costPrice:value.trim()||null}});
   else await api('/masters/item-price-requests',{csrf:session.csrfToken,body:{key:item.rate_key,version:Number(rate.version),price:value.trim()}});
   await onSaved();setEditing(false);setNotice(value.trim()?'Sent to Management for approval.':'');
  }catch(e){setError(e instanceof Error?e.message:'Unable to save the price.');}finally{setBusy(false);}
 }
 if(editing)return <td>
  <input className="pz-quotation-price-input" aria-label={`${kind} price for ${item.item_id}`} inputMode="decimal" pattern="[0-9]+([.][0-9]{1,4})?" maxLength={19} placeholder={unlinked?'Blank = price pending':undefined} value={value} disabled={busy} onChange={e=>setValue(e.target.value)}/>
  <small className="pz-quotation-price-note">{kind} price, PKR per {rate?.unit??item.payload.unit}, before tax.{selling?'':' Quotations add markup.'} Management approves it before quotations use it; saved quotations keep their price.</small>
  <div className="pz-action-row"><Button variant="primary" loading={busy} loadingLabel="Sending…" disabled={!valid} onClick={()=>void save()}>{unlinked?'Add to quotations':'Send for approval'}</Button><Button variant="neutral" disabled={busy} onClick={()=>setEditing(false)}>Cancel</Button></div>
  {error&&<p className="form-error" role="alert">{error}</p>}
 </td>;
 const price=item.sellingPrice,known=price&&'beforeTax' in price;
 const change=awaiting?`New ${kind.toLowerCase()} price awaiting Management approval`
  :rejected?`${kind} price rejected by Management: ${request.reason}`
  :quotation&&!approved?'Cannot be used in quotations until a price is approved':'';
 const action=!canEdit?null:unlinked?'Use in quotations':`${approved?'Change':'Add'} ${kind.toLowerCase()} price`;
 return <td>
  <span className="pz-quotation-price-primary">{known?`${money(price.beforeTax)}${price.per?` per ${price.per}`:''}`:'No price'}</span>
  <small className="pz-quotation-price-note">{known?`Before tax. With ${price.taxRate}% GST: ${money(price.afterTax)}${price.per?'':'. Unit not confirmed'}`:price?.reason??'Not in quotations'}</small>
  {change&&<small className="pz-quotation-price-note">{change}</small>}
  {notice&&<small className="pz-quotation-price-note" role="status">{notice}</small>}
  {action&&<Button variant="neutral" aria-label={`${action}: ${item.item_id}`} onClick={()=>{setValue('');setError('');setNotice('');setEditing(true);}}>{action}</Button>}
 </td>;
}
