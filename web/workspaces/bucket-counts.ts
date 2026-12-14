import {surveyRequestInCoordination} from '../../shared/sent-survey-requests.js';
import {isCustomerFollowup} from './followup-groups.js';
import {coordinationBucket as legacyBucket} from './tasks.js';
import {designBuckets,coordinationBuckets,visibleCoordinationBuckets,iposSharedBucket} from './project-routes.js';
/** IPOs Shared lists issued sites, except while Management decides an IPO revision (those wait in Management Review). */
export const inIposShared=(r:any)=>r.stage==='issued'&&r.data.ipoShared&&!r.data.siteCancelled&&!r.data.ipoRevisionPending;
const waitingIpoRevision=(r:any)=>r.stage==='issued'&&r.data.ipoRevisionPending;
// Older commercial tasks (BOQ drafts, approved BOQs awaiting pricing, …) count in every bucket whose page lists them,
// Design Review included, so a counter always matches its list (user report, 27 Nov 2026: Design Review showed 0 above 4 rows).
export function bucketCounts(department:'design'|'coordination',records:any[],legacy:any[]=[]):Record<string,number>{
 return Object.fromEntries(Object.entries(bucketMembers(department,records,legacy)).map(([bucket,m])=>[bucket,m.records.length+m.legacy.length]));
}
/** The records and older commercial tasks each sidebar bucket lists; bucketCounts is their count. */
export function bucketMembers(department:'design'|'coordination',records:any[],legacy:any[]=[]):Record<string,{records:any[];legacy:any[]}>{
 const designStages=['survey_requested','survey_scheduled','report_received','technical_review','technical_revision'];
 const relevant=department==='coordination'?records.filter(r=>!designStages.includes(r.stage)&&(!['issued','declined'].includes(r.stage)||waitingIpoRevision(r))):records;
 const none:any[]=[];
 return Object.fromEntries((department==='design'?designBuckets:visibleCoordinationBuckets).map(bucket=>[bucket,department==='coordination'&&bucket===coordinationBuckets[0]?{records:records.filter(surveyRequestInCoordination),legacy:none}:bucket===iposSharedBucket?{records:records.filter(inIposShared),legacy:none}:department==='coordination'&&bucket===coordinationBuckets[5]?{records:records.filter(isCustomerFollowup),legacy:legacy.filter(t=>legacyBucket(t)===bucket)}:{records:relevant.filter(r=>r[department==='design'?'designBucket':'coordinationBucket']===bucket&&(r.stage!=='issued'||waitingIpoRevision(r))&&(department!=='coordination'||bucket!==coordinationBuckets[0]||r.stage==='request_review')),legacy:department==='coordination'&&bucket!==coordinationBuckets[0]?legacy.filter(t=>legacyBucket(t)===bucket):none}]));
}
