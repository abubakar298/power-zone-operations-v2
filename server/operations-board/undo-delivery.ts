import type {PoolClient} from 'pg';
import {HttpError} from '../http/errors.js';
import {qcMaterialHandoff} from '../accounts/qc-material-handoff.js';
import {canRecordSiteDelivery} from '../../shared/operations-delivery-ready.js';
import type {WorkflowSite} from './workflow.js';

/**
 * Undo delivery (user request, 18 Dec 2026): a delivery was recorded on the wrong site, for example another site's
 * signed DO and photos uploaded by mistake, and the site has no DO of its own. The latest delivery leaves the current
 * site: its delivery document and Accounts' delivery entry go, and the site returns to awaiting delivery (or to the
 * earlier partial delivery). Every earlier version and every uploaded file stay as history.
 */
const deliveryDocument=(site:WorkflowSite,number:number)=>`${site.id}:delivery-document:${number}`;
const notMoved=new Set<string>(['At site','Location not recorded']);
const deliveryEvent=(site:WorkflowSite,number:number)=>`${site.id}:delivery:${number}`;

export function undoDelivery(site:WorkflowSite,input:{name:string;reason:string},now:string):WorkflowSite{
 const deliveries=site.deliveries??[],latest=deliveries.at(-1);
 if(!latest)throw new HttpError(409,'There is no recorded delivery to undo.');
 if(site.qcJob||Object.keys(site.qc??{}).length)throw new HttpError(409,'Installation progress (QC) is recorded on this site, so its delivery cannot be undone here. Undo the completion first, or ask Management to review.');
 if(latest.dispatchId)throw new HttpError(409,'This delivery is linked to a DO from Inventory, whose signed copy moves warehouse stock. Ask Management to review.');
 const number=deliveries.length,documentId=latest.documentId??deliveryDocument(site,number);
 const document=site.documents?.find(d=>d.id===documentId);
 // Moved = the papers ever went somewhere real (driver, TCS, an office, Accounts). A saved change to "At site" or
 // "Location not recorded" only is not a move (user, 21 Dec 2026: I8 Blue Area was blocked by one such change).
 if(document&&[document.location,...(document.history??[]).map(h=>String(h.location??''))].some(l=>!notMoved.has(l)))throw new HttpError(409,`The delivery documents have already been moved (${document.location}), so the delivery cannot be undone here. Ask Management to review.`);
 const remaining=deliveries.slice(0,-1),previous=remaining.at(-1);
 const {dispatchId:_dispatch,deliveryDate:_date,signedDo:_signed,materialPhoto:_photo,partial:_partial,deliveryRecordedAt:_recorded,...rest}=site;
 // An earlier partial delivery stays: the site is again waiting for the remaining material.
 const base:WorkflowSite=previous?{...rest,...(previous.dispatchId?{dispatchId:previous.dispatchId}:{}),deliveryDate:previous.deliveryDate,signedDo:previous.signedDo,materialPhoto:previous.materialPhoto,partial:previous.partial,deliveryRecordedAt:site.deliveryRecordedAt}:rest;
 const viaBatch=canRecordSiteDelivery({...site,stage:'received',completed:false});
 return {...base,stage:previous||!viaBatch?'awaiting':'received',completed:false,stageStartedAt:now,deliveries:remaining,
  documents:(site.documents??[]).filter(d=>d.id!==documentId),
  accounts:site.accounts.filter(e=>e.id!==deliveryEvent(site,number)&&e.documentId!==documentId),
  history:[...site.history,{date:now,description:`${input.name} undid the ${previous?'latest ':''}delivery of ${latest.deliveryDate} (signed DO ${latest.signedDo.name}). Reason: ${input.reason}`}]};
}

/** Refuses once Accounts has acted on the delivery: its originals received, a delivery invoice, or a closed job. */
export async function undoDeliveryBlockers(c:PoolClient,id:string,site:WorkflowSite):Promise<string[]>{
 const blockers:string[]=[],number=site.deliveries?.length??0,documentId=site.deliveries?.at(-1)?.documentId??deliveryDocument(site,number);
 if((await c.query('SELECT 1 FROM accounts_original_receipts WHERE site_id=$1 AND document_id=$2 LIMIT 1',[id,documentId])).rowCount)blockers.push('Accounts has confirmed receipt of the delivery originals');
 const sourceKey=(site as {sourceKey?:unknown}).sourceKey,keys=[...new Set([id,typeof sourceKey==='string'?sourceKey:'',id.startsWith('registered-')?id.slice('registered-'.length):''].filter(Boolean))];
 const invoiced=(await c.query(`SELECT 1 FROM accounts_invoice_entries WHERE milestone='delivery' AND (site_key=ANY($1::text[]) OR snapshot->>'sourceKey'=ANY($1::text[]))
  UNION ALL SELECT 1 FROM accounts_invoice_submissions WHERE milestone='delivery' AND (site_key=ANY($1::text[]) OR source_key=ANY($1::text[])) LIMIT 1`,[keys])).rowCount;
 if(invoiced)blockers.push('Accounts has recorded a delivery invoice');
 const job=await qcMaterialHandoff(c,'site:'+id),jobKeys=[...new Set(['site:'+id,...(job?[job.jobKey,...job.aliases]:[])])];
 if((await c.query('SELECT 1 FROM accounts_active_job_closures WHERE job_key=ANY($1::text[]) LIMIT 1',[jobKeys])).rowCount)blockers.push('Accounts has closed this job');
 return blockers;
}
