import type {PoolClient} from 'pg';
import {HttpError} from '../http/errors.js';
import {qcMaterialHandoff} from '../accounts/qc-material-handoff.js';
import {qcStagesFor,qcType,siteBucket,type WorkflowSite} from './workflow.js';

/**
 * Undo installation completion (user request, 17 Dec 2026): QC recorded a site complete with the
 * wrong documents and the right ones have not arrived yet. The site goes back to "delivered, QC
 * pending": the UPS job (or the final Solar/BESS stage) and its completion documents leave the
 * current site, and Accounts' "Installation completed" entry is withdrawn. Earlier QC stages,
 * deliveries and every earlier version stay as history; uploaded files are never deleted.
 */
const completionDocument=(site:WorkflowSite)=>`${site.id}:completion-documents`;
const completionEvent=(site:WorkflowSite)=>`${site.id}:installation-complete`;

export function undoCompletion(site:WorkflowSite,input:{name:string;reason:string},now:string):WorkflowSite{
 if(site.installation!==true)throw new HttpError(409,'Undo completion applies to installation sites only.');
 if(siteBucket(site)!=='completed')throw new HttpError(409,'This site is not recorded as completed.');
 const ups=qcType(site)==='ups',stages=qcStagesFor(site),last=stages[stages.length-1].id;
 if(ups?!site.qcJob:!site.qc?.[last])throw new HttpError(409,'This site was recorded complete without a QC completion here (for example before the portal), so there is nothing to undo.');
 const document=site.documents?.find(d=>d.id===completionDocument(site));
 if(document&&(document.location==='Submitted to Accounts'||(document as {submittedToAccounts?:unknown}).submittedToAccounts===true||(document as {submittedToAccountsAt?:unknown}).submittedToAccountsAt))throw new HttpError(409,'Accounts already holds the completion documents, so the completion cannot be undone here. Ask Management to review.');
 const {qcJob:_job,...rest}=site,qc={...site.qc};if(!ups)delete qc[last];
 return {...(ups?rest:site),qc,completed:false,stage:site.stage==='completed'?'delivered':site.stage,stageStartedAt:now,
  accounts:site.accounts.filter(e=>e.id!==completionEvent(site)),
  documents:(site.documents??[]).filter(d=>d.id!==completionDocument(site)),
  history:[...site.history,{date:now,description:`${input.name} undid the installation completion (${ups?'UPS job':stages[stages.length-1].label}). Reason: ${input.reason}`}]};
}

/** Refuses once Accounts has acted on the completion: originals received, a completion invoice, or a closure. */
export async function undoCompletionBlockers(c:PoolClient,id:string,site:WorkflowSite):Promise<string[]>{
 const blockers:string[]=[];
 if((await c.query('SELECT 1 FROM accounts_original_receipts WHERE site_id=$1 AND document_id=$2 LIMIT 1',[id,completionDocument(site)])).rowCount)blockers.push('Accounts has confirmed receipt of the completion originals');
 const sourceKey=(site as {sourceKey?:unknown}).sourceKey,keys=[...new Set([id,typeof sourceKey==='string'?sourceKey:'',id.startsWith('registered-')?id.slice('registered-'.length):''].filter(Boolean))];
 const invoiced=(await c.query(`SELECT 1 FROM accounts_invoice_entries WHERE milestone='completion' AND (site_key=ANY($1::text[]) OR snapshot->>'sourceKey'=ANY($1::text[]))
  UNION ALL SELECT 1 FROM accounts_invoice_submissions WHERE milestone='completion' AND (site_key=ANY($1::text[]) OR source_key=ANY($1::text[])) LIMIT 1`,[keys])).rowCount;
 if(invoiced)blockers.push('Accounts has recorded a completion invoice');
 const job=await qcMaterialHandoff(c,'site:'+id),jobKeys=[...new Set(['site:'+id,...(job?[job.jobKey,...job.aliases]:[])])];
 if((await c.query('SELECT 1 FROM accounts_active_job_closures WHERE job_key=ANY($1::text[]) LIMIT 1',[jobKeys])).rowCount)blockers.push('Accounts has closed this job');
 return blockers;
}
