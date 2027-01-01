export const isDeliveryOnlySite=(site:any):boolean=>site?.installation===false||site?.projectType==='delivery-only';
const arrived=(d:any,accountsReceived:ReadonlySet<string>):boolean=>d.location==='Received at Karachi office'||d.location==='Submitted to Accounts'||d.submittedToAccounts===true||!!d.submittedToAccountsAt||accountsReceived.has(d.id);
/**
 * Batch planning: a site's part of a batch is finished once its installation documents
 * (customer acknowledgement & variable sign-off, not the delivery DO) have reached the
 * Karachi office. Documents already submitted to Accounts have passed Karachi too.
 * Accounts confirming receipt of them (accounts_original_receipts, passed in as
 * `accountsReceived` document ids) also finishes the site, whichever office they came
 * through (for example the Lahore head office, which Operations never moves on to Karachi).
 * Display only: the saved batch and the site are never changed.
 */
const installationDocument=(siteId:string,id:unknown)=>id===`${siteId}:completion-documents`||id===`${siteId}:historical-handover-documents`;
export function installationDocumentsAtKarachi(siteId:string,site:any,accountsReceived:ReadonlySet<string>=new Set()):boolean{
 return (Array.isArray(site?.documents)?site.documents:[]).some((d:any)=>installationDocument(siteId,d?.id)&&arrived(d,accountsReceived));
}
/** A delivery-only site has no installation documents: its part of the batch is finished once it is fully
 * delivered and every signed DO has reached Karachi or Accounts (1 Jan 2027). C&I orders are left out by the caller. */
export function deliveryOnlyDocumentsAtKarachi(siteId:string,site:any,accountsReceived:ReadonlySet<string>=new Set()):boolean{
 if(!isDeliveryOnlySite(site)||site.partial===true||!(site.stage==='delivered'||site.stage==='completed'||site.completed===true))return false;
 const documents:any[]=Array.isArray(site.documents)?site.documents:[];
 const ids:unknown[]=site.deliveries?.length?site.deliveries.map((d:any)=>d.documentId):[`${siteId}:historical-delivery-documents`];
 return ids.every(id=>documents.some(d=>!!id&&d?.id===id&&arrived(d,accountsReceived)));
}
