// The green "done" message shown after a successful save (web/api.ts calls workflowFeedback for every POST).
// Specific workflow steps keep their own wording; other actions across the departments get a plain message
// from the last word of their address. Previews, searches, downloads and sign-in never show one.
const quiet=/(^|\/)(preview|financial-preview|sale-preview|headsup-preview|preview-download|preview\.pdf|download|search|login|logout|department-view|read|unread|counts|verify-email|confirm-password|test-email|choose|transport-choices)$/;
const byLastWord:Record<string,string>={
 approve:'Approved.',approval:'Approval recorded.','self-approve':'Approved within the allowance.',
 decision:'Decision saved.',decisions:'Decision saved.',decide:'Decision saved.','closure-decisions':'Decision saved.','management-final':'Decision saved.',
 review:'Review saved.',reviews:'Review saved.','ipo-reviews':'Review saved.',
 send:'Sent successfully to the next stage.','headsup-submit':'Sent successfully to the next stage.',submit:'Sent successfully to the next stage.',handoff:'Sent successfully to the next stage.',dispatch:'Sent successfully to the next stage.',
 'send-to-accounts':'Sent to Accounts.','send-to-store':'Sent to the store.','send-to-customer':'Sent to Customer.','accounts-handoff':'Sent to Accounts.',forward:'Forwarded.',
 issue:'Issued.','issue-saved':'Issued.',
 confirm:'Confirmed.',received:'Recorded as received.',receipts:'Receipt recorded.','purchase-receipts':'Receipt recorded.','invoice-receipts':'Receipt recorded.','original-receipts':'Receipt recorded.',
 payments:'Payment recorded.','payment-records':'Payment recorded.','payment-reversals':'Reversal sent to Management.','invoice-entries':'Invoice recorded.','invoice-submissions':'Invoice submission saved.','invoice-corrections':'Correction saved.','invoice-updates':'Invoice updated.',
 'pt-entry':'PT entry saved.','pt-entries':'PT entry saved.',closures:'Closure saved.',
 cancel:'Cancelled.',close:'Closed.',retire:'Marked as not needed.',resolve:'Marked as resolved.',recover:'Recovered.',revoke:'Access removed.',pause:'Paused.',
 remove:'Removed.',delete:'Removed.',discard:'Discarded.',
 update:'Changes saved.',save:'Saved.',settings:'Settings saved.',preferences:'Settings saved.',
 evidence:'Evidence attached.','external-approval':'Approval recorded.','supplementary-evidence':'Evidence attached.','sending-evidence':'Evidence attached.',
 'gate-pass-copies':'Signed copy uploaded.','delivery-plan':'Delivery plan saved.','site-plans':'Material plan saved.','local-purchases':'Local purchase saved.',
 'stock-posting':'Stock posted.','faulty-return':'Return recorded.','return-reconciliation':'Return recorded.','return-report':'Return report sent.',
 'bulk-received':'Recorded as received.','bulk-confirm-equipment':'Equipment confirmed.','material-corrections':'Correction saved.','cable-consolidations':'Saved.',
 'ups-data-review':'Review saved.','revision-requests':'Revision request sent.',ordered:'Marked as ordered.',orders:'Order saved.',rfqs:'Request for quotation saved.',
 batches:'Batch saved.',batch:'Batch saved.','configuration-batches':'Batch saved.',checkpoints:'Checkpoint saved.',
};
export function actionDoneMessage(path:string,payload:any):string{
 const clean=path.split('?')[0];
 if(/\/headsup-receipts\/[^/]+\/send$/.test(clean))return 'Report sent to Management. Advance BOQ sent to Operations.';
 if(clean==='/project-workflow/headsup-receipts')return 'Heads-up saved. Summary ready for review.';
 if(clean==='/coordinator/events'&&payload?.kind==='Submitted')return 'Sent to Management.';
 if(clean==='/coordinator/events'&&payload?.kind==='Approved')return 'Approved. Ready for the next stage.';
 if(clean==='/coordinator/events'&&payload?.kind==='Changes requested')return 'Returned for revision.';
 if(/\/project-workflow\/[^/]+\/actions$/.test(clean)){
  if(payload?.action==='save-survey-completion'&&payload.input?.completeSubmission)return 'Sent for technical review.';
  if(['send-design','submit-technical-review','handoff','dispatch','advance','receipt','resolve','report','technical-return','commercial-return'].includes(payload?.action))return 'Sent successfully to the next stage.';
  return '';
 }
 if(clean==='/project-workflow/ubl-survey-packages'&&payload?.submit)return 'Report and Excel sent to Management.';
 if(quiet.test(clean))return '';
 const last=clean.split('/').filter(Boolean).at(-1)??'';
 return byLastWord[last]??'';
}
export function workflowFeedback(path:string,payload:any){
 const message=actionDoneMessage(path,payload);
 if(message&&typeof window!=='undefined')window.dispatchEvent(new CustomEvent('pz:workflow-completed',{detail:{message}}));
}
