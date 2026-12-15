import {Fragment,useEffect,useId,useRef,useState} from 'react';
import {Button} from '../ui/Button.js';
import {Icon} from './Icon.js';
import {canViewDepartments,managementDepartment,managementDepartments,type ManagementDepartment} from '../workspaces/management-departments.js';

export function DepartmentViewSwitcher({role,value,onSelect,onManagement,managementSelected=false,operationsArea='operations',onProcurement,busy=false,error='',operationsAndProcurementOnly=false}:{role:string;value?:ManagementDepartment;onSelect:(view:ManagementDepartment|'dashboard')=>boolean|Promise<boolean>;onManagement?:()=>boolean|Promise<boolean>;managementSelected?:boolean;operationsArea?:'procurement'|'operations';onProcurement?:()=>boolean|Promise<boolean>;busy?:boolean;error?:string;operationsAndProcurementOnly?:boolean}){
 const [open,setOpen]=useState(false),root=useRef<HTMLDivElement>(null),id=useId();
 useEffect(()=>{if(!open)return;const outside=(e:PointerEvent)=>{if(!root.current?.contains(e.target as Node))setOpen(false);};document.addEventListener('pointerdown',outside);return()=>document.removeEventListener('pointerdown',outside);},[open]);
 if(!operationsAndProcurementOnly&&!canViewDepartments(role))return null;
 const choose=async(view:ManagementDepartment|'dashboard')=>{if(await onSelect(view))setOpen(false);};
 const procurementSelected=value==='operations'&&operationsArea==='procurement';
 const chooseProcurement=async()=>{if(onProcurement&&await onProcurement())setOpen(false);};
 // IT Support only: a look-only view of the Management portal (the server refuses every save).
 const chooseManagement=async()=>{if(onManagement&&await onManagement())setOpen(false);};
 return <div ref={root} className="pz-department-switcher" onKeyDown={e=>{if(e.key==='Escape'){setOpen(false);root.current?.querySelector<HTMLButtonElement>('button')?.focus();}}}>
  <Button variant="neutral" loading={busy} loadingLabel="Opening…" title={managementSelected?'Current view: Management (look only)':procurementSelected?'Current view: Procurement':value?`Current view: ${managementDepartment(value)?.label}`:'Open a department workspace'} aria-expanded={open} aria-controls={id} onClick={()=>setOpen(!open)}>View as<Icon name="chevron"/></Button>
  {open&&<nav id={id} className="pz-department-switcher-menu" aria-label="View department workspace">
   {!operationsAndProcurementOnly&&<Button disabled={busy} variant={value||managementSelected?'neutral':'secondary'} onClick={()=>void choose('dashboard')}>{role==='IT Support'?'IT Support':'Management'}</Button>}
   {!operationsAndProcurementOnly&&role==='IT Support'&&onManagement&&<Button disabled={busy} variant={managementSelected?'secondary':'neutral'} aria-current={managementSelected?'page':undefined} onClick={()=>void chooseManagement()}>Management</Button>}
   {managementDepartments.filter(d=>!operationsAndProcurementOnly||d.view==='operations').map(d=><Fragment key={d.view}>
    {d.view==='operations'&&onProcurement&&<Button disabled={busy} variant={procurementSelected?'secondary':'neutral'} aria-current={procurementSelected?'page':undefined} onClick={()=>void chooseProcurement()}>Procurement</Button>}
    <Button disabled={busy} variant={value===d.view&&!procurementSelected?'secondary':'neutral'} aria-current={value===d.view&&!procurementSelected?'page':undefined} onClick={()=>void choose(d.view)}>{d.label}</Button>
   </Fragment>)}
   {error&&<p className="form-error" role="alert">{error}</p>}
  </nav>}
 </div>;
}
