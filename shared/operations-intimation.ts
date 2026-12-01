/**
 * "Intimated but Blocked" (Operations board, 1 December 2026): the client has asked Operations
 * to deliver or start installation, but a blocker stops the work being aligned or assigned.
 * While a record is open the site shows under its own card; clearing it returns the site to its
 * normal stage. Records and clearances are kept in append-only tables (migration 321).
 */
export const intimationReasons=[
 ['site-not-ready','Site not ready'],
 ['client-not-available','Client not available'],
 ['access-pending','Site access or permission pending'],
 ['material-not-ready','Material not ready'],
 ['team-not-available','Team or vendor not available'],
 ['other','Other'],
] as const;
export type IntimationReason=typeof intimationReasons[number][0];
export const intimationReasonIds=intimationReasons.map(([id])=>id) as [IntimationReason,...IntimationReason[]];
export const intimationChannels=[['whatsapp','WhatsApp'],['phone','Phone call']] as const;
export type IntimationChannel=typeof intimationChannels[number][0];
export type OpenIntimation={id:string;intimatedOn:string;channel:IntimationChannel;reason:IntimationReason;detail:string;recordedBy:string;recordedAt:string};
export type IntimationRecord=OpenIntimation&{clearedBy:string|null;clearedAt:string|null;clearNote:string};
/** Stages where the client can still be waiting for delivery or installation. */
export const intimationStages:readonly string[]=['received','awaiting','delivered'];
export const intimationReasonLabel=(value:{reason:string;detail:string})=>value.reason==='other'?value.detail||'Other':intimationReasons.find(([id])=>id===value.reason)?.[1]??value.reason;
export const intimationChannelLabel=(value:string)=>intimationChannels.find(([id])=>id===value)?.[1]??value;
/** Today's date in Pakistan (the business day used for every Operations date). */
export const karachiToday=(now=new Date())=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Karachi',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
/** Whole days from the intimation date to today (0 on the same day). */
export function blockedDays(intimatedOn:string,now=new Date()){
 const from=Date.parse(intimatedOn+'T00:00:00Z'),to=Date.parse(karachiToday(now)+'T00:00:00Z');
 return Number.isFinite(from)?Math.max(0,Math.round((to-from)/86400000)):0;
}
export const blockedFor=(intimatedOn:string,now=new Date())=>{const days=blockedDays(intimatedOn,now);return days===0?'Blocked since today':`Blocked for ${days} ${days===1?'day':'days'}`;};
