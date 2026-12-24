import {operationsSiteBucket} from '../../../shared/operations-delivery-ready.js';
import {intimationStages,type OpenIntimation} from '../../../shared/operations-intimation.js';
import type {WorkflowSite,FileReference} from '../../../server/operations-board/workflow.js';
/** `intimation`: the open "Intimated but Blocked" record, when there is one. */
export type Site=WorkflowSite&{version:number;qcUsagePending?:boolean;intimation?:OpenIntimation;replacementOf?:string};
export type Access={qcDelegated?:boolean;boqViewer?:boolean;kind:'owner'|'head'|'lead'|'qc';team:'central'|'south'|null;teams?:('central'|'south')[];name:string};
export type Board={sites:Site[];access:Access};
export type Vendor={deleted?:boolean;id:string;version:number;name:string;phone:string;roles:string[];active:boolean;team?:'central'|'south'|null;kind?:'vendor'|'member'|'vehicle';internal?:boolean};
export type Evidence=FileReference;
export const normalise=(s:Site):Site=>({...s,history:s.history??[],accounts:s.accounts??[],blockers:s.blockers??[],planningBatches:s.planningBatches??[]});
/** A customer-cancelled site leaves the active stages and shows only under Cancelled. */
export const bucket=(s:Parameters<typeof operationsSiteBucket>[0])=>s.cancelled===true?'cancelled':operationsSiteBucket(s);
/** Board card for a site: an open client intimation moves a still-active site to "Intimated but Blocked"
 * until it is cleared; every other site keeps its normal stage. */
export const boardBucket=(s:Parameters<typeof operationsSiteBucket>[0]&{cancelled?:boolean;intimation?:unknown})=>{const stage=bucket(s);return s.intimation&&intimationStages.includes(stage)?'intimated':stage;};
/** Site updates search: site name, IPO, customer or customer PO contains the typed text. */
export const matchesSiteSearch=(s:{name:string;ipo:string;customer?:unknown;customerPo?:unknown},search:string)=>`${s.name} ${s.ipo} ${s.customer??''} ${s.customerPo??''}`.toLowerCase().includes(search.toLowerCase());
const bankNames={UBL:/^(ubl|united bank( (limited|ltd))?( ubl)?)$/,MBL:/^(mbl|meezan( bank( (limited|ltd))?)?( mbl)?)$/};
/** The bank a site belongs to, from its saved customer (short or full name). An older imported site with no customer
 * saved uses the bank in its register key ("UBL:UPS:5/250"). Never read from the site name. */
export function siteBank(s:{id:string;customer?:unknown;sourceKey?:unknown}):'UBL'|'MBL'|null{
 const customer=String(s.customer??'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
 if(customer&&!['customer not recorded','not recorded','unknown'].includes(customer))return bankNames.UBL.test(customer)?'UBL':bankNames.MBL.test(customer)?'MBL':null;
 const key=String(s.sourceKey??s.id).replace(/^registered-/,'');
 return key.startsWith('UBL:')?'UBL':key.startsWith('MBL:')?'MBL':null;
}
/** Site updates buttons: one project type and one bank can be chosen together; an empty choice shows every site. */
export const matchesSiteButtons=(s:Parameters<typeof siteBank>[0]&{projectType?:unknown;installation?:boolean|null},type:string,bank:string)=>
 (!type||(type==='solar'?['solar','solar-bess'].includes(String(s.projectType??'')):type==='ups'?s.projectType==='ups':s.installation===false))&&(!bank||siteBank(s)===bank);
/** Card counts, in card order, plus every site (cancelled included) under Total sites. */
export function boardCounts<S extends Parameters<typeof boardBucket>[0]>(sites:S[],stageOf:(site:S)=>string=boardBucket){const counts:Record<string,number>={total:sites.length};for(const site of sites){const stage=stageOf(site);counts[stage]=(counts[stage]??0)+1;}return counts;}
export type Cancellation={reason:string;cancelledBy:string;cancelledAt:string;proof:FileReference[]};
export const cancellation=(s:Site):Cancellation|null=>{const c=s.cancellation as Partial<Cancellation>|undefined;return s.cancelled===true?{reason:String(c?.reason??''),cancelledBy:String(c?.cancelledBy??''),cancelledAt:String(c?.cancelledAt??''),proof:Array.isArray(c?.proof)?c.proof:[]}:null;};
export const family=(s:Site)=>s.projectType??(/solar/i.test(String(s.type??''))?'solar-bess':/ups/i.test(String(s.type??''))?'ups':'bess');
export const teamName=(id:unknown)=>id==='central'?'Central Operations':id==='south'?'South Operations':'Not assigned';
/** All regions a QC account covers, e.g. "Central + South Operations". */
export const accessTeamsName=(access?:Pick<Access,'team'|'teams'>|null)=>access?.teams&&access.teams.length>1?access.teams.map(t=>t==='central'?'Central':'South').join(' + ')+' Operations':teamName(access?.team);
export const stageNames={received:'Assign team & vendors',intimated:'Intimated but Blocked',awaiting:'Awaiting delivery',delivered:'Delivered',completed:'Completed',cancelled:'Cancelled'};
export function day(value:unknown){if(typeof value!=='string'||!value)return 'Not recorded';const date=new Date(value.length===10?value+'T12:00:00+05:00':value);return Number.isFinite(date.getTime())?new Intl.DateTimeFormat('en-GB',{day:'2-digit',month:'short',year:'numeric',timeZone:'Asia/Karachi'}).format(date):'Not recorded';}
export const sitePath=(id:string)=>'/operations/sites/'+encodeURIComponent(id);
