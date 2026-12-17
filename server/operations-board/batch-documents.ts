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
 return (Array.isArray(site?.documents)?site.documents:[]).some((d:any)=>installationDocument(siteId,d?.id)&&(
  d.location==='Received at Karachi office'||d.location==='Submitted to Accounts'||d.submittedToAccounts===true||!!d.submittedToAccountsAt||accountsReceived.has(d.id)));
}
