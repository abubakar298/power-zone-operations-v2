import {useEffect} from 'react';
import {createPortal} from 'react-dom';
import type {User} from '../api.js';
import {Button} from '../ui/Button.js';

/** Always-visible reminder while Management, Admin or IT Support acts as another person.
 * Drawn into <body> and fixed to the bottom of the window, so no portal's fixed header,
 * sidebar or grid moves when it appears. Styles: `.pz-acting-bar` in web/ui/product.css. */
export function ActingAsBar({principal,user,label,busy=false,onStop}:{principal:User;user:User;label?:string;busy?:boolean;onStop:()=>void}){
 useEffect(()=>{document.body.classList.add('pz-acting');return()=>document.body.classList.remove('pz-acting');},[]);
 if(typeof document==='undefined')return null;
 return createPortal(<div className="pz-acting-bar" role="region" aria-label="Acting as another person">
  {user.role==='Management'
   ?<p><span>You are viewing </span><strong>{user.displayName} (Management)</strong><span>. Look only: nothing can be saved or approved.</span></p>
   :<p><span>You are acting as </span><strong>{user.displayName} ({label??user.role})</strong><span>. Every change is saved as “{principal.displayName} acting as {user.displayName}”.</span></p>}
  <Button variant="neutral" loading={busy} loadingLabel="Returning…" onClick={onStop}>{user.role==='Management'?'Stop viewing':'Stop acting'}</Button>
 </div>,document.body);
}
