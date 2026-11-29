import {useState} from 'react';
import {api} from '../api.js';
import {Button} from '../ui/Button.js';
import {AccountsRecordDialog} from './AccountsRecordDialog.js';
import './change-password.css';

/** Same minimum the server enforces (server/auth/service.ts minimumPasswordLength). */
const minimumLength=12;
const changedMessage='Your password was changed. Sign in with your new password.';

/** Checks the three boxes before anything is sent; the server repeats every check. */
export function passwordChangeProblem(current:string,next:string,confirm:string){
 if(!current)return 'Enter your current password.';
 if(next.length<minimumLength)return `Your new password must be at least ${minimumLength} characters long.`;
 if(next!==confirm)return 'The two new passwords do not match. Type the same new password in both boxes.';
 if(next===current)return 'Your new password must be different from your current password.';
 return '';
}

/** Any signed-in user changes their own password. Every session then ends, so they sign in again with the new one. */
export function ChangePasswordForm({csrfToken,onCancel}:{csrfToken:string;onCancel?:()=>void}){
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[show,setShow]=useState(false);
 const type=show?'text':'password';
 return <form className="pz-change-password" noValidate onSubmit={async e=>{
  e.preventDefault();if(busy)return;
  const f=new FormData(e.currentTarget),current=String(f.get('currentPassword')??''),next=String(f.get('newPassword')??''),confirm=String(f.get('confirmPassword')??'');
  const problem=passwordChangeProblem(current,next,confirm);setError(problem);if(problem)return;
  setBusy(true);
  try{
   await api('/auth/change-password',{body:{currentPassword:current,newPassword:next,confirmPassword:confirm},csrf:csrfToken});
   // The server has ended every session; App returns to sign-in and shows this message.
   window.dispatchEvent(new CustomEvent('pz:session-ended',{detail:changedMessage}));
  }catch(err){setError(err instanceof Error?err.message:'Your password could not be changed. Try again.');setBusy(false);}
 }}>
  <label>Current password<input name="currentPassword" type={type} autoComplete="current-password" maxLength={128} required autoFocus/></label>
  <label>New password<input name="newPassword" type={type} autoComplete="new-password" minLength={minimumLength} maxLength={128} required aria-describedby="pz-change-password-hint"/><small id="pz-change-password-hint">At least {minimumLength} characters, different from your current password.</small></label>
  <label>Confirm new password<input name="confirmPassword" type={type} autoComplete="new-password" minLength={minimumLength} maxLength={128} required/></label>
  <label className="pz-change-password-show"><input type="checkbox" checked={show} onChange={e=>setShow(e.target.checked)}/>Show passwords</label>
  <p className="pz-change-password-note">After the change you are signed out on every device, including this one. Sign in again with your new password.</p>
  {error&&<p className="form-error" role="alert">{error}</p>}
  <div className="pz-change-password-actions">{onCancel&&<Button onClick={onCancel} disabled={busy}>Cancel</Button>}<Button type="submit" variant="primary" loading={busy} loadingLabel="Changing…">Change password</Button></div>
 </form>;
}

export function ChangePasswordDialog({csrfToken,onClose}:{csrfToken:string;onClose:()=>void}){
 return <AccountsRecordDialog title="Change password" subtitle="Choose a new password that only you know." onClose={onClose}><ChangePasswordForm csrfToken={csrfToken} onCancel={onClose}/></AccountsRecordDialog>;
}
