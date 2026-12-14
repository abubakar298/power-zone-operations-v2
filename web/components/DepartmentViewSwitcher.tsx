import {Fragment,useEffect,useId,useRef,useState} from 'react';
import {api,type User} from '../api.js';
import {Button} from '../ui/Button.js';
import {Icon} from './Icon.js';
import {canViewDepartments,managementDepartment,managementDepartments,type ManagementDepartment} from '../workspaces/management-departments.js';

/** Management, Admin and IT Support act as a chosen person; Moaz's own Operations/Procurement switch stays "View as". */
export function DepartmentViewSwitcher({role,value,onSelect,onSelectPerson,actingUserId,operationsArea='operations',onProcurement,busy=false,error='',operationsAndProcurementOnly=false}:{role:string;value?:ManagementDepartment;onSelect:(view:ManagementDepartment|'dashboard')=>boolean|Promise<boolean>;onSelectPerson?:(view:ManagementDepartment,userId:string)=>boolean|Promise<boolean>;actingUserId?:string;operationsArea?:'procurement'|'operations';onProcurement?:()=>boolean|Promise<boolean>;busy?:boolean;error?:string;operationsAndProcurementOnly?:boolean}){
 const [open,setOpen]=useState(false),[people,setPeople]=useState<User[]>(),[peopleError,setPeopleError]=useState(''),root=useRef<HTMLDivElement>(null),id=useId();
 const acting=!operationsAndProcurementOnly&&canViewDepartments(role);
 const listPeople=acting&&!!onSelectPerson;
 useEffect(()=>{if(!open)return;const outside=(e:PointerEvent)=>{if(!root.current?.contains(e.target as Node))setOpen(false);};document.addEventListener('pointerdown',outside);return()=>document.removeEventListener('pointerdown',outside);},[open]);
 useEffect(()=>{if(!open||!listPeople||people)return;let live=true;api<{users:User[]}>('/auth/department-views').then(r=>{if(live){setPeople(r.users);setPeopleError('');}}).catch(e=>{if(live)setPeopleError(e instanceof Error?e.message:'People could not load.');});return()=>{live=false;};},[open,listPeople,people]);
 if(!operationsAndProcurementOnly&&!canViewDepartments(role))return null;
 const choose=async(view:ManagementDepartment|'dashboard')=>{if(await onSelect(view))setOpen(false);};
 const choosePerson=async(view:ManagementDepartment,userId:string)=>{if(onSelectPerson&&await onSelectPerson(view,userId))setOpen(false);};
 const procurementSelected=value==='operations'&&operationsArea==='procurement';
 const chooseProcurement=async()=>{if(onProcurement&&await onProcurement())setOpen(false);};
 const label=acting?'Act as':'View as';
 return <div ref={root} className="pz-department-switcher" onKeyDown={e=>{if(e.key==='Escape'){setOpen(false);root.current?.querySelector<HTMLButtonElement>('button')?.focus();}}}>
  <Button variant="neutral" loading={busy} loadingLabel="Opening…" title={procurementSelected?'Current view: Procurement':value?`Current view: ${managementDepartment(value)?.label}`:'Open a department workspace'} aria-expanded={open} aria-controls={id} onClick={()=>setOpen(!open)}>{label}<Icon name="chevron"/></Button>
  {open&&<nav id={id} className={'pz-department-switcher-menu'+(listPeople?' pz-act-as-menu':'')} aria-label="View department workspace">
   {listPeople&&<p className="pz-act-as-note">Changes you make are saved as you, acting as that person.</p>}
   {!operationsAndProcurementOnly&&<Button disabled={busy} variant={value?'neutral':'secondary'} onClick={()=>void choose('dashboard')}>{role==='IT Support'?'IT Support':'Management'}</Button>}
   {managementDepartments.filter(d=>!operationsAndProcurementOnly||d.view==='operations').map(d=>{
    const team=listPeople&&d.view!=='inventory'?(people??[]).filter(u=>u.role===d.role):[];
    return <Fragment key={d.view}>
     {d.view==='operations'&&onProcurement&&<Button disabled={busy} variant={procurementSelected?'secondary':'neutral'} aria-current={procurementSelected?'page':undefined} onClick={()=>void chooseProcurement()}>Procurement</Button>}
     <Button disabled={busy} variant={value===d.view&&!procurementSelected?'secondary':'neutral'} aria-current={value===d.view&&!procurementSelected?'page':undefined} onClick={()=>void choose(d.view)}>{d.label}</Button>
     {team.map(u=><Button key={u.id} className="pz-act-as-person" disabled={busy} variant={actingUserId===u.id?'secondary':'neutral'} aria-current={actingUserId===u.id?'true':undefined} aria-label={`Act as ${u.displayName} (${d.label})`} onClick={()=>void choosePerson(d.view,u.id)}>{u.displayName}</Button>)}
    </Fragment>;
   })}
   {listPeople&&!people&&!peopleError&&<p className="pz-act-as-note" role="status">Loading people…</p>}
   {peopleError&&<p className="form-error" role="alert">{peopleError}</p>}
   {error&&<p className="form-error" role="alert">{error}</p>}
  </nav>}
 </div>;
}
