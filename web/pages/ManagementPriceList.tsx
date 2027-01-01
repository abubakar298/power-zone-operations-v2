import {useCallback,useEffect,useState} from 'react';
import {Decimal} from 'decimal.js';
import {api,type Session} from '../api.js';
import {AccountsRecordDialog} from '../components/AccountsRecordDialog.js';
import {confirmLeaveWorkspace,useUnsavedChanges} from '../hooks/useUnsavedChanges.js';
import {decimalDisplay} from '../numbers.js';
import {Button} from '../ui/Button.js';
import {Field} from '../ui/Field.js';
import {Loader} from '../ui/Loader.js';
import {PagedTableBody} from '../ui/PagedTableBody.js';
import {SearchInput} from '../ui/SearchInput.js';
import './management-price-list.css';

type Item={key:string;version:number;price:string|null;confirmed:boolean;changed_at:string;changed_by:string|null;name:string;unit:string;group:string;basis:'Buying'|'Selling';item_ids:string[];awaiting:boolean};
type Version={version:number;price:string|null;reason:string;changed_at:string;changed_by:string|null};
const priceText=/^\d{1,14}(\.\d{1,4})?$/;
const day=new Intl.DateTimeFormat('en-GB',{day:'2-digit',month:'short',year:'numeric',timeZone:'Asia/Karachi'});
// Rates are kept to four decimals; show every decimal that was entered, never a rounded price.
const rupees=(v:string|null)=>v===null?'No price':decimalDisplay(v,Math.max(2,new Decimal(v).decimalPlaces()));
const units:Record<string,string>={m:'metre',mtrs:'metre',metre:'metre',nos:'piece','no.':'piece',each:'piece',piece:'piece',w:'watt',ls:'lump sum',set:'set',month:'month',job:'job','to confirm':'unit'};
const unitOf=(i:Item)=>units[i.unit.trim().toLowerCase()]??i.unit;

/** Management's price list: a saved price applies at once (server/masters/item-prices.ts). */
export function ManagementPriceList({session}:{session:Session}){
 const [data,setData]=useState<{items:Item[];restricted:number}>(),[error,setError]=useState(''),[notice,setNotice]=useState(''),[search,setSearch]=useState(''),[open,setOpen]=useState<Item>();
 const load=useCallback(async()=>{try{setData(await api('/masters/item-prices'));setError('');}catch(e){setError(e instanceof Error?e.message:'Unable to load item prices.');}},[]);
 useEffect(()=>{void load();},[load]);
 const words=search.trim().toLowerCase().split(/\s+/).filter(Boolean);
 const shown=(data?.items??[]).filter(i=>{const text=[i.name,i.key,i.group,...i.item_ids].join(' ').toLowerCase();return words.every(w=>text.includes(w));});
 return <div className="pz-stack">
  {notice&&<p role="status" className="ob-success">{notice}</p>}{error&&<p role="alert" className="form-error">{error}</p>}
  {!data?!error&&<Loader>Loading item prices…</Loader>:<section className="pz-panel pz-stack" aria-label="Price list">
   <Field id="price-list-search" label="Search item name or Item ID" hint={data.restricted?`${data.restricted} inverter and battery prices are not shown: this account has no permission for them.`:undefined}><SearchInput id="price-list-search" type="search" value={search} onChange={e=>setSearch(e.target.value)}/></Field>
   {!shown.length?<p>No item matches.</p>:<div className="pz-table-scroll"><table className="master-table management-prices"><thead><tr><th>SR#</th><th>Item</th><th className="num">Price (PKR)</th><th>Last change</th><th>Action</th></tr></thead><PagedTableBody label="items">
    {shown.map((i,n)=><tr key={i.key}><td>{n+1}</td>
     <td><strong>{i.name}</strong><small>{i.item_ids.join(' · ')||i.group}</small></td>
     <td className="num"><strong>{rupees(i.price)}</strong><small>{i.basis} price per {unitOf(i)}{i.confirmed||i.price===null?'':' · not confirmed'}</small></td>
     <td><span>{day.format(new Date(i.changed_at))}</span>{i.changed_by&&<small>{i.changed_by}</small>}</td>
     <td className="management-prices-action">{i.awaiting?<span>Waiting for your approval on the Dashboard</span>:<Button aria-label={`Change price of ${i.name}`} onClick={()=>{setNotice('');setOpen(i);}}>Change price</Button>}</td></tr>)}
   </PagedTableBody></table></div>}
  </section>}
  {open&&<PriceDialog item={open} session={session} onClose={()=>setOpen(undefined)} onSaved={async message=>{setOpen(undefined);setNotice(message);await load();}}/>}
 </div>;
}

function PriceDialog({item,session,onClose,onSaved}:{item:Item;session:Session;onClose:()=>void;onSaved:(message:string)=>Promise<void>}){
 const [price,setPrice]=useState(''),[reason,setReason]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[history,setHistory]=useState<Version[]>(),[historyError,setHistoryError]=useState('');
 useUnsavedChanges(!!(price||reason));
 useEffect(()=>{let live=true;void api<{versions:Version[]}>(`/masters/item-prices/history?key=${encodeURIComponent(item.key)}`).then(v=>{if(live)setHistory(v.versions);}).catch(e=>{if(live)setHistoryError((e as Error).message);});return()=>{live=false;};},[item.key]);
 const value=price.replace(/,/g,'').trim(),valid=priceText.test(value)&&new Decimal(value).gt(0);
 const old=item.price!==null&&new Decimal(item.price).gt(0)?new Decimal(item.price):undefined;
 const change=valid&&old?new Decimal(value).minus(old).div(old).times(100):undefined;
 const hint=price&&!valid?'Enter a number above zero, with up to 4 decimals.':change?change.isZero()?'Same as the price now.':`${change.gt(0)?'Up':'Down'} ${decimalDisplay(change.abs().toFixed(1),1)}% from ${rupees(item.price)}`:`${item.basis} price before tax`;
 async function save(){
  if(busy||!valid)return;setBusy(true);setError('');
  try{await api('/masters/item-prices',{csrf:session.csrfToken,body:{key:item.key,version:item.version,price:value,reason:reason.trim()}});
   await onSaved(`${item.name}: ${rupees(value)} per ${unitOf(item)} is now in use.`);
  }catch(e){setError(e instanceof Error?e.message:'Unable to save the price.');setBusy(false);}
 }
 const close=()=>{if(!busy&&confirmLeaveWorkspace())onClose();};
 return <AccountsRecordDialog title="Change price" subtitle={`${item.name} · now ${rupees(item.price)}${item.price===null?'':` per ${unitOf(item)}`}`} onClose={close}>
  <form className="pz-stack" onSubmit={e=>{e.preventDefault();void save();}}>
   <div className="pz-form-grid">
    <Field id="price-list-price" label={`New price (PKR per ${unitOf(item)})`} hint={hint}><input id="price-list-price" inputMode="decimal" required maxLength={24} autoComplete="off" autoFocus value={price} disabled={busy} onChange={e=>setPrice(e.target.value)}/></Field>
    <Field id="price-list-reason" label="Reason"><input id="price-list-reason" required minLength={3} maxLength={1000} value={reason} disabled={busy} onChange={e=>setReason(e.target.value)}/></Field>
   </div>
   <p>New BOQs use this price as soon as you save. Saved BOQs and quotations keep their price.</p>
   {error&&<p role="alert" className="form-error">{error}</p>}
   <div className="pz-action-row"><Button type="submit" variant="primary" loading={busy} loadingLabel="Saving…" disabled={!valid||!!change?.isZero()&&item.confirmed||reason.trim().length<3}>Save price</Button><Button disabled={busy} onClick={close}>Cancel</Button></div>
  </form>
  <section aria-label="Price history" className="pz-stack"><h3>Price history</h3>{historyError?<p role="alert" className="form-error">{historyError}</p>:!history?<Loader>Loading price history…</Loader>:<div className="pz-table-scroll"><table className="master-table management-prices"><thead><tr><th>SR#</th><th>Date</th><th className="num">Price (PKR)</th><th>Reason</th></tr></thead><PagedTableBody label="prices">{history.map((h,n)=><tr key={h.version}><td>{n+1}</td><td><span>{day.format(new Date(h.changed_at))}</span>{h.changed_by&&<small>{h.changed_by}</small>}</td><td className="num">{rupees(h.price)}</td><td>{h.reason||'Not recorded'}</td></tr>)}</PagedTableBody></table></div>}</section>
 </AccountsRecordDialog>;
}
