import type {Pool,PoolClient} from 'pg';
import {completionEvidence} from '../../shared/qc-completion-evidence.js';
import {isArchivedLegacySolar} from '../../shared/legacy-solar-archive.js';
import {approvalTypes} from '../project-workflow/late-customer-po.js';
import {withInventoryReceiving} from '../operations-board/inventory-delivery.js';
import {customerDocumentNativeIpo,type DocumentIpoIdentity} from '../accounts/customer-document-identity.js';
import {operationsEmailIdentity,type EmailIdentity} from './model.js';

/**
 * Automatic site email (owner, 18 Dec 2026): the documents one site's email carries, read from what is
 * saved in the portal, and what the site is still waiting for. Only signed DO, VSO and acknowledgement count;
 * a customer PO received later replaces a written approval. Nothing here sends anything.
 */
export type SiteDocSource={kind:'operations';id:string;siteId:string}|{kind:'inventory';id:string}|{kind:'po';id:string}|{kind:'workflow-file';id:string}|{kind:'ipo';id:string};
export type SiteDoc={label:string;source:SiteDocSource;savedAt:string};
export type SiteFile={hold?:string;identity?:EmailIdentity;customers:string[];documents:SiteDoc[];missing:string[];site?:{name:string;customer:string}};
export const missingLabels={po:'Customer PO',poToFollow:'Customer PO (to follow)',ipo:'Internal Purchase Order (IPO)',do:'Signed Delivery Note (DO)',vso:'Signed VSO',ack:'Signed Acknowledgement',pictures:'Post-installation pictures'} as const;
export const docKey=(d:{source:SiteDocSource})=>d.source.kind+':'+d.source.id;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isId=(v:unknown):v is string=>typeof v==='string'&&uuid.test(v);
type Db=Pool|PoolClient;
type Ref={id:string;mediaType?:string};

/** Signed documents and pictures saved on the site itself, before checking that the files exist. */
export function siteEvidence(site:any){
 const ref=(f:any):Ref|undefined=>isId(f?.id)?{id:f.id,mediaType:f.mediaType}:undefined;
 const dos:Ref[]=[],vso:Ref[]=[],ack:Ref[]=[],pictures:Ref[]=[];let noVariableItems=false;
 for(const d of site.deliveries??[]){const r=ref(d.signedDo);if(r)dos.push(r);}
 for(const d of site.documents??[])if(d.id===`${site.id}:historical-delivery-documents`){const r=ref(d.evidence?.[0]);if(r)dos.push(r);}
 if(site.installation===true){
  for(const e of [site.qcJob,site.qc?.signoff,site.qc?.handover].filter(Boolean)){
   const v=ref(e.variableSignoff),a=ref(e.acknowledgement);if(v)vso.push(v);if(a)ack.push(a);
   if(e.noVariableItemsUsed===true)noVariableItems=true;
   for(const p of [e.evidence,...(e.additionalEvidence??[])]){const r=ref(p);if(r&&String(r.mediaType??'').startsWith('image/'))pictures.push(r);}
  }
  for(const d of site.documents??[]){
   if(d.id!==`${site.id}:historical-handover-documents`&&d.id!==`${site.id}:completion-documents`)continue;
   const c=completionEvidence(d),v=ref(c.variableSignoff),a=ref(c.acknowledgement);if(v)vso.push(v);if(a)ack.push(a);
   if(c.noVariableItemsUsed)noVariableItems=true;
   for(const p of d.photographs??[]){const r=ref(p);if(r&&String(r.mediaType??'').startsWith('image/'))pictures.push(r);}
  }
 }
 return {dos,vso,ack,pictures,noVariableItems,installation:site.installation===true};
}

async function siteIpo(c:Db,siteId:string,site:any){
 let ids=isId(site.origin?.ipoId)?[site.origin.ipoId]:[];
 if(!ids.length)ids=(await c.query('SELECT ipo_id::text AS id FROM inventory_material_source_links WHERE board_site_id=$1',[siteId])).rows.map(r=>r.id);
 if(!ids.length){
  // Same exact match Accounts uses for imported sites: customer plus issued IPO number and programme order.
  const number=String(site.ipo??'').split(' · ')[0].trim();
  const issued=number?(await c.query(`SELECT i.id::text AS id,i.number,coalesce(i.snapshot#>>'{input,orderNumber}','') AS "orderNumber",coalesce(i.snapshot#>>'{customer,shortCode}','') AS "customerCode",coalesce(i.snapshot#>>'{customer,name}','') AS "customerName"
   FROM internal_purchase_orders i JOIN boq_revisions b ON b.id::text=i.snapshot->>'boqRevisionId' WHERE lower(i.number)=lower($1)`,[number])).rows as DocumentIpoIdentity[]:[];
  const match=customerDocumentNativeIpo(site,issued);if(match)ids=[match];
 }
 if(ids.length!==1)return undefined;
 // A revision of the same site replaces the IPO document; its PO stays with the first IPO.
 const rows=(await c.query(`SELECT id::text,number,snapshot,created_at,customer_po_id::text FROM internal_purchase_orders q
  WHERE q.id=$1 OR (q.snapshot->>'workflowRecordId' IS NOT NULL AND q.snapshot->>'workflowRecordId'=(SELECT snapshot->>'workflowRecordId' FROM internal_purchase_orders WHERE id=$1))
  ORDER BY q.created_at DESC,q.id`,[ids[0]])).rows;
 const original=rows.find(r=>r.id===ids[0]);
 return original?{original,latest:rows[0]}:undefined;
}

async function customerPo(c:Db,ipo:{id:string;snapshot:any;customer_po_id:string}):Promise<SiteDoc|'to-follow'|undefined>{
 const record=(await c.query('SELECT record_id::text AS id FROM project_workflow_issuances WHERE ipo_id=$1',[ipo.id])).rows[0]?.id??(isId(ipo.snapshot.workflowRecordId)?ipo.snapshot.workflowRecordId:undefined);
 if(record){
  const late=(await c.query('SELECT f.id::text,f.created_at FROM project_late_customer_pos p JOIN project_workflow_files f ON f.id=p.file_id WHERE p.record_id=$1 ORDER BY p.version DESC LIMIT 1',[record])).rows[0];
  if(late)return {label:missingLabels.po+' (received later)',source:{kind:'workflow-file',id:late.id},savedAt:new Date(late.created_at).toISOString()};
 }
 if(approvalTypes.includes(ipo.snapshot.input?.evidenceType))return 'to-follow';
 const receipt=(await c.query(`SELECT f.id::text,f.created_at FROM project_workflow_issuances i JOIN project_po_receipts r ON r.id=i.receipt_id
  JOIN project_workflow_files f ON f.id::text=r.input->>'evidenceId' AND f.record_id=r.record_id WHERE i.ipo_id=$1`,[ipo.id])).rows[0];
 if(receipt)return {label:missingLabels.po,source:{kind:'workflow-file',id:receipt.id},savedAt:new Date(receipt.created_at).toISOString()};
 const order=(await c.query('SELECT d.id::text,d.created_at FROM customer_purchase_orders p JOIN customer_po_documents d ON d.id=p.document_id WHERE p.id=$1',[ipo.customer_po_id])).rows[0];
 return order?{label:missingLabels.po,source:{kind:'po',id:order.id},savedAt:new Date(order.created_at).toISOString()}:undefined;
}

/** The site's latest saved version, with a customer-signed DO received through Inventory, as the site page shows it. */
async function boardSite(c:Db,siteId:string){
 const rows=(await c.query(`SELECT DISTINCT ON(site_id) site_id,version,snapshot FROM operations_board_versions
  WHERE site_id=$1 OR snapshot#>>'{origin,ipoId}'=(SELECT snapshot#>>'{origin,ipoId}' FROM operations_board_versions WHERE site_id=$1 ORDER BY version DESC LIMIT 1)
  ORDER BY site_id,version DESC`,[siteId])).rows;
 return (await withInventoryReceiving(c,rows)).find(r=>r.site_id===siteId);
}

export async function collectSiteFile(c:Db,siteId:string):Promise<SiteFile>{
 const board=await boardSite(c,siteId);
 const empty={customers:[] as string[],documents:[] as SiteDoc[],missing:[] as string[]};
 if(!board)return {...empty,hold:'This site was not found.'};
 const site={...board.snapshot,id:siteId},info={name:String(site.name??''),customer:String(site.customer??'')};
 if(site.superseded||site.cancelled||site.transferred||isArchivedLegacySolar(site))return {...empty,site:info,hold:'This site is cancelled, moved or archived, so no email is sent.'};
 const identity=operationsEmailIdentity(site);
 if(!identity)return {...empty,site:info,hold:'The site\'s IPO number is unclear, so the email cannot be matched to its thread.'};
 const documents:SiteDoc[]=[],missing:string[]=[];
 const ipo=await siteIpo(c,siteId,site);
 const customers=[info.customer,ipo?.latest.snapshot.customer?.name,ipo?.latest.snapshot.customer?.shortCode].filter((v):v is string=>typeof v==='string'&&!!v.trim());
 if(!ipo){missing.push(missingLabels.po,missingLabels.ipo);}
 else{
  if(ipo.latest.snapshot.historicalImport)return {...empty,customers,site:info,identity,hold:'This site\'s IPO was imported from the old register, so the portal has no IPO PDF to attach.'};
  const po=await customerPo(c,ipo.original);
  if(po==='to-follow')missing.push(missingLabels.poToFollow);else if(po)documents.push(po);else missing.push(missingLabels.po);
  documents.push({label:missingLabels.ipo,source:{kind:'ipo',id:ipo.latest.id},savedAt:new Date(ipo.latest.created_at).toISOString()});
 }
 const evidence=siteEvidence(site),ids=[...new Set([...evidence.dos,...evidence.vso,...evidence.ack,...evidence.pictures].map(r=>r.id))];
 const files=new Map<string,string>(ids.length?(await c.query('SELECT id::text,created_at FROM operations_board_files WHERE site_id=$1 AND id=ANY($2::uuid[])',[siteId,ids])).rows.map(r=>[r.id,new Date(r.created_at).toISOString()]):[]);
 const add=(refs:Ref[],label:string,numbered:boolean)=>{
  const saved=refs.filter(r=>files.has(r.id));
  saved.forEach((r,i)=>documents.push({label:numbered&&saved.length>1?`${label} ${i+1} of ${saved.length}`:label,source:{kind:'operations',id:r.id,siteId},savedAt:files.get(r.id)!}));
  return saved.length;
 };
 const unique=(refs:Ref[])=>[...new Map(refs.map(r=>[r.id,r])).values()];
 const received=site.inventoryReceiving&&isId(site.inventoryReceiving.evidenceId)?site.inventoryReceiving:undefined;
 if(received)documents.push({label:`${missingLabels.do} ${received.number} (received through Inventory)`,source:{kind:'inventory',id:received.evidenceId},savedAt:received.receivedAt});
 if(!add(unique(evidence.dos),missingLabels.do,true)&&!received)missing.push(missingLabels.do);
 if(evidence.installation){
  if(!add(unique(evidence.vso),missingLabels.vso,true)&&!evidence.noVariableItems)missing.push(missingLabels.vso);
  if(!add(unique(evidence.ack),missingLabels.ack,true))missing.push(missingLabels.ack);
  if(!add(unique(evidence.pictures),'Post-installation picture',true))missing.push(missingLabels.pictures);
 }
 const seen=new Set<string>();
 return {identity,customers,site:info,documents:documents.filter(d=>!seen.has(docKey(d))&&!!seen.add(docKey(d))),missing};
}
