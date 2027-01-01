import {useCallback,useEffect,useState} from 'react';
import {api,type Session} from '../api.js';
import type {TeamAccessProfile} from '../../shared/team-access-profile.js';
import {AccountsRecordDialog} from '../components/AccountsRecordDialog.js';
import {PageHeadingActions} from '../components/PageHeadingActions.js';
import {confirmLeaveWorkspace,useUnsavedChanges} from '../hooks/useUnsavedChanges.js';
import {Button} from '../ui/Button.js';
import {Field} from '../ui/Field.js';
import {Loader} from '../ui/Loader.js';
import {PagedTableBody} from '../ui/PagedTableBody.js';
import {SearchInput} from '../ui/SearchInput.js';
import {StatusBadge} from '../ui/StatusBadge.js';
import './management-team.css';

type Region='central'|'south';
type Person={id:string;email:string;display_name:string;role:string;active:boolean;procurement_buyer?:boolean;
 operations_access?:{kind:'qc'|'lead'|'head';team:Region|null;extraTeams?:Region[]}|null;
 warehouse_access?:{warehouse:string;capability:'dispatcher'|'storekeeper'|'head'}[]};
type Access={body:{role:string;scopedAccess?:TeamAccessProfile;qcRegion?:{team:Region;enabled:boolean}}};

/** What Management can give. Admin accounts, the Operations head and warehouse issuing stay with Admin/IT. */
const choices:[string,string][]=[
 ['Coordinator','Surveys, quotations, customer follow-up and IPOs'],
 ['Design','Survey reports, technical review and BOQs'],
 ['Accounts','IPO review, invoices, payments and job closure'],
 ['Operations Lead','Plans and oversees the sites of one region'],
 ['QC','Site progress, photos and documents in the chosen region'],
 ['Storekeeper','Prints gate passes and uploads signed copies for the chosen warehouses'],
 ['IT Support','Views every team to help; no costs or document contents'],
 ['Management','Sees everything and approves, and can manage this list'],
 ['Employee','Can sign in, but has no department yet'],
];
const regionName=(r:Region)=>r==='central'?'Central':'South';
const regions=(u:Person)=>u.operations_access?.team?[u.operations_access.team,...(u.operations_access.kind==='qc'?u.operations_access.extraTeams??[]:[])]:[];
const keyDuty=(u:Person)=>u.role==='Operations'&&u.operations_access?.kind==='head'||u.role==='Inventory'&&!!u.warehouse_access?.some(w=>w.capability!=='storekeeper');
function accessOf(u:Person){
 if(u.role==='Operations'){const kind=u.operations_access?.kind;return kind==='head'?'Operations Head':kind==='lead'?'Operations Lead':kind==='qc'?'QC':u.procurement_buyer?'Procurement':'Operations';}
 if(u.role==='Inventory'&&u.warehouse_access?.length&&!keyDuty(u))return 'Storekeeper';
 return u.role;
}
function accessDetail(u:Person){
 if(u.role==='Operations')return [regions(u).map(regionName).join(' + '),u.procurement_buyer&&accessOf(u)!=='Procurement'&&'also Procurement'].filter(Boolean).join(' · ');
 if(u.role==='Inventory')return [...new Set(u.warehouse_access?.map(w=>w.warehouse))].join(', ');
 return '';
}

export function ManagementTeam({session,slot}:{session:Session;slot?:HTMLElement|null}){
 const [users,setUsers]=useState<Person[]>(),[error,setError]=useState(''),[notice,setNotice]=useState(''),[search,setSearch]=useState('');
 const [open,setOpen]=useState<'new'|{person:Person;action:'access'|'active'}>();
 const load=useCallback(async()=>{try{setUsers((await api<{users:Person[]}>('/accounts')).users);setError('');}catch(e){setError(e instanceof Error?e.message:'Unable to load accounts.');}},[]);
 useEffect(()=>{void load();},[load]);
 const words=search.trim().toLowerCase();
 const shown=(users??[]).filter(u=>!words||[u.display_name,u.email,accessOf(u),accessDetail(u)].join(' ').toLowerCase().includes(words))
  .sort((a,b)=>Number(b.active)-Number(a.active)||a.display_name.localeCompare(b.display_name));
 async function saved(message:string){setOpen(undefined);setNotice(message);await load();}
 const start=(next:typeof open)=>{setNotice('');setOpen(next);};
 return <div className="pz-stack">
  <PageHeadingActions slot={slot}><Button variant="primary" onClick={()=>start('new')}>Add user</Button></PageHeadingActions>
  {notice&&<p role="status" className="ob-success">{notice}</p>}{error&&<p role="alert" className="form-error">{error}</p>}
  {!users?!error&&<Loader>Loading accounts…</Loader>:<section className="pz-panel pz-stack" aria-label="Users">
   <Field id="team-search" label="Search name, email or role"><SearchInput id="team-search" type="search" value={search} onChange={e=>setSearch(e.target.value)}/></Field>
   {!shown.length?<p>No user matches.</p>:<div className="pz-table-scroll"><table className="master-table management-team"><thead><tr><th>SR#</th><th>Name</th><th>Role</th><th>Status</th><th>Action</th></tr></thead><PagedTableBody label="users">
    {shown.map((u,n)=><tr key={u.id}><td>{n+1}</td><td><strong>{u.display_name}</strong><small>{u.email}</small></td><td><strong>{accessOf(u)}</strong>{accessDetail(u)&&<small>{accessDetail(u)}</small>}</td>
     <td><StatusBadge tone={u.active?'success':'pending'}>{u.active?'Active':'Disabled'}</StatusBadge></td>
     <td>{u.id===session.user.id?<span>Your account</span>:u.role==='Admin'?<span>Managed by Admin</span>:<div className="management-team-actions">
      {u.active&&(keyDuty(u)?<span>Role changed by IT</span>:<Button aria-label={`Change role of ${u.display_name}`} onClick={()=>start({person:u,action:'access'})}>Change role</Button>)}
      <Button variant={u.active?'warning':'neutral'} aria-label={`${u.active?'Disable':'Enable'} ${u.display_name}`} onClick={()=>start({person:u,action:'active'})}>{u.active?'Disable':'Enable'}</Button>
     </div>}</td></tr>)}
   </PagedTableBody></table></div>}
  </section>}
  {open&&<TeamDialog session={session} person={open==='new'?undefined:open.person} action={open==='new'?'new':open.action} onClose={()=>setOpen(undefined)} onSaved={saved}/>}
 </div>;
}

function TeamDialog({session,person,action,onClose,onSaved}:{session:Session;person?:Person;action:'new'|'access'|'active';onClose:()=>void;onSaved:(message:string)=>Promise<void>}){
 const current=person?accessOf(person):'',currentRegions=person&&current==='QC'?regions(person):[];
 const startRegion=person?currentRegions.length>1?'both':person.operations_access?.team??'central':'central';
 const startWarehouses=person&&current==='Storekeeper'?person.warehouse_access!.map(w=>w.warehouse):[];
 const [name,setName]=useState(''),[email,setEmail]=useState(''),[first,setFirst]=useState(''),[second,setSecond]=useState(''),[own,setOwn]=useState('');
 const [role,setRole]=useState(choices.some(([r])=>r===current)?current:''),[region,setRegion]=useState<Region|'both'>(startRegion);
 const [warehouses,setWarehouses]=useState<string[]>(startWarehouses),[known,setKnown]=useState<string[]>();
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 useUnsavedChanges(!!(name||email||first||second||own)||action==='access'&&role!==current);
 useEffect(()=>{if(role!=='Storekeeper'||known)return;let live=true;void api<{warehouses:string[]}>('/accounts/access-options').then(v=>{if(live)setKnown(v.warehouses);}).catch(e=>{if(live)setError((e as Error).message);});return()=>{live=false;};},[role,known]);
 const regional=role==='QC'||role==='Operations Lead';
 const same=action==='access'&&role===current&&(!regional||region===startRegion)&&(role!=='Storekeeper'||[...warehouses].sort().join('|')===[...startWarehouses].sort().join('|'));
 function access():Access['body']{
  if(role==='Storekeeper')return {role:'Inventory',scopedAccess:{kind:'Storekeeper',warehouses}};
  if(!regional)return {role};
  const main:Region=region==='both'?(currentRegions[0]??'central'):region,other:Region=main==='central'?'south':'central';
  const extra=role==='QC'&&(region==='both'||currentRegions[0]===main&&currentRegions.includes(other));
  return {role:'Operations',scopedAccess:{kind:role as 'QC'|'Operations Lead',region:main},...(extra?{qcRegion:{team:other,enabled:region==='both'}}:{})};
 }
 async function save(){
  if(busy)return;
  if(action==='new'&&first!==second)return setError('The two new passwords do not match.');
  if(role==='Storekeeper'&&!warehouses.length&&action!=='active')return setError('Select at least one warehouse.');
  setBusy(true);setError('');
  try{
   if(action==='new'){await api('/accounts/create',{csrf:session.csrfToken,body:{displayName:name.trim(),email:email.trim(),...access(),newPassword:first,confirmPassword:second,password:own}});}
   else await api(`/accounts/users/${person!.id}`,{csrf:session.csrfToken,body:{...(action==='access'?access():{active:!person!.active}),password:own}});
   await onSaved(action==='new'?`${name.trim()} can now sign in as ${role}.`:action==='access'?`${person!.display_name} is now ${role}.`:`${person!.display_name} is ${person!.active?'disabled':'active again'}.`);
  }catch(e){setError(e instanceof Error?e.message:'Unable to save.');setBusy(false);}
 }
 const title=action==='new'?'Add user':action==='access'?'Change role':person!.active?'Disable user':'Enable user';
 return <AccountsRecordDialog title={title} subtitle={person?`${person.display_name} · ${person.email}`:undefined} onClose={()=>{if(!busy&&confirmLeaveWorkspace())onClose();}}>
  <form className="pz-stack" onSubmit={e=>{e.preventDefault();void save();}}>
   {action==='active'&&<p>{person!.active?'This person is signed out now and cannot sign in again until enabled. Their saved work stays.':'This person can sign in again with their old password and role.'}</p>}
   {action!=='active'&&<div className="pz-form-grid">
    {action==='new'&&<>
     <Field id="team-name" label="Full name"><input id="team-name" required maxLength={100} autoComplete="off" value={name} onChange={e=>setName(e.target.value)}/></Field>
     <Field id="team-email" label="Email"><input id="team-email" type="email" required maxLength={254} autoComplete="off" value={email} onChange={e=>setEmail(e.target.value)}/></Field>
    </>}
    <Field id="team-role" label="Role" hint={choices.find(([r])=>r===role)?.[1]}><select id="team-role" required value={role} onChange={e=>{setRole(e.target.value);setError('');}}><option value="" disabled>Select role</option>{choices.map(([r])=><option key={r}>{r}</option>)}</select></Field>
    {regional&&<Field id="team-region" label="Region"><select id="team-region" value={role==='Operations Lead'&&region==='both'?'':region} required onChange={e=>setRegion(e.target.value as Region|'both')}><option value="" disabled>Select region</option><option value="central">Central</option><option value="south">South</option>{role==='QC'&&action==='access'&&<option value="both">Central + South</option>}</select></Field>}
   </div>}
   {role==='Storekeeper'&&action!=='active'&&<fieldset className="management-team-warehouses"><legend>Warehouses</legend>{!known?!error&&<Loader>Loading warehouses…</Loader>:known.length?known.map(w=><label key={w}><input type="checkbox" checked={warehouses.includes(w)} onChange={e=>setWarehouses(old=>e.target.checked?[...old,w]:old.filter(v=>v!==w))}/>{w}</label>):<p>No warehouses are recorded yet.</p>}</fieldset>}
   {action==='new'&&<div className="pz-form-grid">
    <Field id="team-new-password" label="Password for this user" hint="At least 12 characters. Give it to them yourself; no email is sent."><input id="team-new-password" type="password" autoComplete="new-password" required minLength={12} maxLength={128} value={first} onChange={e=>setFirst(e.target.value)}/></Field>
    <Field id="team-new-password-again" label="Repeat password"><input id="team-new-password-again" type="password" autoComplete="new-password" required minLength={12} maxLength={128} value={second} onChange={e=>setSecond(e.target.value)}/></Field>
   </div>}
   <Field id="team-own-password" label="Your own password" hint={action==='access'?'This person is signed out and gets the new role at the next sign-in.':'Confirms that it is you.'}><input id="team-own-password" type="password" autoComplete="current-password" required maxLength={128} value={own} onChange={e=>setOwn(e.target.value)}/></Field>
   {error&&<p role="alert" className="form-error">{error}</p>}
   <div className="pz-action-row"><Button type="submit" variant={action==='active'&&person!.active?'warning':'primary'} loading={busy} loadingLabel="Saving…" disabled={same}>{action==='new'?'Add user':action==='access'?'Save role':person!.active?'Disable':'Enable'}</Button><Button disabled={busy} onClick={()=>{if(confirmLeaveWorkspace())onClose();}}>Cancel</Button></div>
  </form>
 </AccountsRecordDialog>;
}
