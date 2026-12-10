import {useState} from 'react';
import {api,type Session} from '../api.js';
import {Button} from '../ui/Button.js';
import {money} from '../numbers.js';

const priceText=/^\d{1,14}(\.\d{1,4})?$/;

/** Item Descriptions price column (owner request, 10 December 2026). A selling-price item shows the price
 * it is quoted at, or "Price pending"; Coordination/Admin change it here. Each change is a new rate version,
 * so saved BOQs and quotations keep the price they were made with. An Item ID with no price link can be
 * brought into quotations here; items priced by costing keep their buying rate in the Rates database. */
export function QuotationPriceCell({item,rate,session,onSaved}:{item:any;rate:any;session:Session;onSaved:()=>Promise<void>}) {
 const [editing,setEditing]=useState(false),[value,setValue]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const selling=rate?.pricing_basis==='selling',pending=selling&&rate.status==='Needs Rate',unlinked=!item.rate_key;
 const canEdit=['Coordinator','Admin'].includes(session.user.role)&&(selling||unlinked);
 // Adding an unlinked item may leave the price blank (price pending); changing a price needs a number.
 const valid=unlinked?value.trim()===''||priceText.test(value.trim()):priceText.test(value.trim());
 async function save(){
  if(!valid||busy)return;setBusy(true);setError('');
  try{
   if(unlinked)await api('/masters/catalogue-quotation-use',{csrf:session.csrfToken,body:{itemId:item.item_id,version:Number(item.version),sellingPrice:value.trim()||null}});
   else await api('/masters/rates',{csrf:session.csrfToken,body:{id:item.rate_key,version:Number(rate.version),values:{rate:value.trim(),status:'Active',notes:'Selling price per unit before sales tax.'}}});
   await onSaved();setEditing(false);
  }catch(e){setError(e instanceof Error?e.message:'Unable to save the price.');}finally{setBusy(false);}
 }
 if(editing)return <td>
  <input className="pz-quotation-price-input" aria-label={`Selling price for ${item.item_id}`} inputMode="decimal" pattern="[0-9]+([.][0-9]{1,4})?" maxLength={19} placeholder={unlinked?'Blank = price pending':undefined} value={value} disabled={busy} onChange={e=>setValue(e.target.value)}/>
  <small className="pz-quotation-price-note">PKR per {rate?.unit??item.payload.unit}, before tax. New quotations use it; saved ones keep their price.</small>
  <div className="pz-action-row"><Button variant="primary" loading={busy} loadingLabel="Saving…" disabled={!valid} onClick={()=>void save()}>{unlinked?'Add to quotations':'Save price'}</Button><Button variant="neutral" disabled={busy} onClick={()=>setEditing(false)}>Cancel</Button></div>
  {error&&<p className="form-error" role="alert">{error}</p>}
 </td>;
 const primary=selling?(pending?'Price pending':`${money(rate.rate)} / ${rate.unit}`):'—';
 const note=selling?(pending?'Quoted at 0 until entered':'Selling price, before tax'):unlinked?'Not in quotations':'Priced by costing';
 const action=!canEdit?null:unlinked?'Use in quotations':pending?'Add price':'Change price';
 return <td>
  <span className="pz-quotation-price-primary">{primary}</span>
  <small className="pz-quotation-price-note">{note}</small>
  {action&&<Button variant="neutral" aria-label={`${action}: ${item.item_id}`} onClick={()=>{setValue(selling&&!pending?String(Number(rate.rate)):'');setError('');setEditing(true);}}>{action}</Button>}
 </td>;
}
