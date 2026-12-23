import {Loader} from '../../ui/Loader.js';
import {useEffect,useState} from 'react';
import {api,type Session} from '../../api.js';
import {Button} from '../../ui/Button.js';
import {Editor,EvidenceLinks,useSave} from './forms.js';
import {decimalDisplay} from '../../numbers.js';
import type {Evidence} from './types.js';
import type {ReportEntry} from '../../../server/inventory/reconciliation.js';
const blank:ReportEntry={start:'',end:'',panelCount:'',panelWattage:'',usage:{},remarks:'',expectedReturns:'',receivedReturns:'',extra:[]};
export function HistoricalQcUsage({boardId,session,evidence,onSaved}:{boardId:string;session:Session;evidence:Evidence[];onSaved:()=>void}){
 const [data,setData]=useState<any>(),[error,setError]=useState(''),[notice,setNotice]=useState('');
 async function load(){setError('');try{setData(await api('/material-dispatches/qc/sites/'+encodeURIComponent(boardId)+'/historical-usage'));}catch(e){setError((e as Error).message);}}
 useEffect(()=>{setData(undefined);void load();},[boardId]);
 return <section className="pz-stack"><h3>Historical Site Material Usage</h3><p>The original dispatch is retained. Use the signed delivery and usage documents to verify actual quantities; no warehouse OUT or return IN is created here.</p>{error&&<p role="alert" className="form-error">{error}</p>}{notice&&<p role="status" className="ob-success">{notice}</p>}{data&&evidence.length>0&&<EvidenceLinks siteId={boardId} files={evidence}/>}{data?<HistoricalUsageForm key={boardId+':'+data.version} boardId={boardId} data={data} session={session} onSaved={()=>{setNotice('Usage saved. Verified entries are available in Accounts Material Costing & PT Entry. Warehouse stock is unchanged.');onSaved();void load();}}/>:!error&&<Loader>Loading historical issued-material references…</Loader>}</section>;
}
function HistoricalUsageForm({boardId,data,session,onSaved}:{boardId:string;data:any;session:Session;onSaved:()=>void}){
 const [entry,setEntry]=useState<ReportEntry>(data.entry??blank),[reason,setReason]=useState(''),post=useSave(session);
 const dirty=JSON.stringify(entry)!==JSON.stringify(data.entry??blank)||reason!=='';
 function save(verify:boolean){if(data.locked)return;void post.save('/material-dispatches/qc/sites/'+encodeURIComponent(boardId)+'/historical-usage',{version:data.version,entry,reason,verify},onSaved);}
 if(data.linkedIssues){
  const hold=(data.linkReview&&'Waiting for the Inventory head to confirm this old DO note: '+data.linkReview)||(data.needsSignedDo?'Attach the signed delivery DO in Delivery.':data.needsVso?'Record the signed VSO in Job Completion.':'');
  return <div className="pz-stack">
   {hold&&<p role="status">{hold}</p>}
   {data.locked?<p>Usage is locked because the job was submitted or closed.</p>:
    <Editor dirty={dirty} busy={post.busy} error={post.error} label={hold?'Save Usage Draft':'Verify Usage'} onCancel={()=>{setEntry(data.entry??blank);setReason('');}} onSubmit={()=>save(!hold)}>
     <label>Verification note<input required minLength={3} maxLength={2000} value={reason} onChange={e=>setReason(e.target.value)}/></label>
     <div className="pz-table-scroll">
      <table className="ops-table qc-usage-table qc-history-usage-table">
       <thead><tr><th>SR#</th><th>Item / description</th><th>DO reference</th><th>UOM</th><th>Issued</th><th>Actual used</th></tr></thead>
       <tbody>{data.issued.map((line:any,index:number)=><tr key={line.key}>
        <td><span className="qc-usage-primary">{index+1}</span></td><td><strong>{line.itemId}</strong><small>{line.description}</small></td>
        <td><span className="qc-usage-primary">{line.reference}</span></td><td><span className="qc-usage-primary">{line.unit}</span></td><td><span className="qc-usage-primary">{decimalDisplay(line.issued)}</span></td>
        <td><input aria-label={'Actual used '+line.itemId+' '+line.reference+' row '+(index+1)} inputMode="decimal"
         required={!hold} pattern="[0-9]+([.][0-9]{1,4})?" value={entry.usage[line.key]??''}
         onChange={e=>setEntry({...entry,usage:{...entry.usage,[line.key]:e.target.value}})}/></td>
       </tr>)}</tbody>
      </table>
     </div>
     <p>Use the signed site documents to verify quantities. Enter zero where an issued item was unused.</p>
     {!hold&&<Button variant="secondary" disabled={post.busy||reason.trim().length<3} onClick={()=>save(false)}>Save usage draft</Button>}
    </Editor>}
  </div>;
 }
 return <><details><summary>Issued materials · historical DO references ({data.issued.length})</summary>{!data.issued.length?<p>No item-level historical issue reference is linked. Review the signed DO above; approved BOQ quantities must not be treated as issued quantities.</p>:<div className="pz-table-scroll"><table className="ops-table qc-usage-table"><thead><tr><th>SR#</th><th>Item / description</th><th>UOM</th><th>Issued</th></tr></thead><tbody>{data.issued.map((l:any,i:number)=><tr key={l.key}><td>{i+1}</td><td><strong>{l.itemId}</strong><small>{l.description}</small></td><td>{l.unit}</td><td>{l.issued===null?'Not recorded':decimalDisplay(l.issued)}</td></tr>)}</tbody></table></div>}</details>
  {data.locked?<p>This report already has a PT entry or Management submission. Accounts must review a correction before its quantities can change.</p>:<Editor dirty={dirty} busy={post.busy} error={post.error} label="Verify Usage & Send to Accounts" onCancel={()=>{setEntry(data.entry??blank);setReason('');}} onSubmit={()=>save(true)}>
   <div className="pz-form-grid"><label>Entry reference / source<input required minLength={3} maxLength={2000} value={reason} onChange={e=>setReason(e.target.value)}/></label><label>Source notes<textarea maxLength={4000} value={entry.remarks} onChange={e=>setEntry({...entry,remarks:e.target.value})}/></label></div>
   {data.lines.some((l:any)=>l.group==='watt')&&<div className="pz-form-grid"><label>Actual installed panel count<input inputMode="decimal" value={entry.panelCount} onChange={e=>setEntry({...entry,panelCount:e.target.value})}/></label><label>Panel wattage<input inputMode="decimal" value={entry.panelWattage} onChange={e=>setEntry({...entry,panelWattage:e.target.value})}/></label></div>}
   <div className="pz-table-scroll"><table className="ops-table qc-usage-table"><thead><tr><th>SR#</th><th>Item / description</th><th>UOM</th><th>Approved BOQ</th><th>Actual used · VSO</th></tr></thead><tbody>{data.lines.filter((l:any)=>l.group!=='watt').map((l:any,i:number)=><tr key={l.key}><td>{i+1}</td><td><strong>{l.description}</strong></td><td>{l.unit}</td><td>{decimalDisplay(l.approved)}</td><td><input aria-label={'Actual used '+l.key} inputMode="decimal" pattern="[0-9]+([.][0-9]{1,4})?" value={entry.usage[l.key]??''} onChange={e=>setEntry({...entry,usage:{...entry.usage,[l.key]:e.target.value}})}/></td></tr>)}</tbody></table></div>
   <section className="pz-stack"><h3>Additional Parent reconciliation cables</h3><p>Include only cables absent from the screenshot/BOQ. Retain their recorded quantities and units; warehouse stock is unchanged.</p><Button variant="secondary" onClick={()=>setEntry({...entry,extra:(data.additionalCables??[]).filter((c:any)=>c.used!=='').map(({description,unit,used}:any)=>({description,unit,used}))})}>Include recorded additional cables</Button>{entry.extra.length>0&&<div className="pz-table-scroll"><table className="ops-table"><thead><tr><th>SR#</th><th>Cable</th><th>UOM</th><th>Parent used</th></tr></thead><tbody>{entry.extra.map((c,i)=><tr key={c.description+'|'+c.unit}><td>{i+1}</td><td>{c.description}</td><td>{c.unit}</td><td>{decimalDisplay(c.used)}</td></tr>)}</tbody></table></div>}</section>
   <p>Use screenshot quantities, with Parent reconciliation quantities taking precedence where they differ. Leave unconfirmed quantities blank and save a draft. Other reconciliation-only items are left for later; warehouse returns are recorded separately.</p><Button variant="secondary" disabled={post.busy||reason.trim().length<3} onClick={()=>save(false)}>Save usage draft</Button>
  </Editor>}</>;
}
