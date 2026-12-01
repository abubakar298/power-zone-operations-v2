import type {Pool,PoolClient} from 'pg';
import {createHash,randomUUID} from 'node:crypto';
import {z} from 'zod';
import {HttpError} from '../http/errors.js';
import {operationsSiteBucket} from '../../shared/operations-delivery-ready.js';
import {intimationReasonIds,intimationStages,karachiToday,intimationReasonLabel,type OpenIntimation,type IntimationRecord} from '../../shared/operations-intimation.js';

/** Client intimated, but the work is blocked. See shared/operations-intimation.ts. */
export const intimationSchema=z.object({
 requestKey:z.uuid(),intimatedOn:z.iso.date(),channel:z.enum(['whatsapp','phone']),reason:z.enum(intimationReasonIds),
 detail:z.string().trim().max(500).default(''),
}).strict().superRefine((value,ctx)=>{if(value.reason==='other'&&value.detail.length<3)ctx.addIssue({code:'custom',message:'Describe the blocker.',path:['detail']});});
export const clearIntimationSchema=z.object({requestKey:z.uuid(),note:z.string().trim().max(500).default('')}).strict();
/** Operations staff who align delivery and installation: Management/Admin, the Operations head and team leads. */
export const intimationEditors:readonly string[]=['owner','head','lead'];

const fingerprint=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const columns=`i.id,i.site_id,i.intimated_on::text AS intimated_on,i.channel,i.reason,i.reason_detail,i.recorded_at,r.display_name AS recorded_by`;
const open=(row:Record<string,any>):OpenIntimation=>({id:row.id,intimatedOn:row.intimated_on,channel:row.channel,reason:row.reason,detail:row.reason_detail,recordedBy:row.recorded_by,recordedAt:new Date(row.recorded_at).toISOString()});

/** Open (not cleared) intimations, keyed by site. */
export async function openIntimations(c:Pool|PoolClient,siteIds?:string[]){
 const rows=(await c.query(`SELECT ${columns} FROM operations_site_intimations i JOIN users r ON r.id=i.recorded_by
  WHERE NOT EXISTS(SELECT 1 FROM operations_site_intimation_clearances x WHERE x.intimation_id=i.id) AND ($1::text[] IS NULL OR i.site_id=ANY($1::text[]))`,[siteIds??null])).rows;
 return new Map(rows.map(row=>[String(row.site_id),open(row)]));
}
/** Every record for one site, newest first, with who cleared it. */
export async function intimationHistory(c:Pool|PoolClient,siteId:string):Promise<IntimationRecord[]>{
 return (await c.query(`SELECT ${columns},x.cleared_at,x.note,cu.display_name AS cleared_by FROM operations_site_intimations i JOIN users r ON r.id=i.recorded_by
  LEFT JOIN operations_site_intimation_clearances x ON x.intimation_id=i.id LEFT JOIN users cu ON cu.id=x.cleared_by
  WHERE i.site_id=$1 ORDER BY i.recorded_at DESC,i.id`,[siteId])).rows.map(row=>({...open(row),clearedBy:row.cleared_by??null,clearedAt:row.cleared_at?new Date(row.cleared_at).toISOString():null,clearNote:row.note??''}));
}
type Site={stage:string;cancelled?:boolean}&Parameters<typeof operationsSiteBucket>[0];
/** Saves a new record. The caller holds the site row lock and has checked access and scope. */
export async function recordIntimation(c:PoolClient,actor:string,actorName:string,siteId:string,site:Site,input:z.infer<typeof intimationSchema>){
 const value={...input,detail:input.reason==='other'?input.detail:''},sha=fingerprint({siteId,...value});
 const replay=(await c.query('SELECT site_id,request_sha256 FROM operations_site_intimations WHERE request_key=$1',[value.requestKey])).rows[0];
 if(replay){if(replay.site_id!==siteId||replay.request_sha256!==sha)throw new HttpError(409,'This request key was used for a different record.');return (await openIntimations(c,[siteId])).get(siteId)??null;}
 if(site.cancelled===true)throw new HttpError(409,'This site was cancelled. Its history stays available, but new work cannot be recorded.');
 if(!intimationStages.includes(operationsSiteBucket(site)))throw new HttpError(409,'Only a site still waiting for delivery or installation can be marked as intimated but blocked.');
 if(value.intimatedOn>karachiToday())throw new HttpError(422,'The intimation date cannot be in the future.');
 if((await openIntimations(c,[siteId])).has(siteId))throw new HttpError(409,'This site is already marked as intimated but blocked. Clear that blocker first.');
 const id=randomUUID();
 await c.query('INSERT INTO operations_site_intimations(id,site_id,intimated_on,channel,reason,reason_detail,request_key,request_sha256,recorded_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',[id,siteId,value.intimatedOn,value.channel,value.reason,value.detail,value.requestKey,sha,actor]);
 await c.query('INSERT INTO audit_log(user_id,action) VALUES($1,$2)',[actor,`operations.board.intimation-blocked:${siteId}:${id}`]);
 return {id,intimatedOn:value.intimatedOn,channel:value.channel,reason:value.reason,detail:value.detail,recordedBy:actorName,recordedAt:new Date().toISOString()} satisfies OpenIntimation;
}
/** Clears an open record; the site returns to its normal stage. */
export async function clearIntimation(c:PoolClient,actor:string,siteId:string,intimationId:string,input:z.infer<typeof clearIntimationSchema>){
 const sha=fingerprint({siteId,intimationId,...input});
 const replay=(await c.query('SELECT intimation_id,request_sha256 FROM operations_site_intimation_clearances WHERE request_key=$1',[input.requestKey])).rows[0];
 if(replay){if(replay.intimation_id!==intimationId||replay.request_sha256!==sha)throw new HttpError(409,'This request key was used for a different record.');return {cleared:true};}
 const current=(await openIntimations(c,[siteId])).get(siteId);
 if(current?.id!==intimationId)throw new HttpError(409,'This blocker is already cleared. Reload the site.');
 await c.query('INSERT INTO operations_site_intimation_clearances(intimation_id,note,request_key,request_sha256,cleared_by) VALUES($1,$2,$3,$4,$5)',[intimationId,input.note,input.requestKey,sha,actor]);
 await c.query('INSERT INTO audit_log(user_id,action) VALUES($1,$2)',[actor,`operations.board.intimation-cleared:${siteId}:${intimationId}:${intimationReasonLabel(current).slice(0,80)}`]);
 return {cleared:true};
}
