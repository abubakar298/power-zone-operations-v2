import type {Pool,PoolClient} from 'pg';
import {randomUUID} from 'node:crypto';
import {HttpError} from '../http/errors.js';

type Db=Pool|PoolClient;
/** The temporary outward document (TMP-OGP) a site's proper DO replaces. */
export type TemporaryDoRef={linkId:string;id:string;number:string;replacedBy:{dispatchId:string;number:string}|null};
/** What the temporary document list shows for a linked TMP-OGP. */
export type TemporaryDoLinkView={linkId:string;ipoId:string;ipo:string;siteName:string;linkedAt:string;replacedBy:{dispatchId:string;number:string}|null};

/** The temporary DO rule (owner request, 2 December 2026), in plain words:
 * a site counts as pending for Material issuance, even when Operations already shows it
 * delivered, while an open temporary DO is linked to it and no complete proper DO has been
 * issued for it. The first proper DO for the site replaces the temporary DO (once); partial
 * deliveries keep the site open for its Next delivery until a complete DO is issued. A temporary
 * document never posts stock, so the proper DO is the only warehouse OUT. Cancelled, completed,
 * archived, superseded, transferred and sample sites stay blocked by the normal source checks. */
export async function openTemporaryDoLinks(c:Db){
 const rows=(await c.query(`SELECT l.id,l.temporary_document_id,l.ipo_id,d.number,x.dispatch_id,x.dispatch_number,
   EXISTS(SELECT 1 FROM inventory_material_dispatches_active f WHERE f.snapshot#>>'{sites,0,siteId}'=l.ipo_id::text AND f.snapshot->>'kind'='fixed'
    AND coalesce(f.snapshot->>'parent','false')<>'true' AND coalesce(f.snapshot->>'partialDelivery','false')<>'true') AS fully_issued
  FROM inventory_temporary_do_links l JOIN inventory_temporary_documents d ON d.id=l.temporary_document_id
  LEFT JOIN LATERAL(SELECT r.dispatch_id,a.number AS dispatch_number FROM inventory_temporary_do_replacements r JOIN inventory_material_dispatches_active a ON a.id=r.dispatch_id
   WHERE r.link_id=l.id ORDER BY r.created_at,r.dispatch_id LIMIT 1)x ON true
  WHERE l.unlinked_at IS NULL`)).rows;
 const refs=new Map<string,TemporaryDoRef>(),pending=new Set<string>();
 for(const r of rows){
  refs.set(r.ipo_id,{linkId:r.id,id:r.temporary_document_id,number:r.number,replacedBy:r.dispatch_id?{dispatchId:r.dispatch_id,number:r.dispatch_number}:null});
  if(!r.fully_issued)pending.add(r.ipo_id);
 }
 return {refs,pending};
}

/** Board positions that can still take the proper DO for a temporary DO. */
export function openForTemporaryDo(board:any){
 return !board.sample&&!board.completed&&board.stage!=='completed'&&board.cancelled!==true&&!board.transferred&&!board.archived&&!board.superseded&&['received','awaiting','delivered'].includes(board.stage);
}

export async function temporaryDoLinkViews(c:Db,documentIds:string[]){
 if(!documentIds.length)return new Map<string,TemporaryDoLinkView>();
 const rows=(await c.query(`SELECT l.id,l.temporary_document_id,l.ipo_id,l.linked_at,i.number AS ipo,i.snapshot->>'siteName' AS site_name,x.dispatch_id,x.dispatch_number
  FROM inventory_temporary_do_links l JOIN internal_purchase_orders i ON i.id=l.ipo_id
  LEFT JOIN LATERAL(SELECT r.dispatch_id,a.number AS dispatch_number FROM inventory_temporary_do_replacements r JOIN inventory_material_dispatches_active a ON a.id=r.dispatch_id
   WHERE r.link_id=l.id ORDER BY r.created_at,r.dispatch_id LIMIT 1)x ON true
  WHERE l.unlinked_at IS NULL AND l.temporary_document_id=ANY($1::uuid[])`,[documentIds])).rows;
 return new Map(rows.map(r=>[r.temporary_document_id as string,{linkId:r.id,ipoId:r.ipo_id,ipo:r.ipo,siteName:r.site_name??'',linkedAt:new Date(r.linked_at).toISOString(),replacedBy:r.dispatch_id?{dispatchId:r.dispatch_id,number:r.dispatch_number}:null}]));
}

/** Locks and checks a temporary outward document for linking or unlinking. */
export async function lockTemporaryOutward(c:PoolClient,id:string){
 const doc=(await c.query('SELECT id,number,warehouse,snapshot FROM inventory_temporary_documents WHERE id=$1 FOR UPDATE',[id])).rows[0];
 if(!doc)throw new HttpError(404,'Temporary document not found.');
 if(doc.snapshot.type!=='OGP')throw new HttpError(422,'Only a temporary OGP (material issue / site delivery) can be replaced by a proper DO.');
 return doc as {id:string;number:string;warehouse:string;snapshot:any};
}

export async function insertTemporaryDoLink(c:PoolClient,actor:string,doc:{id:string},source:{sourceKind:'store-boq'|'linked-ipo';basisId:string;siteId:string;registeredSiteId?:string},requestKey:string){
 await c.query("SELECT pg_advisory_xact_lock(hashtextextended('inventory.temporary-do.ipo.'||$1,0))",[source.siteId]);
 const open=(await c.query('SELECT temporary_document_id,ipo_id FROM inventory_temporary_do_links WHERE unlinked_at IS NULL AND (temporary_document_id=$1 OR ipo_id=$2)',[doc.id,source.siteId])).rows;
 if(open.some(r=>r.temporary_document_id===doc.id))throw new HttpError(409,'This temporary DO is already linked to a site. Remove that link first.');
 if(open.length)throw new HttpError(409,'This site already has an open temporary DO. Its proper DO replaces that one.');
 const id=randomUUID();
 await c.query('INSERT INTO inventory_temporary_do_links(id,temporary_document_id,ipo_id,source_kind,basis_id,board_site_id,request_key,linked_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[id,doc.id,source.siteId,source.sourceKind,source.basisId,source.registeredSiteId??null,requestKey,actor]);
 await c.query('INSERT INTO audit_log(user_id,action) VALUES($1,$2)',[actor,'inventory.temporary-do.linked:'+doc.id+':'+source.siteId]);
 return id;
}

export async function closeTemporaryDoLink(c:PoolClient,actor:string,documentId:string,reason:string){
 const link=(await c.query('SELECT id FROM inventory_temporary_do_links WHERE temporary_document_id=$1 AND unlinked_at IS NULL FOR UPDATE',[documentId])).rows[0];
 if(!link)throw new HttpError(409,'This temporary DO is not linked to a site.');
 if((await c.query('SELECT 1 FROM inventory_temporary_do_replacements r JOIN inventory_material_dispatches_active a ON a.id=r.dispatch_id WHERE r.link_id=$1',[link.id])).rowCount)
  throw new HttpError(409,'A proper DO has already replaced this temporary DO. The link is kept with that DO.');
 await c.query('UPDATE inventory_temporary_do_links SET unlinked_at=now(),unlinked_by=$2,unlink_reason=$3 WHERE id=$1',[link.id,actor,reason]);
 await c.query('INSERT INTO audit_log(user_id,action) VALUES($1,$2)',[actor,'inventory.temporary-do.unlinked:'+documentId]);
}

/** Called inside DO issuance, before the DO row is written. The first proper non-parent DO for a
 * site replaces that site's open temporary DO, exactly once: the link row is locked and an active
 * replacement (a DO that was not deleted) ends the claim. */
export async function claimTemporaryDo(c:PoolClient,dispatch:{parent:boolean},sources:{siteId:string;temporaryDo?:TemporaryDoRef}[]){
 if(dispatch.parent)return null;
 for(const source of sources){
  if(!source.temporaryDo)continue;
  const link=(await c.query('SELECT id,temporary_document_id FROM inventory_temporary_do_links WHERE id=$1 AND unlinked_at IS NULL FOR UPDATE',[source.temporaryDo.linkId])).rows[0];
  if(!link)throw new HttpError(409,'The temporary DO link for this site changed. Refresh before issuing.');
  if((await c.query('SELECT 1 FROM inventory_temporary_do_replacements r JOIN inventory_material_dispatches_active a ON a.id=r.dispatch_id WHERE r.link_id=$1',[link.id])).rowCount)continue;
  return {linkId:link.id as string,id:link.temporary_document_id as string,number:source.temporaryDo.number};
 }
 return null;
}
export async function recordTemporaryDoReplacement(c:PoolClient,actor:string,dispatchId:string,claim:{linkId:string;id:string}){
 await c.query('INSERT INTO inventory_temporary_do_replacements(dispatch_id,link_id,temporary_document_id,created_by) VALUES($1,$2,$3,$4)',[dispatchId,claim.linkId,claim.id,actor]);
 await c.query('INSERT INTO audit_log(user_id,action) VALUES($1,$2)',[actor,'inventory.temporary-do.replaced:'+claim.id+':'+dispatchId]);
}
