type DeliverySite={id:string;stage:string;completed?:boolean;installation?:boolean|null;qc?:Record<string,unknown>;cancelled?:boolean;transferred?:boolean;superseded?:boolean;operationsTeam?:string|null;planningBatches?:{team?:string;kind?:string;deliveryDate?:string;cancelled?:boolean;stops:{siteId:string;kind?:string;cancelled?:boolean}[]}[]};
const validDate=(value:unknown):value is string=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
/** Owner rule (14 Dec 2026): a delivery needs a DO Inventory issued for this exact site, so one
 * physical delivery can never be recorded on a duplicate order that holds no DO. */
/** User rule (18 Dec 2026): a saved delivery's files are replaced only on a site with its own DO. */
export const noSiteDoEditMessage='This site has no DO from Inventory, so its delivery documents cannot be replaced. If this delivery was recorded on the wrong site, use Undo delivery.';
export const noSiteDoMessage='Inventory has not issued a DO for this site yet. A delivery can only be recorded against this site’s own DO: ask Inventory to issue it first.';
/** A current saved delivery stop is a dispatch plan; vendor assignment is not
 * a second prerequisite after the same job has already been scheduled in a batch.
 * This is eligibility only: no status/date/evidence or record is inferred. */
export function canRecordSiteDelivery(site:DeliverySite){
 if(site.completed||site.cancelled||site.transferred||site.superseded)return false;
 if(site.stage==='awaiting')return true; // Preserve the individual dispatch workflow.
 if(site.stage!=='received')return false;
 return (site.planningBatches??[]).some(batch=>{
  if(batch.cancelled||!validDate(batch.deliveryDate)||batch.team&&batch.team!==site.operationsTeam)return false;
  const stop=batch.stops.find(stop=>stop.siteId===site.id);
  return !!stop&&!stop.cancelled&&['delivery','both'].includes(stop.kind??batch.kind??'');
 });
}

/** Scheduled delivery is awaiting evidence even when individual vendors remain
 * unassigned. Derive the display bucket from the exact current batch stop so
 * cancelling it restores the prior stage without rewriting historical facts. */
export function operationsSiteBucket(site:DeliverySite){
 if(site.completed||site.qc?.signoff||site.qc?.handover||site.stage==='delivered'&&site.installation===false)return 'completed';
 return site.stage==='received'&&canRecordSiteDelivery(site)?'awaiting':site.stage;
}
