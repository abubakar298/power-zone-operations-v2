import {useState, type FormEvent} from 'react';
import {api,type Session} from '../api.js';
import {Button} from '../ui/Button.js';
import {Field} from '../ui/Field.js';
import {AccountsRecordDialog} from './AccountsRecordDialog.js';
import '../ui/accounts.css';
import {DeleteButton} from '../ui/DeleteButton.js';

/** "Delete item" for a duplicate or wrong entry (user, 23 December 2026). The item leaves the list, search and pickers;
 * saved documents keep it. The server refuses with the reasons while open work still needs the item. */
export function DeleteItemDialog({item,session,onClose,onDeleted}:{item:any;session:Session;onClose:()=>void;onDeleted:()=>Promise<void>}){
 const [reason,setReason]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[requestKey]=useState(()=>crypto.randomUUID());
 async function save(e:FormEvent){
  e.preventDefault();if(busy)return;
  if(reason.trim().length<5){setError('Enter why this item should be deleted (at least 5 characters).');return;}
  setBusy(true);setError('');
  try{await api('/masters/catalogue-items/remove',{csrf:session.csrfToken,body:{itemId:item.item_id,version:Number(item.version),reason:reason.trim(),requestKey}});await onDeleted();}
  catch(err){setError(err instanceof Error?err.message:'Unable to delete the item.');setBusy(false);}
 }
 return <AccountsRecordDialog title="Delete item" reference={item.item_id} subtitle={item.payload.commercialDescription||'No description entered'} onClose={()=>{if(!busy)onClose();}}>
  <form className="pz-stack" onSubmit={save}>
   <p>Use this for a duplicate or wrong entry. The item will no longer appear in this list, in search or when choosing items for new work. Saved BOQs, quotations, IPOs and DOs will not change. This cannot be undone here, and the same Item ID cannot be used again.</p>
   <Field id="delete-item-reason" label="Reason"><textarea id="delete-item-reason" autoFocus required minLength={5} maxLength={2000} placeholder="e.g. Duplicate of another Item ID" value={reason} disabled={busy} onChange={e=>setReason(e.target.value)}/></Field>
   {error&&<p role="alert" className="form-error">{error}</p>}
   <div className="pz-action-row"><DeleteButton labelled label="Delete item" type="submit" loading={busy} loadingLabel="Deleting…" disabled={!reason.trim()}/><Button type="button" variant="neutral" disabled={busy} onClick={onClose}>Cancel</Button></div>
  </form>
 </AccountsRecordDialog>;
}
