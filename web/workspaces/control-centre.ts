/** Control Centre helpers: kept free of React and browser globals so unit tests can run them directly. */
export type ManagementCard='QUOTATIONS'|'IPO-REVISIONS'|'ITEM-PRICES'|'PAYMENT-REVERSALS'|'TECHNICAL'|'CLOSURES';
const cards:readonly ManagementCard[]=['QUOTATIONS','IPO-REVISIONS','ITEM-PRICES','PAYMENT-REVERSALS','TECHNICAL','CLOSURES'];
const key='pz:management-open-card';

/** The same rule as the Dashboard's Quotations card (ManagementApprovals). */
export function awaitingQuotationApproval(tasks:any[]){
 return tasks.filter(t=>t.stage==='Quotation approval'&&t.status==='Awaiting quotation approval'&&!t.ipoRevision);
}

/** Coordination task stages (server/coordinator/repository.ts `stage`), in business-flow order. */
const steps=[
 ['Survey & Costing Preparation','Survey & costing','Coordination and Design'],
 ['Revision required','Revision required','Coordination'],
 ['Quotation approval','Quotation approval','You'],
 ['Approved quotations awaiting send','Ready to send','Coordination'],
 ['Customer confirmation','With the customer','Customer'],
 ['IPO approval','IPO approval','You'],
 ['Operations & Accounts Handoff','Handoff to Operations & Accounts','Coordination'],
] as const;
export function salesPipeline(tasks:any[]){
 return steps.map(([stage,label,owner])=>({stage,label,owner,count:tasks.filter(t=>t.stage===stage).length}));
}

/** A card picked on the Control Centre opens once on the Management Dashboard. */
export function rememberCard(card:ManagementCard,storage:Pick<Storage,'setItem'>|undefined=globalThis.sessionStorage){
 try{storage?.setItem(key,card);}catch{/* the Dashboard then opens with no card selected */}
}
export function takeCard(storage:Pick<Storage,'getItem'|'removeItem'>|undefined=globalThis.sessionStorage):ManagementCard|undefined{
 try{const card=storage?.getItem(key);storage?.removeItem(key);return cards.find(c=>c===card);}catch{return undefined;}
}
