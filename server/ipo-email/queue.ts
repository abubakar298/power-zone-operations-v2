import type {PoolClient} from 'pg';

/** A site's saved documents changed: check its email again soon. Called inside the saving transaction,
 * so a rolled-back save marks nothing. It only records the site; the email worker decides the rest. */
export async function markSiteEmail(c:PoolClient,siteIds:string[]){
 for(const siteId of [...new Set(siteIds)])
  await c.query(`INSERT INTO site_email_files(site_id) VALUES($1)
   ON CONFLICT(site_id) DO UPDATE SET next_check_at=now(),updated_at=now()`,[siteId]);
}

/** A customer-signed DO received through Inventory: mark the Operations sites it names. */
export async function markSiteEmailForSites(c:PoolClient,sites:{registeredSiteId?:unknown;siteId?:unknown}[]){
 const text=(v:unknown):v is string=>typeof v==='string'&&!!v;
 const registered=sites.map(s=>s.registeredSiteId).filter(text),ipos=sites.map(s=>s.siteId).filter(text);
 if(!registered.length&&!ipos.length)return;
 const ids=(await c.query(`SELECT b.id FROM operations_board_sites b WHERE b.id=ANY($1::text[])
  OR EXISTS(SELECT 1 FROM operations_board_versions v WHERE v.site_id=b.id AND v.snapshot#>>'{origin,ipoId}'=ANY($2::text[]))`,[registered,ipos])).rows.map(r=>r.id as string);
 await markSiteEmail(c,ids);
}
