import {randomUUID} from 'node:crypto';
import type {Pool} from 'pg';

/** Record delivery needs the site's own DO (owner rule, 14 Dec 2026). Workflow tests that are not about
 * Inventory give their sites a Parent DO naming them: it is not a per-delivery DO choice, so the
 * delivery commands themselves stay unchanged. */
export async function giveSitesParentDo(pool:Pool,owner:string,siteIds:string[]){
 const source='f'.repeat(64),checksum='c'.repeat(64),warehouse='Lahore warehouse';
 await pool.query("INSERT INTO inventory_warehouse_sources(source_sha256,catalogue_sha256,metadata,content_fingerprint,created_by) VALUES($1,$2,'{}',$2,$3) ON CONFLICT DO NOTHING",[source,checksum,owner]);
 const draftId=randomUUID(),snapshot={parent:true,kind:'fixed',warehouse,sites:siteIds.map(id=>({siteId:randomUUID(),registeredSiteId:id,siteName:id,ipo:'IPO-'+id})),lines:[]};
 await pool.query('INSERT INTO inventory_material_drafts(id,created_by) VALUES($1,$2)',[draftId,owner]);
 await pool.query('INSERT INTO inventory_material_draft_versions(draft_id,version,snapshot,request_key,request_fingerprint,created_by) VALUES($1,1,$2,$3,$4,$5)',[draftId,snapshot,randomUUID(),checksum,owner]);
 await pool.query('INSERT INTO inventory_material_dispatches(id,number,draft_id,draft_version,source_sha256,warehouse,snapshot,request_key,request_fingerprint,created_by) VALUES($1,$2,$3,1,$4,$5,$6,$7,$8,$9)',[randomUUID(),'TEST-PARENT-'+randomUUID().slice(0,8),draftId,source,warehouse,snapshot,randomUUID(),checksum,owner]);
}
