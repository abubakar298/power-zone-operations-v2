import {Loader} from '../ui/Loader.js';
import {useEffect,useMemo,useState,type ReactNode} from 'react';
import {api,type Session} from '../api.js';
import {Button} from '../ui/Button.js';
import {Field} from '../ui/Field.js';
import {FileUpload} from '../ui/FileUpload.js';
import {FinancialValue} from '../ui/FinancialValue.js';
import {StatusBadge} from '../ui/StatusBadge.js';
import {AccountsRecordDialog} from '../components/AccountsRecordDialog.js';
import {EvidencePreview} from '../components/EvidencePreview.js';
import {usePageChoice} from '../navigation/page-steps.js';
import {useBackStep} from '../navigation/useBackStep.js';
import {useUnsavedChanges} from '../hooks/useUnsavedChanges.js';
import {downloadDepartmentFile} from '../download-file.js';
import {displayDate,mblHighlightDays,mblStatuses,type MblStatus} from '../../shared/mbl-invoices.js';
import '../ui/accounts.css';
import './mbl-invoices.css';
import {DeleteButton} from '../ui/DeleteButton.js';
import {SearchInput} from '../ui/SearchInput.js';

/** MBL (Meezan Bank) invoice tracking, in Accounts. Brief: Muaz, November 2026.
 * Emails are notify-only; every email waits in the Outbox in Review mode. */
const areas=['invoices','outbox','summaries','settings'] as const;
type Area=typeof areas[number];
const weekdays=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
const tone=(s:MblStatus,days:number|null):'pending'|'success'|'warning'|'danger'=>s==='Paid'?'success':s==='Invoice pending'?'warning':(days??0)>mblHighlightDays?'danger':'pending';
function Money({value}:{value:string|null|undefined}){return value==null?<span className="mbl-tbc">TBC</span>:<FinancialValue value={value}/>;}
function fileToBase64(file:File){return new Promise<string>((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(String(r.result).replace(/^data:[^,]*,/,''));r.onerror=()=>reject(Error('The file could not be read.'));r.readAsDataURL(file);});}
async function uploadOf(file:File){
 const mediaType=file.type==='application/pdf'||/\.pdf$/i.test(file.name)?'application/pdf':file.type==='image/png'?'image/png':'image/jpeg';
 if(file.size>15*1024*1024)throw Error(`${file.name} is larger than 15 MB.`);
 return {filename:file.name,mediaType,base64:await fileToBase64(file)};
}
const errorText=(e:unknown)=>(e as Error)?.message||'Something went wrong. Try again.';
const todayPkt=()=>new Date(Date.now()+5*3600000).toISOString().slice(0,10);
function ActionError({message}:{message:string}){return message?<p role="alert" className="form-error">{message}</p>:null;}

export function MblInvoices({session}:{session:Session}){
 const [area,setArea]=usePageChoice<Area>('mblArea',areas,'invoices');
 const [summary,setSummary]=useState<any>(),[refresh,setRefresh]=useState(0),[error,setError]=useState('');
 const post=<T,>(path:string,body:unknown)=>api<T>('/mbl-invoices'+path,{csrf:session.csrfToken,body});
 useEffect(()=>{let live=true;api<any>('/mbl-invoices').then(d=>{if(live){setSummary(d);setError('');}}).catch(e=>{if(live)setError(errorText(e));});return()=>{live=false;};},[refresh]);
 const reload=()=>setRefresh(n=>n+1);
 const mode=summary?.mode;
 const cards:[Area,string,ReactNode,string][]=[
  ['invoices','Invoices',summary?summary.totals.pendingCount:'…',summary?'With MBL, not yet paid':'Loading'],
  ['outbox','Outbox',summary?summary.outbox.waiting+summary.outbox.failed:'…',summary?.outbox.failed?`${summary.outbox.failed} failed · needs attention`:'Emails waiting for Send'],
  ['summaries','Weekly summaries',summary?summary.summaries:'…','Every week, kept and downloadable'],
  ['settings','Settings',mode?(mode.delivery==='live'?'Live':'Test'):'…',mode?`${mode.send==='review'?'Review mode':'Auto mode'} · ${mode.contactsReady?'recipients set':'recipients not set'}`:'Loading'],
 ];
 return <section className="mbl-invoices">
  <header className="mbl-heading"><h2>MBL invoices</h2><p className="pz-caption">Meezan Bank invoices by MBL stamp date, with one daily submission email and one weekly status email to MBL.</p></header>
  {error&&<p role="alert" className="form-error">{error}</p>}
  {mode&&<ModeNotice mode={mode}/>}
  <div className="stage-grid workspace-buckets mbl-buckets" role="group" aria-label="MBL invoice tracking">
   {cards.map(([id,label,count,hint])=><Button key={id} variant="neutral" className={`stage-card ${area===id?'selected':''}`} aria-pressed={area===id} onClick={()=>setArea(id)}><span>{label}</span><strong>{count}</strong><small>{hint}</small></Button>)}
  </div>
  {area==='invoices'&&<InvoiceList data={summary} post={post} onChanged={reload} session={session}/>}
  {area==='outbox'&&<Outbox post={post} onChanged={reload}/>}
  {area==='summaries'&&<Summaries post={post}/>}
  {area==='settings'&&<SettingsPanel post={post} session={session} onChanged={reload}/>}
 </section>;
}
function ModeNotice({mode}:{mode:any}){
 const safe=mode.send==='review'||mode.delivery==='test';
 return <p className={`mbl-mode ${safe?'':'mbl-mode--live'}`} role="status">
  <strong>{mode.delivery==='live'?'Live':'Test mode'} · {mode.send==='review'?'Review mode':'Auto mode'}</strong>
  <span>{mode.delivery==='test'?'Emails go only to our internal CC list, never to MBL.':mode.contactsReady?'Emails go to the MBL contacts in Settings.':'MBL contacts are not set, so follow-ups and the weekly email are not made.'} {mode.send==='review'?'Nothing is sent until someone presses Send in the Outbox.':'Emails are sent automatically.'}</span>
 </p>;
}

// ---------- Invoices list ----------
function InvoiceList({data,post,onChanged,session}:{data:any;post:<T>(p:string,b:unknown)=>Promise<T>;onChanged:()=>void;session:Session}){
 const [status,setStatus]=useState<string>(''),[search,setSearch]=useState(''),[open,setOpen]=useState<string|null>(null),[adding,setAdding]=useState(false);
 if(!data)return <Loader>Loading MBL invoices…</Loader>;
 const counts=Object.fromEntries(mblStatuses.map(s=>[s,data.items.filter((i:any)=>i.status===s).length]));
 const rows=data.items.filter((i:any)=>(!status||i.status===status)&&`${i.invoice_number??''} ${i.po_reference} ${i.branch} ${i.description}`.toLowerCase().includes(search.trim().toLowerCase()));
 return <section className="accounts-list-panel">
  <header className="accounts-panel-heading"><h2>Invoices</h2><Button variant="primary" onClick={()=>setAdding(true)}>Add MBL invoice</Button></header>
  <dl className="mbl-totals">
   <div><dt>Total pending · PKR</dt><dd><FinancialValue value={data.totals.pending}/></dd><small>{data.totals.pendingCount} items with MBL{data.totals.tbc?` · ${data.totals.tbc} amount TBC`:''}</small></div>
   <div><dt>Over {mblHighlightDays} days with MBL</dt><dd className={data.totals.over30?'mbl-alert':''}>{data.totals.over30}</dd><small>Days since the MBL stamp date</small></div>
   <div><dt>Stamped scan needed</dt><dd className={data.totals.needsScan?'mbl-tbc':''}>{data.totals.needsScan}</dd><small>Added from Accounts → Billing; upload the scan</small></div>
   <div><dt>Not linked to Billing</dt><dd className={data.totals.notLinked?'mbl-tbc':''}>{data.totals.notLinked}</dd><small>Unpaid items whose payments cannot come from Accounts → Billing</small></div>
  </dl>
  {data.totals.billingUnreadable&&<p className="mbl-mode mbl-mode--live" role="status"><strong>Accounts → Billing could not be read</strong><span>Payments recorded in Billing are not shown just now. Refresh in a minute.</span></p>}
  <div className="mbl-filters">
   <Field id="mbl-search" label="Search invoice, PO, branch or description"><SearchInput id="mbl-search" type="search" value={search} onChange={e=>setSearch(e.target.value)}/></Field>
   <div className="mbl-status-filter" role="group" aria-label="Filter by status">
    <Button variant="neutral" aria-pressed={!status} onClick={()=>setStatus('')}>All · {data.items.length}</Button>
    {mblStatuses.map(s=><Button key={s} variant="neutral" aria-pressed={status===s} onClick={()=>setStatus(status===s?'':s)}>{s} · {counts[s]}</Button>)}
   </div>
  </div>
  <div className="pz-table-scroll"><table className="mbl-table mbl-table--wide">
   <thead><tr><th>SR#</th><th>Invoice</th><th>PO / reference</th><th>Branch / site</th><th className="accounts-money">Amount · PKR</th><th>Submitted on</th><th className="accounts-money">Days with MBL</th><th className="accounts-money">Balance · PKR</th><th>Status</th><th>Action</th></tr></thead>
   <tbody>{rows.map((i:any,n:number)=><tr key={i.id}>
    <td>{n+1}</td>
    <td><strong>{i.invoice_number??'Not raised yet'}</strong>{i.submitted_on&&!i.stamped&&<small className="mbl-needs-scan">Stamped scan needed</small>}{i.paused&&<small>Follow-ups paused</small>}</td>
    <td>{i.po_reference||<span className="accounts-missing">Not entered</span>}</td>
    <td><span className="mbl-primary">{i.branch||'Not entered'}</span>{i.description&&<small>{i.description}</small>}</td>
    <td className="accounts-money"><Money value={i.invoice_pending?null:i.amount}/></td>
    <td className="mbl-nowrap">{i.submitted_on?displayDate(i.submitted_on):<span className="accounts-missing">Not submitted</span>}</td>
    <td className={`accounts-money ${(i.daysWithMbl??0)>mblHighlightDays?'mbl-alert':''}`}>{i.daysWithMbl??'—'}</td>
    <td className="accounts-money"><Money value={i.balance}/></td>
    <td><StatusBadge tone={tone(i.status,i.daysWithMbl)}>{i.status}</StatusBadge>{!i.invoice_pending&&!billingLinked(i)&&<small className="mbl-needs-scan">Not linked to Billing</small>}</td>
    <td><Button variant="secondary" onClick={()=>setOpen(i.id)}>Open</Button></td>
   </tr>)}</tbody>
  </table>{!rows.length&&<div className="accounts-empty"><h3>{data.items.length?'No matching invoices':'No MBL invoices yet'}</h3><p>{data.items.length?'Change the search or status filter.':'Add an MBL invoice, or import the existing list from Settings → Import from CSV.'}</p></div>}</div>
  {open&&<InvoiceDialog id={open} post={post} session={session} onClose={()=>setOpen(null)} onChanged={onChanged}/>}
  {adding&&<InvoiceForm post={post} onClose={()=>setAdding(false)} onSaved={id=>{setAdding(false);onChanged();setOpen(id);}}/>}
 </section>;
}

/** Payments come from Accounts → Billing for items linked or matched to one Billing row. */
const billingLinked=(i:any)=>i.billing?.state==='linked'||i.billing?.state==='matched';

// ---------- Add / edit details ----------
const emptyForm={invoiceNumber:'',poReference:'',branch:'',description:'',amount:'',issueDate:'',invoicePending:false,billingRowId:null as string|null};
function InvoiceForm({post,item,onClose,onSaved}:{post:<T>(p:string,b:unknown)=>Promise<T>;item?:any;onClose:()=>void;onSaved:(id:string)=>void}){
 const initial=item?{invoiceNumber:item.invoice_number??'',poReference:item.po_reference,branch:item.branch,description:item.description,amount:item.amount??'',issueDate:item.issue_date??'',invoicePending:item.invoice_pending,billingRowId:item.billing_row_id}:emptyForm;
 const [f,setF]=useState(initial),[busy,setBusy]=useState(false),[error,setError]=useState(''),[billing,setBilling]=useState<any[]|null>(null),[billingBusy,setBillingBusy]=useState(false);
 const dirty=JSON.stringify(f)!==JSON.stringify(initial);useUnsavedChanges(dirty);
 const set=(k:keyof typeof f,v:unknown)=>setF(old=>({...old,[k]:v}));
 async function loadBilling(){setBillingBusy(true);try{setBilling((await api<any>('/mbl-invoices/billing-candidates')).rows);}catch(e){setError(errorText(e));}finally{setBillingBusy(false);}}
 function pick(id:string){
  const r=billing?.find(b=>b.id===id);
  if(!r){set('billingRowId',null);return;}
  setF(old=>({...old,billingRowId:r.id,invoiceNumber:old.invoiceNumber||r.invoice.split(' / ')[0]||'',poReference:old.poReference||r.po||'',branch:old.branch||r.site||'',amount:old.amount||r.amount||'',invoicePending:false}));
 }
 async function save(){
  setBusy(true);setError('');
  const body={invoiceNumber:f.invoiceNumber.trim()||null,poReference:f.poReference.trim(),branch:f.branch.trim(),description:f.description.trim(),amount:f.amount.replace(/,/g,'').trim()||null,issueDate:f.issueDate||null,invoicePending:f.invoicePending,billingRowId:f.billingRowId};
  try{const r=await post<{id:string}>(item?'/invoices/'+item.id:'/invoices',item?{...body,version:item.version}:body);setF(f);onSaved(r.id);}catch(e){setError(errorText(e));}finally{setBusy(false);}
 }
 return <AccountsRecordDialog title={item?'Edit invoice details':'Add MBL invoice'} reference="Meezan Bank Limited" onClose={onClose}>
  <section className="accounts-record-section">
   <h3>Accounts → Billing</h3>
   <p className="pz-caption">If this invoice is already in Accounts → Billing, link it so both show the same invoice. Billing itself is not changed.</p>
   {billing==null?<Button variant="neutral" loading={billingBusy} loadingLabel="Loading Billing rows" onClick={()=>void loadBilling()}>{f.billingRowId?'Change Billing link':'Find in Accounts → Billing'}</Button>:
    <Field id="mbl-billing" label="Meezan row in Accounts → Billing" hint={`${billing.length} Meezan rows. Rows already linked to another item are marked.`}><select id="mbl-billing" value={f.billingRowId??''} onChange={e=>pick(e.target.value)}><option value="">Not linked</option>{billing.map(b=><option key={b.id} value={b.id} disabled={!!b.trackedBy&&b.trackedBy.id!==item?.id}>{[b.invoice||'No number',b.site,b.category].filter(Boolean).join(' · ')}{b.trackedBy&&b.trackedBy.id!==item?.id?' (already tracked)':''}</option>)}</select></Field>}
   {f.billingRowId&&billing==null&&<p className="pz-caption">Linked to Billing row {f.billingRowId}.</p>}
  </section>
  <label className="mbl-check"><input type="checkbox" checked={f.invoicePending} onChange={e=>set('invoicePending',e.target.checked)}/> <span><strong>Invoice pending</strong><small>Goods delivered and MBL stamped the delivery, but our invoice is not raised yet. The amount shows as TBC and no emails are sent.</small></span></label>
  <div className="pz-form-grid">
   <Field id="mbl-number" label={f.invoicePending?'Invoice number (optional)':'Invoice number (required)'}><input id="mbl-number" value={f.invoiceNumber} onChange={e=>set('invoiceNumber',e.target.value)}/></Field>
   <Field id="mbl-amount" label={f.invoicePending?'Amount · PKR (optional)':'Amount · PKR (required)'} hint="Leave blank while the invoice is pending."><input id="mbl-amount" inputMode="decimal" value={f.amount} onChange={e=>set('amount',e.target.value)}/></Field>
   <Field id="mbl-po" label="PO / reference" hint="For example 1210037986"><input id="mbl-po" value={f.poReference} onChange={e=>set('poReference',e.target.value)}/></Field>
   <Field id="mbl-issue" label="Invoice date"><input id="mbl-issue" type="date" value={f.issueDate} onChange={e=>set('issueDate',e.target.value)}/></Field>
   <Field id="mbl-branch" label="Branch / site" hint="For example CHP-338-11/60"><input id="mbl-branch" value={f.branch} onChange={e=>set('branch',e.target.value)}/></Field>
   <Field id="mbl-description" label="Description" hint="For example 6 kW lithium battery"><input id="mbl-description" value={f.description} onChange={e=>set('description',e.target.value)}/></Field>
  </div>
  <div className="pz-action-row"><Button variant="neutral" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} loadingLabel="Saving" onClick={()=>void save()}>{item?'Save details':'Add invoice'}</Button></div>
  <ActionError message={error}/>
 </AccountsRecordDialog>;
}

// ---------- Invoice page ----------
function InvoiceDialog({id,post,session,onClose,onChanged}:{id:string;post:<T>(p:string,b:unknown)=>Promise<T>;session:Session;onClose:()=>void;onChanged:()=>void}){
 const [d,setD]=useState<any>(),[error,setError]=useState(''),[editing,setEditing]=useState(false),[n,setN]=useState(0);
 useBackStep(true,onClose);
 useEffect(()=>{let live=true;api<any>('/mbl-invoices/invoices/'+id).then(v=>{if(live)setD(v);}).catch(e=>{if(live)setError(errorText(e));});return()=>{live=false;};},[id,n]);
 const changed=()=>{setN(x=>x+1);onChanged();};
 if(!d)return <AccountsRecordDialog title="MBL invoice" onClose={onClose}>{error?<p role="alert" className="form-error">{error}</p>:<Loader>Loading the invoice…</Loader>}</AccountsRecordDialog>;
 const i=d.item;
 return <AccountsRecordDialog title={i.invoice_number??'Invoice not raised yet'} reference={i.po_reference?`PO ${i.po_reference}`:'MBL invoice'} subtitle={[i.branch,i.description].filter(Boolean).join(' · ')} wide onClose={onClose}>
  <section className="accounts-record-section">
   <div className="accounts-panel-heading"><h3>Summary</h3><StatusBadge tone={tone(i.status,i.daysWithMbl)}>{i.status}</StatusBadge></div>
   <dl className="accounts-facts mbl-facts">
    <div><dt>Amount · PKR</dt><dd><Money value={i.invoice_pending?null:i.amount}/></dd></div>
    <div><dt>Balance · PKR</dt><dd><Money value={i.balance}/></dd></div>
    <div><dt>Submitted on (MBL stamp date)</dt><dd>{i.submitted_on?displayDate(i.submitted_on):'Not submitted'}</dd></div>
    <div><dt>Days with MBL</dt><dd className={(i.daysWithMbl??0)>mblHighlightDays?'mbl-alert':''}>{i.daysWithMbl??'—'}</dd></div>
    <div><dt>Payments received · PKR</dt><dd><FinancialValue value={i.paidTotal}/></dd></div>
    <div><dt>Tax withheld · PKR</dt><dd><FinancialValue value={i.taxWithheldTotal}/></dd></div>
   </dl>
  </section>
  <section className="accounts-record-section">
   <div className="accounts-panel-heading"><h3>Invoice details</h3><Button variant="neutral" onClick={()=>setEditing(true)}>Edit details</Button></div>
   <dl className="accounts-facts">
    <div><dt>Invoice number</dt><dd>{i.invoice_number??'Not raised yet'}</dd></div><div><dt>PO / reference</dt><dd>{i.po_reference||'Not entered'}</dd></div>
    <div><dt>Branch / site</dt><dd>{i.branch||'Not entered'}</dd></div><div><dt>Description</dt><dd>{i.description||'Not entered'}</dd></div>
    <div><dt>Invoice date</dt><dd>{displayDate(i.issue_date)}</dd></div><div><dt>Accounts → Billing</dt><dd><span className="mbl-primary">{billingLinked(i)?[i.billing.invoice,i.billing.site].filter(Boolean).join(' · ')||'Linked':'Not linked'}</span><small>{i.billing?.note}</small></dd></div>
   </dl>
   {i.invoice_pending&&<p className="pz-caption">Invoice pending: no emails are sent for this item. When the invoice is raised, use Edit details to enter its number and amount and untick "Invoice pending".</p>}
  </section>
  <SubmissionSection item={i} files={d.files} post={post} session={session} onSaved={changed}/>
  <PaymentsSection item={i} post={post} onSaved={changed}/>
  <FollowUpSection item={i} next={d.nextFollowUp} post={post} onSaved={changed}/>
  <section className="accounts-record-section"><h3>Email history</h3>
   {d.emails.length?<div className="pz-table-scroll"><table className="mbl-table"><thead><tr><th>SR#</th><th>Email</th><th>Status</th><th>Date</th></tr></thead><tbody>{d.emails.map((e:any,k:number)=><tr key={e.id}><td>{k+1}</td><td><span className="mbl-primary">{emailLabel(e)}</span><small>{e.subject}</small></td><td><EmailStatus e={e}/></td><td>{new Date(e.sent_at??e.created_at).toLocaleString('en-GB',{timeZone:'Asia/Karachi',dateStyle:'medium',timeStyle:'short'})}</td></tr>)}</tbody></table></div>:<p className="pz-caption">No emails made for this invoice yet.</p>}
  </section>
  <section className="accounts-record-section"><h3>Activity</h3>
   <ol className="mbl-activity">{d.activity.map((a:any)=><li key={a.id}><span className="mbl-primary">{a.action}</span><small>{a.actor_name??'Automatic'} · {new Date(a.created_at).toLocaleString('en-GB',{timeZone:'Asia/Karachi',dateStyle:'medium',timeStyle:'short'})}{a.detail?.reason?` · ${a.detail.reason}`:''}{a.detail?.filename?` · ${a.detail.filename}`:''}</small></li>)}</ol>
  </section>
  {editing&&<InvoiceForm post={post} item={i} onClose={()=>setEditing(false)} onSaved={()=>{setEditing(false);changed();}}/>}
 </AccountsRecordDialog>;
}
const emailLabel=(e:any)=>e.kind==='digest'?'Daily submission email':e.kind==='weekly'?'Weekly status email':e.kind==='follow-up'?`Follow-up ${e.stage} (older, per invoice)`:e.kind==='submission'?'Submission confirmation (older, per invoice)':'Test email';
function EmailStatus({e}:{e:any}){
 const map:Record<string,[string,'pending'|'success'|'warning'|'danger']>={queued:['Waiting in Outbox','pending'],sending:['Sending','pending'],sent:['Sent to MBL','success'],test:['Sent (Test mode, internal only)','success'],failed:['Failed','danger'],discarded:['Discarded','warning']};
 const [label,t]=map[e.status]??[e.status,'pending'];
 return <><StatusBadge tone={t}>{label}</StatusBadge>{e.error&&<small>{e.error}</small>}</>;
}
function SubmissionSection({item,files,post,session,onSaved}:{item:any;files:any[];post:<T>(p:string,b:unknown)=>Promise<T>;session:Session;onSaved:()=>void}){
 const [date,setDate]=useState(item.submitted_on??''),[by,setBy]=useState(item.submitted_by||session.user.displayName),[method,setMethod]=useState(item.submission_method||'By hand'),[scan,setScan]=useState<File[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState(''),[invoiceFile,setInvoiceFile]=useState<File[]>([]);
 const stamped=files.filter(f=>f.kind==='stamped'),invoicePdf=files.filter(f=>f.kind==='invoice');
 async function record(){
  setBusy(true);setError('');setMessage('');
  try{const r=await post<any>(`/invoices/${item.id}/submission`,{version:item.version,submittedOn:date,submittedBy:by.trim(),method:method.trim()||'By hand',stamped:scan[0]?await uploadOf(scan[0]):null});setScan([]);setMessage(r.inDailyEmail?'Submission saved. It goes in the next daily submission email to MBL.':'Submission saved.');onSaved();}
  catch(e){setError(errorText(e));}finally{setBusy(false);}
 }
 async function addInvoicePdf(){setBusy(true);setError('');try{await post(`/invoices/${item.id}/files`,{kind:'invoice',file:await uploadOf(invoiceFile[0])});setInvoiceFile([]);onSaved();}catch(e){setError(errorText(e));}finally{setBusy(false);}}
 return <section className="accounts-record-section">
  <h3>{item.submitted_on?'Submission':'Record submission'}</h3>
  <p className="pz-caption">The MBL stamp date on our copy is the "Submitted on" date. Upload the scan of the stamped copy.{item.invoice_pending?' This item is invoice pending, so it is not in the emails to MBL.':' Saving puts it in the next daily submission email to MBL (one email a working day, when switched on in Settings).'}</p>
  <div className="pz-form-grid">
   <Field id="mbl-stamp-date" label="Submitted on (MBL stamp date, required)"><input id="mbl-stamp-date" type="date" max={todayPkt()} value={date} onChange={e=>setDate(e.target.value)}/></Field>
   <Field id="mbl-submitted-by" label="Submitted by"><input id="mbl-submitted-by" value={by} onChange={e=>setBy(e.target.value)}/></Field>
   <Field id="mbl-method" label="How it was submitted"><input id="mbl-method" value={method} onChange={e=>setMethod(e.target.value)}/></Field>
   <Field id="mbl-stamped" label={stamped.length?'Replace stamped copy (optional)':'Stamped copy scan (required)'} hint="PDF, JPEG or PNG, up to 15 MB."><FileUpload id="mbl-stamped" accept="application/pdf,image/jpeg,image/png" selectedFiles={scan} onChange={e=>setScan(Array.from(e.target.files??[]))} onClear={()=>setScan([])}/></Field>
  </div>
  <div className="pz-action-row"><Button variant="primary" loading={busy} loadingLabel="Saving" disabled={!date} onClick={()=>void record()}>{item.submitted_on?'Save submission changes':'Record submission'}</Button></div>
  <ActionError message={error}/>{message&&<p role="status">{message}</p>}
  <ul className="accounts-file-list">{[...stamped,...invoicePdf].map((f:any,k:number)=><li key={f.id}><span>{f.kind==='stamped'?(k===0?'Stamped copy (current)':'Stamped copy (earlier)'):'Invoice PDF'}<small>{f.filename} · {f.uploaded_by_name} · {displayDate(String(f.uploaded_at).slice(0,10))}</small></span><EvidencePreview url={'/api/mbl-invoices/files/'+f.id} title={f.filename} filename={f.filename} label="View"/></li>)}</ul>
  <div className="mbl-inline-upload"><Field id="mbl-invoice-pdf" label="Invoice PDF (optional)"><FileUpload id="mbl-invoice-pdf" accept="application/pdf" selectedFiles={invoiceFile} onChange={e=>setInvoiceFile(Array.from(e.target.files??[]))} onClear={()=>setInvoiceFile([])}/></Field><Button variant="secondary" disabled={!invoiceFile.length||busy} onClick={()=>void addInvoicePdf()}>Upload invoice PDF</Button></div>
 </section>;
}
function PaymentsSection({item,post,onSaved}:{item:any;post:<T>(p:string,b:unknown)=>Promise<T>;onSaved:()=>void}){
 const blank={receivedOn:'',amount:'',taxWithheld:'',reference:'',note:''};
 const [f,setF]=useState(blank),[key,setKey]=useState(()=>crypto.randomUUID()),[busy,setBusy]=useState(false),[error,setError]=useState(''),[removing,setRemoving]=useState<any>(),[reason,setReason]=useState('');
 const fromBilling=billingLinked(item);
 async function add(){setBusy(true);setError('');try{await post(`/invoices/${item.id}/payments`,{...f,amount:fromBilling?'0':f.amount.replace(/,/g,'').trim()||'0',taxWithheld:f.taxWithheld.replace(/,/g,'').trim()||'0',requestKey:key});setF(blank);setKey(crypto.randomUUID());onSaved();}catch(e){setError(errorText(e));}finally{setBusy(false);}}
 async function remove(){setBusy(true);setError('');try{await post(`/payments/${removing.id}/remove`,{reason});setRemoving(undefined);setReason('');onSaved();}catch(e){setError(errorText(e));}finally{setBusy(false);}}
 return <section className="accounts-record-section">
  <h3>Payments received</h3>
  <p className="pz-caption">{fromBilling?'Payments come from Accounts → Billing: record each payment there once and it shows here. Only tax withheld by MBL is entered here. The amount received plus tax withheld counts against the invoice balance.':'This invoice is not linked to Accounts → Billing, so its payments cannot come from there. Link it in Edit details; until then a payment can be entered here.'}</p>
  {item.billing?.detail&&<p className="pz-caption">{item.billing.detail}</p>}
  {item.billing?.notInBilling&&<p className="mbl-mode mbl-mode--live" role="status"><strong>Not in Billing</strong><span>{item.billing.notInBilling}</span></p>}
  {item.payments.length>0&&<div className="pz-table-scroll"><table className="mbl-table"><thead><tr><th>SR#</th><th>Date received</th><th className="accounts-money">Received · PKR</th><th className="accounts-money">Tax withheld · PKR</th><th>Reference</th><th>Action</th></tr></thead><tbody>
   {item.payments.map((p:any,k:number)=><tr key={p.id} className={p.removed?'mbl-removed':''}><td>{k+1}</td><td><span className="mbl-primary">{p.received_on?displayDate(p.received_on):'Date not recorded'}</span><small>{p.entered_by_name}{p.source==='here'&&fromBilling?' · entered here':''}{p.removed?` · Removed by ${p.removed_by_name}: ${p.removal_reason}`:''}</small></td><td className="accounts-money"><FinancialValue value={p.amount}/>{p.uncounted&&<small>Not counted: Billing counts payments</small>}</td><td className="accounts-money"><FinancialValue value={p.tax_withheld}/></td><td><span className="mbl-primary">{p.reference||'—'}</span>{p.note&&<small>{p.note}</small>}</td><td>{p.source==='billing'?<small>In Accounts → Billing</small>:!p.removed&&<DeleteButton label="Remove" onClick={()=>setRemoving(p)}/>}</td></tr>)}
  </tbody></table></div>}
  {removing&&<div className="mbl-confirm" role="group" aria-label="Remove payment"><Field id="mbl-remove-reason" label={`Reason for removing the payment of PKR ${removing.amount} (required)`}><input id="mbl-remove-reason" value={reason} onChange={e=>setReason(e.target.value)}/></Field><div className="pz-action-row"><Button variant="neutral" onClick={()=>{setRemoving(undefined);setReason('');}}>Keep payment</Button><DeleteButton labelled label="Remove payment" disabled={reason.trim().length<3} loading={busy} loadingLabel="Removing" onClick={()=>void remove()}/></div></div>}
  {item.billing?.state==='unavailable'?null:item.invoice_pending?<p className="pz-caption">Payments can be added once the invoice is raised.</p>:<>
   <div className="pz-form-grid mbl-payment-grid">
    <Field id="mbl-pay-date" label={fromBilling?'Date (required)':'Date received (required)'}><input id="mbl-pay-date" type="date" max={todayPkt()} value={f.receivedOn} onChange={e=>setF({...f,receivedOn:e.target.value})}/></Field>
    {!fromBilling&&<Field id="mbl-pay-amount" label="Amount received · PKR"><input id="mbl-pay-amount" inputMode="decimal" value={f.amount} onChange={e=>setF({...f,amount:e.target.value})}/></Field>}
    <Field id="mbl-pay-tax" label="Tax withheld · PKR"><input id="mbl-pay-tax" inputMode="decimal" value={f.taxWithheld} onChange={e=>setF({...f,taxWithheld:e.target.value})}/></Field>
    <Field id="mbl-pay-ref" label="Reference"><input id="mbl-pay-ref" value={f.reference} onChange={e=>setF({...f,reference:e.target.value})}/></Field>
    <Field id="mbl-pay-note" label="Note"><input id="mbl-pay-note" value={f.note} onChange={e=>setF({...f,note:e.target.value})}/></Field>
   </div>
   <div className="pz-action-row"><Button variant={fromBilling?'secondary':'primary'} disabled={!f.receivedOn||(fromBilling?!f.taxWithheld.trim():!f.amount.trim()&&!f.taxWithheld.trim())} loading={busy} loadingLabel="Saving" onClick={()=>void add()}>{fromBilling?'Add tax withheld':'Add payment entered here'}</Button></div>
  </>}
  <ActionError message={error}/>
 </section>;
}
function FollowUpSection({item,next,post,onSaved}:{item:any;next:any;post:<T>(p:string,b:unknown)=>Promise<T>;onSaved:()=>void}){
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 async function toggle(){setBusy(true);setError('');try{await post(`/invoices/${item.id}/pause`,{version:item.version,paused:!item.paused});onSaved();}catch(e){setError(errorText(e));}finally{setBusy(false);}}
 return <section className="accounts-record-section">
  <div className="accounts-panel-heading"><h3>Emails to MBL</h3><Button variant={item.paused?'secondary':'neutral'} loading={busy} loadingLabel="Saving" onClick={()=>void toggle()}>{item.paused?'Resume chasing':'Pause chasing'}</Button></div>
  <p className="pz-caption">{next.reason}</p>
  <ActionError message={error}/>
 </section>;
}

// ---------- Outbox ----------
function Outbox({post,onChanged}:{post:<T>(p:string,b:unknown)=>Promise<T>;onChanged:()=>void}){
 const [d,setD]=useState<any>(),[error,setError]=useState(''),[n,setN]=useState(0),[preview,setPreview]=useState<string|null>(null),[busy,setBusy]=useState(''),[rowError,setRowError]=useState<{id:string;message:string}>(),[showSent,setShowSent]=useState(false);
 useEffect(()=>{let live=true;api<any>('/mbl-invoices/outbox').then(v=>{if(live)setD(v);}).catch(e=>{if(live)setError(errorText(e));});return()=>{live=false;};},[n]);
 const reload=()=>{setN(x=>x+1);onChanged();};
 async function act(id:string,action:'send'|'discard'){setBusy(id+action);setRowError(undefined);try{await post(`/outbox/${id}/${action}`,{});reload();}catch(e){setRowError({id,message:errorText(e)});reload();}finally{setBusy('');}}
 if(error)return <p role="alert" className="form-error">{error}</p>;
 if(!d)return <Loader>Loading the Outbox…</Loader>;
 const waiting=d.rows.filter((r:any)=>['queued','sending','failed'].includes(r.status)),done=d.rows.filter((r:any)=>!['queued','sending','failed'].includes(r.status));
 const table=(rows:any[],actions:boolean)=><div className="pz-table-scroll"><table className="mbl-table"><thead><tr><th>SR#</th><th>Email</th><th>To</th><th>Status</th><th>Date</th><th>Action</th></tr></thead><tbody>{rows.map((r,k)=><tr key={r.id}>
  <td>{k+1}</td>
  <td><span className="mbl-primary">{emailLabel(r)}{r.invoice_number?` · ${r.invoice_number}`:''}</span><small>{r.subject}</small></td>
  <td><span className="mbl-primary">{r.to_addresses.join(', ')||<span className="accounts-missing">No recipients yet</span>}</span>{r.cc_addresses.length>0&&<small>CC {r.cc_addresses.join(', ')}</small>}<small>{r.mode==='test'?'Test mode · internal only':'Live · to MBL'}</small></td>
  <td><EmailStatus e={r}/>{rowError&&rowError.id===r.id&&<p role="alert" className="form-error">{rowError.message}</p>}</td>
  <td>{new Date(r.sent_at??r.discarded_at??r.created_at).toLocaleString('en-GB',{timeZone:'Asia/Karachi',dateStyle:'medium',timeStyle:'short'})}{r.sent_by_name&&<small>{r.sent_by_name}</small>}</td>
  <td><div className="pz-action-row mbl-row-actions"><Button variant="neutral" onClick={()=>setPreview(r.id)}>Preview</Button>{actions&&r.status!=='sending'&&<><Button variant="secondary" loading={busy===r.id+'send'} loadingLabel="Sending" disabled={!!busy} onClick={()=>void act(r.id,'send')}>Send</Button><Button variant="neutral" loading={busy===r.id+'discard'} loadingLabel="Discarding" disabled={!!busy} onClick={()=>void act(r.id,'discard')}>Discard</Button></>}</div></td>
 </tr>)}</tbody></table></div>;
 return <section className="accounts-list-panel">
  <header className="accounts-panel-heading"><h2>Outbox</h2><span>{waiting.length} waiting · {d.mode.delivery==='test'?'Test mode':'Live'} · {d.mode.send==='review'?'Review mode':'Auto mode'}</span></header>
  {!d.passwordSet&&<p className="mbl-mode" role="status"><strong>Mailbox password not entered</strong><span>Emails can be prepared but not sent until the mailbox owner enters the app password in Settings.</span></p>}
  <p className="pz-caption">Preview each email, then Send or Discard it. MBL gets at most one daily submission email (working days, only when something was submitted) and one weekly status email. A failed email shows its error; press Send to try again.</p>
  {waiting.length?table(waiting,true):<div className="accounts-empty"><h3>Nothing waiting</h3><p>The daily submission email and the weekly status email appear here.</p></div>}
  <Button variant="neutral" aria-expanded={showSent} onClick={()=>setShowSent(v=>!v)}>{showSent?'Hide':'Show'} sent and discarded · last 60 days · {done.length}</Button>
  {showSent&&(done.length?table(done,false):<p className="pz-caption">No sent or discarded emails in the last 60 days.</p>)}
  {preview&&<EmailPreview id={preview} onClose={()=>setPreview(null)}/>}
 </section>;
}
function EmailPreview({id,onClose}:{id:string;onClose:()=>void}){
 const [p,setP]=useState<any>(),[error,setError]=useState('');
 useEffect(()=>{api<any>('/mbl-invoices/outbox/'+id+'/preview').then(setP).catch(e=>setError(errorText(e)));},[id]);
 return <AccountsRecordDialog title={p?.subject??'Email preview'} reference={p?(p.mode==='test'?'Test mode · internal only':'Live · to MBL'):undefined} wide onClose={onClose}>
  {error&&<p role="alert" className="form-error">{error}</p>}
  {!p&&!error&&<Loader>Loading the preview…</Loader>}
  {p&&<><dl className="accounts-facts"><div><dt>To</dt><dd>{p.to.join(', ')||'No recipients yet'}</dd></div><div><dt>CC</dt><dd>{p.cc.join(', ')||'None'}</dd></div><div><dt>Attachments</dt><dd>{p.attachments.join(', ')||'None'}</dd></div></dl>
  <iframe className="mbl-preview-frame" title="Email preview" sandbox="" srcDoc={p.html}/></>}
 </AccountsRecordDialog>;
}

// ---------- Weekly summaries ----------
function Summaries({post}:{post:<T>(p:string,b:unknown)=>Promise<T>}){
 const [d,setD]=useState<any>(),[error,setError]=useState(''),[n,setN]=useState(0),[busy,setBusy]=useState(''),[actionError,setActionError]=useState(''),[message,setMessage]=useState('');
 useEffect(()=>{let live=true;api<any>('/mbl-invoices/summaries').then(v=>{if(live)setD(v);}).catch(e=>{if(live)setError(errorText(e));});return()=>{live=false;};},[n]);
 async function run(key:string,fn:()=>Promise<unknown>,done:string){setBusy(key);setActionError('');setMessage('');try{await fn();setMessage(done);setN(x=>x+1);}catch(e){setActionError(errorText(e));}finally{setBusy('');}}
 if(error)return <p role="alert" className="form-error">{error}</p>;
 if(!d)return <Loader>Loading weekly summaries…</Loader>;
 return <section className="accounts-list-panel">
  <header className="accounts-panel-heading"><h2>Weekly summaries</h2><Button variant="primary" loading={busy==='make'} loadingLabel="Making the summary" onClick={()=>void run('make',()=>post('/summaries',{}),'Summary made for the 7 days to today.')}>Make it now</Button></header>
  <p className="pz-caption">A summary is made every {weekdays[d.schedule.weekday]} at {d.schedule.time} PKT for the 7 days up to that day (on a weekend or listed holiday, the next working day; if the server was off, at the next start, up to 6 days late). It goes to MBL as the weekly status email, which is {d.schedule.emailEnabled?'on':'off'}{d.schedule.emailEnabled&&!d.schedule.contactsReady?', but has no recipients yet':''}.</p>
  <ActionError message={actionError}/>{message&&<p role="status">{message}</p>}
  {d.rows.length?<div className="pz-table-scroll"><table className="mbl-table"><thead><tr><th>SR#</th><th>Week</th><th className="accounts-money">Submitted · PKR</th><th className="accounts-money">Received · PKR</th><th className="accounts-money">Pending balance · PKR</th><th>Email</th><th>Action</th></tr></thead><tbody>
   {d.rows.map((w:any,k:number)=><tr key={w.id}>
    <td>{k+1}</td>
    <td><span className="mbl-primary">{displayDate(w.week_start)} to {displayDate(w.week_end)}</span><small>{w.automatic?'Automatic':'Made by '+(w.created_by_name??'someone')} · {new Date(w.created_at).toLocaleString('en-GB',{timeZone:'Asia/Karachi',dateStyle:'medium',timeStyle:'short'})}</small></td>
    <td className="accounts-money"><FinancialValue value={w.totals.submittedTotal}/><small>{w.totals.submittedCount} items{w.totals.submittedTbc?` · ${w.totals.submittedTbc} TBC`:''}</small></td>
    <td className="accounts-money"><FinancialValue value={w.totals.receivedTotal}/><small>{w.totals.paymentsCount} {w.totals.paymentsCount===1?'payment':'payments'}</small></td>
    <td className="accounts-money"><FinancialValue value={w.totals.pendingTotal}/><small>{w.totals.pendingCount} items · {w.totals.over30} over {mblHighlightDays} days</small></td>
    <td>{w.email?<EmailStatus e={w.email}/>:<span className="accounts-missing">Not emailed</span>}</td>
    <td><div className="pz-action-row mbl-row-actions"><EvidencePreview url={`/api/mbl-invoices/summaries/${w.id}/pdf?view=1`} title={`Weekly summary ${w.week_end}`} filename={`MBL weekly summary ${w.week_start} to ${w.week_end}.pdf`} label="View"/><Button variant="secondary" disabled={!!busy} onClick={()=>void run('dl'+w.id,()=>downloadDepartmentFile(`/api/mbl-invoices/summaries/${w.id}/pdf`,`MBL weekly summary ${w.week_start} to ${w.week_end}.pdf`),'Download started.')}>Download</Button>{(!w.email||w.email.status==='discarded')&&<Button variant="neutral" loading={busy==='q'+w.id} loadingLabel="Adding to Outbox" disabled={!!busy} onClick={()=>void run('q'+w.id,()=>post(`/summaries/${w.id}/email`,{}),'The weekly status email is waiting in the Outbox.')}>Email it</Button>}</div></td>
   </tr>)}</tbody></table></div>:<div className="accounts-empty"><h3>No summaries yet</h3><p>The first one is made at the next scheduled time, or press Make it now.</p></div>}
 </section>;
}

// ---------- Settings ----------
const lines=(v:string)=>v.split(/[\n,;]+/).map(s=>s.trim()).filter(Boolean);
function SettingsPanel({post,session,onChanged}:{post:<T>(p:string,b:unknown)=>Promise<T>;session:Session;onChanged:()=>void}){
 const [s,setS]=useState<any>(),[f,setF]=useState<any>(),[error,setError]=useState(''),[n,setN]=useState(0),[busy,setBusy]=useState(''),[saveError,setSaveError]=useState(''),[message,setMessage]=useState(''),[confirm,setConfirm]=useState<any>();
 const [password,setPassword]=useState(''),[pwError,setPwError]=useState(''),[pwMessage,setPwMessage]=useState(''),[testTo,setTestTo]=useState(session.user.email),[testError,setTestError]=useState(''),[testMessage,setTestMessage]=useState('');
 useEffect(()=>{let live=true;api<any>('/mbl-invoices/settings').then(v=>{if(!live)return;setS(v);setF(formOf(v));}).catch(e=>{if(live)setError(errorText(e));});return()=>{live=false;};},[n]);
 const dirty=!!s&&!!f&&JSON.stringify(f)!==JSON.stringify(formOf(s));useUnsavedChanges(dirty||!!password);
 const body=useMemo(()=>f&&({version:s.version,mblTo:lines(f.mblTo),mblCc:lines(f.mblCc),internalCc:lines(f.internalCc),signature:f.signature,firstFollowUpDays:Number(f.firstFollowUpDays),weeklyEnabled:f.weeklyEnabled,digestEnabled:f.digestEnabled,digestTime:f.digestTime,holidays:lines(f.holidays),replyTo:f.replyTo.trim(),summaryWeekday:Number(f.summaryWeekday),summaryTime:f.summaryTime,sendMode:f.sendMode,deliveryMode:f.deliveryMode,senderName:f.senderName.trim(),senderAddress:f.senderAddress.trim(),smtpHost:f.smtpHost.trim(),smtpPort:Number(f.smtpPort),footerAddress:f.footerAddress,footerUan:f.footerUan}),[f,s]);
 if(error)return <p role="alert" className="form-error">{error}</p>;
 if(!s||!f)return <Loader>Loading settings…</Loader>;
 const set=(k:string,v:unknown)=>setF((old:any)=>({...old,[k]:v}));
 async function save(acknowledgeQueue=false){
  setBusy('save');setSaveError('');setMessage('');
  try{const r=await post<any>('/settings',{...body,...(acknowledgeQueue?{acknowledgeQueue:true}:{})});
   if(r.needsConfirmation){setConfirm(r);return;}
   setConfirm(undefined);setMessage(r.passwordCleared?'Settings saved. The sender changed, so the old mailbox password was removed: the new mailbox owner enters theirs below.':'Settings saved.');setN(x=>x+1);onChanged();
  }catch(e){setSaveError(errorText(e));}finally{setBusy('');}
 }
 async function savePassword(){setBusy('pw');setPwError('');setPwMessage('');try{await post('/settings/password',{password});setPassword('');setPwMessage('Password saved. It is stored encrypted and is never shown again.');setN(x=>x+1);}catch(e){setPwError(errorText(e));}finally{setBusy('');}}
 async function removePassword(){setBusy('pwr');setPwError('');setPwMessage('');try{await post('/settings/password/remove',{});setPwMessage('Password removed. Nothing can be sent until a password is entered again.');setN(x=>x+1);}catch(e){setPwError(errorText(e));}finally{setBusy('');}}
 async function sendTest(){setBusy('test');setTestError('');setTestMessage('');try{await post('/settings/test-email',{to:testTo.trim()});setTestMessage(`Test email sent to ${testTo.trim()}. Check that mailbox.`);}catch(e){setTestError(errorText(e));}finally{setBusy('');}}
 return <section className="mbl-settings">
  <section className="accounts-list-panel">
   <header className="accounts-panel-heading"><h2>Sending</h2></header>
   <div className="pz-form-grid">
    <fieldset className="mbl-choice"><legend>Delivery</legend>
     <label><input type="radio" name="mbl-delivery" checked={f.deliveryMode==='test'} onChange={()=>set('deliveryMode','test')}/> <span><strong>Test</strong><small>Emails go only to our internal CC list below, never to MBL.</small></span></label>
     <label><input type="radio" name="mbl-delivery" checked={f.deliveryMode==='live'} onChange={()=>set('deliveryMode','live')}/> <span><strong>Live</strong><small>Emails go To the MBL contacts, CC MBL CC and our internal CC.</small></span></label>
    </fieldset>
    <fieldset className="mbl-choice"><legend>Send mode</legend>
     <label><input type="radio" name="mbl-send" checked={f.sendMode==='review'} onChange={()=>set('sendMode','review')}/> <span><strong>Review</strong><small>Every email waits in the Outbox until someone presses Send.</small></span></label>
     <label><input type="radio" name="mbl-send" checked={f.sendMode==='auto'} onChange={()=>set('sendMode','auto')}/> <span><strong>Auto</strong><small>Emails are sent automatically. Use only once the emails are trusted.</small></span></label>
    </fieldset>
   </div>
  </section>
  <section className="accounts-list-panel">
   <header className="accounts-panel-heading"><h2>Recipients</h2></header>
   <div className="pz-form-grid">
    <Field id="mbl-to" label="MBL To addresses" hint="One per line. Leave empty until the MBL contacts are confirmed."><textarea id="mbl-to" rows={3} value={f.mblTo} onChange={e=>set('mblTo',e.target.value)}/></Field>
    <Field id="mbl-cc" label="MBL CC addresses" hint="One per line."><textarea id="mbl-cc" rows={3} value={f.mblCc} onChange={e=>set('mblCc',e.target.value)}/></Field>
    <Field id="mbl-internal" label="Our internal CC list" hint="One per line. In Test mode, emails go only to these addresses."><textarea id="mbl-internal" rows={3} value={f.internalCc} onChange={e=>set('internalCc',e.target.value)}/></Field>
   </div>
  </section>
  <section className="accounts-list-panel">
   <header className="accounts-panel-heading"><h2>Emails to MBL</h2></header>
   <p className="pz-caption">MBL gets at most two kinds of email, never one per invoice. Both go on working days only.</p>
   {!s.contactsReady&&<p className="mbl-mode mbl-mode--live" role="status"><strong>No recipients yet</strong><span>{s.delivery_mode==='test'?'Add our internal CC list above and save: in Test mode emails go only there.':'Add the MBL To addresses above and save.'} Until then no emails are made.</span></p>}
   <label className="mbl-check"><input type="checkbox" checked={f.digestEnabled} onChange={e=>set('digestEnabled',e.target.checked)}/> <span><strong>Daily submission email</strong><small>One email listing the invoices whose MBL stamp was recorded since the last one, with their stamped copies. Only on days something was submitted.</small></span></label>
   <div className="pz-form-grid">
    <Field id="mbl-digest-time" label="Daily email time (PKT)"><input id="mbl-digest-time" type="time" value={f.digestTime} onChange={e=>set('digestTime',e.target.value)}/></Field>
   </div>
   <label className="mbl-check"><input type="checkbox" checked={f.weeklyEnabled} onChange={e=>set('weeklyEnabled',e.target.checked)}/> <span><strong>Weekly status email</strong><small>One email with the weekly summary: what was submitted and received this week and every invoice still with MBL, oldest first. The summary PDF is made and kept every week either way.</small></span></label>
   <div className="pz-form-grid">
    <Field id="mbl-day" label="Weekly email day"><select id="mbl-day" value={f.summaryWeekday} onChange={e=>set('summaryWeekday',e.target.value)}>{weekdays.map((d,k)=><option key={d} value={k}>{d}</option>)}</select></Field>
    <Field id="mbl-time" label="Weekly email time (PKT)"><input id="mbl-time" type="time" value={f.summaryTime} onChange={e=>set('summaryTime',e.target.value)}/></Field>
    <Field id="mbl-first" label="Attach stamped copies after (days with MBL)" hint="Invoices with MBL this long or longer get their stamped copy attached."><input id="mbl-first" type="number" min={1} max={365} value={f.firstFollowUpDays} onChange={e=>set('firstFollowUpDays',e.target.value)}/></Field>
    <Field id="mbl-holidays" label="Holidays" hint="One date per line, for example 2026-12-25. Emails due that day go on the next working day."><textarea id="mbl-holidays" rows={3} value={f.holidays} onChange={e=>set('holidays',e.target.value)}/></Field>
   </div>
  </section>
  <section className="accounts-list-panel">
   <header className="accounts-panel-heading"><h2>Sender and signature</h2></header>
   <div className="pz-form-grid">
    <Field id="mbl-sender-name" label="Sender name"><input id="mbl-sender-name" value={f.senderName} onChange={e=>set('senderName',e.target.value)}/></Field>
    <Field id="mbl-sender" label="Sender mailbox" hint="Changing it removes the saved password."><input id="mbl-sender" type="email" value={f.senderAddress} onChange={e=>set('senderAddress',e.target.value)}/></Field>
    <Field id="mbl-reply-to" label="Reply-To address" hint="If MBL replies, it reaches this Accounts person. Leave empty to use the sender mailbox."><input id="mbl-reply-to" type="email" value={f.replyTo} onChange={e=>set('replyTo',e.target.value)}/></Field>
    <Field id="mbl-host" label="SMTP server"><input id="mbl-host" value={f.smtpHost} onChange={e=>set('smtpHost',e.target.value)}/></Field>
    <Field id="mbl-port" label="SMTP port" hint="465 for Gmail."><input id="mbl-port" type="number" min={1} max={65535} value={f.smtpPort} onChange={e=>set('smtpPort',e.target.value)}/></Field>
    <Field id="mbl-signature" label="Email signature"><textarea id="mbl-signature" rows={3} value={f.signature} onChange={e=>set('signature',e.target.value)}/></Field>
    <Field id="mbl-footer" label="Footer address"><textarea id="mbl-footer" rows={3} value={f.footerAddress} onChange={e=>set('footerAddress',e.target.value)}/></Field>
    <Field id="mbl-uan" label="Footer UAN"><input id="mbl-uan" value={f.footerUan} onChange={e=>set('footerUan',e.target.value)}/></Field>
   </div>
  </section>
  {confirm&&<section className="accounts-list-panel mbl-warning" role="alert">
   <h2>Emails will start going to MBL</h2>
   <p>{f.weeklyEnabled?`The next weekly status email (${weekdays[Number(f.summaryWeekday)]} ${f.summaryTime} PKT) will list ${confirm.overdue.length} ${confirm.overdue.length===1?'invoice':'invoices'} still with MBL, ${confirm.overdue.filter((o:any)=>o.attached).length} with the stamped copy attached.`:'The weekly status email is off.'}{f.digestEnabled?` The next daily submission email will cover ${confirm.waiting} recently submitted ${confirm.waiting===1?'invoice':'invoices'}.`:''} {f.sendMode==='review'?'In Review mode each email waits in the Outbox until someone presses Send.':'In Auto mode they are sent without review.'}</p>
   {confirm.overdue.length>0&&<div className="pz-table-scroll"><table className="mbl-table"><thead><tr><th>SR#</th><th>Invoice</th><th>Branch / site</th><th>Submitted on</th><th className="accounts-money">Days with MBL</th><th>Stamped copy</th></tr></thead><tbody>{confirm.overdue.map((o:any,k:number)=><tr key={o.id}><td>{k+1}</td><td>{o.invoiceNumber}</td><td>{o.branch||'Not entered'}</td><td>{displayDate(o.submittedOn)}</td><td className="accounts-money">{o.daysWithMbl}</td><td>{o.attached?'Attached':'Not yet'}</td></tr>)}</tbody></table></div>}
   <div className="pz-action-row"><Button variant="neutral" onClick={()=>setConfirm(undefined)}>Cancel</Button><Button variant="warning" loading={busy==='save'} loadingLabel="Saving" onClick={()=>void save(true)}>Save and start emails to MBL</Button></div>
  </section>}
  <div className="pz-action-row mbl-save"><Button variant="primary" disabled={!dirty} loading={busy==='save'} loadingLabel="Saving settings" onClick={()=>void save()}>Save settings</Button>{dirty&&<span className="pz-caption">Unsaved changes</span>}</div>
  <ActionError message={saveError}/>{message&&<p role="status">{message}</p>}
  <section className="accounts-list-panel">
   <header className="accounts-panel-heading"><h2>Mailbox password</h2>{s.passwordSet?<StatusBadge tone="success">Saved</StatusBadge>:<StatusBadge tone="warning">Not entered</StatusBadge>}</header>
   <p className="pz-caption">The owner of {s.sender_address} creates a Google app password (Google Account → Security → App passwords) and types it here. It is stored encrypted and never shown again.{s.passwordSet&&s.password_set_at?` Saved by ${s.password_set_by_name??'someone'} on ${new Date(s.password_set_at).toLocaleString('en-GB',{timeZone:'Asia/Karachi',dateStyle:'medium',timeStyle:'short'})}.`:''}</p>
   {!s.secretKeyReady&&<p role="alert" className="form-error">The server is not set up to store the password yet: MBL_EMAIL_SECRET_KEY must be added in Render first.</p>}
   <div className="mbl-inline-upload"><Field id="mbl-password" label={s.passwordSet?'Replace app password':'App password'}><input id="mbl-password" type="password" autoComplete="new-password" value={password} onChange={e=>setPassword(e.target.value)}/></Field><Button variant="primary" disabled={password.trim().length<8||!s.secretKeyReady} loading={busy==='pw'} loadingLabel="Saving password" onClick={()=>void savePassword()}>Save password</Button>{s.passwordSet&&<Button variant="neutral" loading={busy==='pwr'} loadingLabel="Removing" onClick={()=>void removePassword()}>Remove password</Button>}</div>
   <ActionError message={pwError}/>{pwMessage&&<p role="status">{pwMessage}</p>}
   <div className="mbl-inline-upload"><Field id="mbl-test-to" label="Send a test email to" hint="One of our own mailboxes."><input id="mbl-test-to" type="email" value={testTo} onChange={e=>setTestTo(e.target.value)}/></Field><Button variant="secondary" disabled={!s.passwordSet||!testTo.trim()} loading={busy==='test'} loadingLabel="Sending test email" onClick={()=>void sendTest()}>Send test email</Button></div>
   <ActionError message={testError}/>{testMessage&&<p role="status">{testMessage}</p>}
  </section>
  <ImportPanel post={post} onImported={onChanged}/>
 </section>;
}
function formOf(s:any){return {mblTo:s.mbl_to.join('\n'),mblCc:s.mbl_cc.join('\n'),internalCc:s.internal_cc.join('\n'),signature:s.signature,firstFollowUpDays:String(s.first_follow_up_days),weeklyEnabled:s.weekly_enabled,digestEnabled:s.digest_enabled,digestTime:s.digest_time,holidays:(s.holidays??[]).join('\n'),replyTo:s.reply_to??'',summaryWeekday:String(s.summary_weekday),summaryTime:s.summary_time,sendMode:s.send_mode,deliveryMode:s.delivery_mode,senderName:s.sender_name,senderAddress:s.sender_address,smtpHost:s.smtp_host,smtpPort:String(s.smtp_port),footerAddress:s.footer_address,footerUan:s.footer_uan};}

function ImportPanel({post,onImported}:{post:<T>(p:string,b:unknown)=>Promise<T>;onImported:()=>void}){
 const [csv,setCsv]=useState<File[]>([]),[files,setFiles]=useState<File[]>([]),[plan,setPlan]=useState<any>(),[busy,setBusy]=useState(''),[error,setError]=useState(''),[result,setResult]=useState('');
 async function run(dryRun:boolean){
  setBusy(dryRun?'check':'import');setError('');setResult('');
  try{
   const r=await post<any>('/import',{csv:await csv[0].text(),dryRun});setPlan(r);
   if(!dryRun&&r.applied){
    const byName=new Map(files.map(f=>[f.name.toLowerCase(),f]));let uploaded=0;const missing:string[]=[];
    for(const c of r.created){for(const [kind,name] of [['stamped',c.stampedFile],['invoice',c.invoiceFile]] as const){if(!name)continue;const file=byName.get(String(name).toLowerCase());if(!file){missing.push(name);continue;}await post(`/invoices/${c.id}/files`,{kind,file:await uploadOf(file)});uploaded++;}}
    setResult(`${r.created.length} items imported, ${uploaded} files attached.${missing.length?` Not found among the chosen files: ${missing.join(', ')}. Upload them on each item.`:''}`);onImported();
   }
  }catch(e){setError(errorText(e));}finally{setBusy('');}
 }
 const creates=plan?.rows.filter((r:any)=>r.action==='create').length??0;
 return <section className="accounts-list-panel">
  <header className="accounts-panel-heading"><h2>Import from CSV</h2></header>
  <p className="pz-caption">For moving the existing list over (for example Muaz's export). Check first: nothing is saved until you press Import. Items already tracked are skipped, and invoice numbers found in Accounts → Billing are linked to that row. Imported items make no submission emails. Choose the stamped PDFs too; they are matched by the file names in the CSV.</p>
  <div className="pz-form-grid">
   <Field id="mbl-import-csv" label="CSV file (required)"><FileUpload id="mbl-import-csv" accept=".csv,text/csv" selectedFiles={csv} onChange={e=>{setCsv(Array.from(e.target.files??[]));setPlan(undefined);}} onClear={()=>{setCsv([]);setPlan(undefined);}}/></Field>
   <Field id="mbl-import-files" label="Stamped copies and invoice PDFs (optional)"><FileUpload id="mbl-import-files" multiple accept="application/pdf,image/jpeg,image/png" selectedFiles={files} onChange={e=>setFiles(Array.from(e.target.files??[]))} onClear={()=>setFiles([])}/></Field>
  </div>
  <div className="pz-action-row"><Button variant="secondary" disabled={!csv.length||!!busy} loading={busy==='check'} loadingLabel="Checking" onClick={()=>void run(true)}>Check CSV</Button>{plan&&!plan.applied&&!plan.errors.length&&creates>0&&<Button variant="primary" disabled={!!busy} loading={busy==='import'} loadingLabel="Importing" onClick={()=>void run(false)}>Import {creates} items</Button>}</div>
  <ActionError message={error}/>{result&&<p role="status">{result}</p>}
  {plan&&<>{plan.errors.map((e:string)=><p key={e} role="alert" className="form-error">{e}</p>)}{plan.billingNote&&<p className="pz-caption">{plan.billingNote}</p>}
   {plan.rows.length>0&&<div className="pz-table-scroll"><table className="mbl-table"><thead><tr><th>SR#</th><th>CSV line</th><th>Invoice</th><th className="accounts-money">Amount · PKR</th><th>Submitted on</th><th>Result</th></tr></thead><tbody>{plan.rows.map((r:any,k:number)=><tr key={r.line}><td>{k+1}</td><td>{r.line}</td><td><span className="mbl-primary">{r.values.invoiceNumber??'Invoice pending'}</span><small>{[r.values.poReference,r.values.branch,r.values.description].filter(Boolean).join(' · ')}</small></td><td className="accounts-money"><Money value={r.values.invoicePending?null:r.values.amount}/></td><td>{displayDate(r.values.submittedOn)}</td><td><StatusBadge tone={r.action==='create'?'success':'warning'}>{r.action==='create'?(plan.applied?'Imported':'Will be imported'):'Skipped'}</StatusBadge><small>{r.reason??r.billingNote??''}</small></td></tr>)}</tbody></table></div>}</>}
 </section>;
}
