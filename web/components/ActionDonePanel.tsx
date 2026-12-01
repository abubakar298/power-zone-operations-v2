import {useState,type ReactNode} from 'react';
// Shown in place of a form once its save has worked, so the form cannot be sent a second time by mistake.
// Primary line: what was done. Underneath: the time and an optional hint (AGENTS.md alignment rule).
export function ActionDonePanel({message,hint,children}:{message:string;hint?:string;children?:ReactNode}){
 const [at]=useState(()=>new Date().toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'}));
 return <section className="pz-feedback pz-feedback--success pz-action-done" role="status">
  <strong>✓ {message}</strong>
  <small>Saved at {at}.{hint?` ${hint}`:''}</small>
  {children&&<div className="pz-action-row">{children}</div>}
 </section>;
}
