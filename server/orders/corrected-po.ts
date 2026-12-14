import {HttpError} from '../http/errors.js';
import {applyIpoSiteIdentity} from './site-identity.js';

/**
 * The customer PO an IPO should show after a Management "IPO site identity correction" (user request, 14 Dec 2026).
 * The issued IPO never changes; the correction note says which PO replaces its saved one (server/orders/site-identity.ts).
 * List queries add this column for the IPO alias they use; it is null unless the IPO has a correction note.
 */
export const poCorrectionColumn=(ipo:string)=>`(SELECT jsonb_build_object('id',d.id,'snapshot',d.snapshot,'role',u.role,'ipoSnapshot',${ipo}.snapshot,'savedPoReference',(SELECT p.po_number FROM customer_purchase_orders p WHERE p.id=${ipo}.customer_po_id)) FROM project_workflow_documents d JOIN users u ON u.id=d.created_by WHERE d.kind IN ('IPO branch code correction','IPO site identity correction') AND d.snapshot->>'ipoId'=${ipo}.id::text ORDER BY d.created_at DESC,d.version DESC LIMIT 1)`;

/** The corrected PO number, or null when there is no PO correction or it fails the same checks every other reader applies. */
export function correctedPoNumber(value:any):string|null{
 if(!value||typeof value.snapshot?.poNumber!=='string')return null;
 const row={id:value.snapshot.ipoId,snapshot:value.ipoSnapshot,...(value.savedPoReference==null?{}:{saved_po_reference:value.savedPoReference})};
 try{
  const po=(applyIpoSiteIdentity(row,{id:value.id,snapshot:value.snapshot,role:value.role}) as any).snapshot?.input?.poNumber;
  return typeof po==='string'&&po.trim()?po:null;
 }catch(error){
  if(error instanceof HttpError)return null;
  throw error;
 }
}
