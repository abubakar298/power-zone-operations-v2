import {operationsSiteBucket} from '../../shared/operations-delivery-ready.js';
import {isArchivedLegacySolar} from '../../shared/legacy-solar-archive.js';
import {historicalInvoiceTerms,issuedInvoiceTerms} from './invoice-milestones.js';
import {submissionKey,submissionMatches} from './invoice-submission-state.js';

type Row=Record<string,any>;
/** Where the site's delivery invoice stands. Information only: it never opens an invoice. */
export type DeliveryInvoiceState='after-installation'|'to-submit'|'submitted'|'not-open';
const deliveryTerms=['delivery','delivery-and-completion','partial-delivery-and-completion'];

/** View-only Accounts list (24 Dec 2026): sites Operations shows as fully delivered whose installation is not
 * complete. It is read fresh from the Operations board, so an installed site, an undone delivery or a cancelled
 * site leaves it at once. Recording an invoice still depends only on `invoiceMilestones`. */
export function awaitingInstallationRows(input:{boards:Row[];registerRows:Row[];ipoBySite:Map<string,any>;deliveryQueue:Row[];submissions:Row[]}){
 return input.boards.flatMap(board=>{
  const s=board.snapshot;
  if(s.superseded||s.cancelled||s.transferred||s.scopePending||isArchivedLegacySolar({...s,id:board.site_id}))return [];
  if(s.installation===false||s.projectType==='delivery-only'||operationsSiteBucket({...s,id:board.site_id})!=='delivered')return [];
  const sourceKey=board.site_id.startsWith('registered-')?board.site_id.slice('registered-'.length):s.sourceKey;
  const matches=sourceKey?input.registerRows.filter(r=>r.key===sourceKey):[],register=matches.length===1?matches[0]:undefined;
  const terms=issuedInvoiceTerms(input.ipoBySite.get(board.site_id))??historicalInvoiceTerms(register);
  const site={key:board.site_id,sourceKey,milestone:'delivery'},keys=[board.site_id,sourceKey].filter(Boolean).map(submissionKey);
  const waiting=input.deliveryQueue.some(r=>[r.key,r.documentSiteId,r.sourceKey].some(k=>k&&keys.includes(submissionKey(k))));
  const submitted=register?.advance?.submitted===true||register?.advance?.received===true||input.submissions.some(e=>submissionMatches(site,e));
  const deliveryInvoice:DeliveryInvoiceState=waiting?'to-submit':submitted?'submitted':terms&&deliveryTerms.includes(terms)?'not-open':'after-installation';
  return [{key:board.site_id,documentSiteId:board.site_id,site:s.name,ipo:s.ipo,customer:s.customer??register?.customer??'',po:s.customerPo??s.po??'',
   deliveryDate:s.deliveryDate??null,recordedAt:s.deliveryRecordedAt??null,invoiceTerms:terms,deliveryInvoice}];
 });
}
