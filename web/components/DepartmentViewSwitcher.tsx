import {Fragment,useEffect,useId,useRef,useState} from 'react';
import {Button} from '../ui/Button.js';
import {Icon} from './Icon.js';
import {canViewDepartments,managementDepartment,managementDepartments,type ManagementDepartment} from '../workspaces/management-departments.js';

/** Management, Admin and IT Support act as a department's person ("Act as"); Moaz's own Operations/Procurement switch stays "View as". */
export function DepartmentViewSwitcher({role,value,onSelect,operationsArea='operations',onProcurement,busy=false,error='',operationsAndProcurementOnly=false}:{role:string;value?:ManagementDepartment;onSelect:(view:ManagementDepartment|'dashboard')=>boolean|Promise<boolean>;operationsArea?:'procurement'|'operations';onProcurement?:()=>boolean|Promise<boolean>;busy?:boolean;error?:string;operationsAndProcurementOnly?:boolean}){
 const [open,setOpen]=useState(false),root=useRef<HTMLDivElement>(null),id=useId();
 const acting=!operationsAndProcurementOnly&&canViewDepartments(role);
 useEffect(()=>{if(!open)return;const outside=(e:PointerEvent)=>{if(!root.current?.contains(e.target as Node))setOpen(false);};document.addEventListener('pointerdown',outside);return()=>document.removeEventListener('pointerdown',outside);},[open]);
 if(!operationsAndProcurementOnly&&!canViewDepartments(role))return null;
 const choose=async(view:ManagementDepartment|'dashboard')=>{if(await onSelect(view))setOpen(false);};
 const procurementSelected=value==='operations'&&operationsArea==='procurement';
 const chooseProcurement=async()=>{if(onProcurement&&await onProcurement())setOpen(false);};
 const label=acting?'Act as':'View as';
 return <div ref={root} className="pz-department-switcher" onKeyDown={e=>{if(e.key==='Escape'){setOpen(false);root.current?.querySelector<HTMLButtonElement>('button')?.focus();}}}>
  <Button variant="neutral" loading={busy} loadingLabel="Opening…" title={procurementSelected?'Current view: Procurement':value?`Current view: ${managementDepartment(value)?.label}`:'Open a department workspace'} aria-expanded={open} aria-controls={id} onClick={()=>setOpen(!open)}>{label}<Icon name="chevron"/></Button>
  {open&&<nav id={id} className="pz-department-switcher-menu" aria-label="View department workspace">
   {!operationsAndProcurementOnly&&<Button disabled={busy} variant={value?'neutral':'secondary'} onClick={()=>void choose('dashboard')}>{role==='IT Support'?'IT Support':'Management'}</Button>}
   {managementDepartments.filter(d=>!operationsAndProcurementOnly||d.view==='operations').map(d=><Fragment key={d.view}>
    {d.view==='operations'&&onProcurement&&<Button disabled={busy} variant={procurementSelected?'secondary':'neutral'} aria-current={procurementSelected?'page':undefined} onClick={()=>void chooseProcurement()}>Procurement</Button>}
    <Button disabled={busy} variant={value===d.view&&!procurementSelected?'secondary':'neutral'} aria-current={value===d.view&&!procurementSelected?'page':undefined} onClick={()=>void choose(d.view)}>{d.label}</Button>
   </Fragment>)}
   {error&&<p className="form-error" role="alert">{error}</p>}
  </nav>}
 </div>;
}
