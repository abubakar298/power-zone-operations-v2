import type {Pool,PoolClient} from 'pg';
import {linkedIpoId} from './site-boq.js';

type Db=Pool|PoolClient;
export type SiteContact={pocName:string;pocPhone:string};
const none:SiteContact={pocName:'',pocPhone:''};
const contact=(name:unknown,phone:unknown):SiteContact=>({pocName:String(name??'').trim(),pocPhone:String(phone??'').trim()});

/** The first saved contact wins, name and number together, so one person's name never appears with another's number.
 * A missing half is filled only from a contact that has the same other half. */
export function chooseContact(saved:SiteContact[]):SiteContact{
 const chosen=saved.find(c=>c.pocName||c.pocPhone);if(!chosen)return none;
 if(!chosen.pocPhone)return {...chosen,pocPhone:saved.find(c=>c.pocPhone&&c.pocName.toLowerCase()===chosen.pocName.toLowerCase())?.pocPhone??''};
 if(!chosen.pocName)return {...chosen,pocName:saved.find(c=>c.pocName&&c.pocPhone===chosen.pocPhone)?.pocName??''};
 return chosen;
}

/** The site contact Coordination saved for each IPO, read through the IPO's own workflow record (never by site name).
 * Order: the site register when a later request corrected its contact, then the Direct PO details of this order,
 * then the contact on this order's record, then the site register, then an older IPO's own site contact.
 * While an order is open no other record can use its site, so a later record's change is always the newer one. */
export async function siteContactsByIpo(c:Db,ipoIds:string[]):Promise<Map<string,SiteContact>>{
 const ids=[...new Set(ipoIds)];if(!ids.length)return new Map();
 const rows=(await c.query(`SELECT i.id,i.snapshot#>>'{input,siteContact}' AS ipo_name,i.snapshot#>>'{input,sitePhone}' AS ipo_phone,
   r.data->>'siteContact' AS record_name,r.data->>'sitePhone' AS record_phone,
   r.data#>>'{directPoDetails,values,siteContact}' AS po_name,r.data#>>'{directPoDetails,values,sitePhone}' AS po_phone,
   s.contact_person AS site_name,s.contact_phone AS site_phone,
   EXISTS(SELECT 1 FROM project_workflow_records later WHERE later.site_id=r.site_id AND later.id<>r.id AND later.created_at>r.created_at AND (
    (later.data#>'{siteChange,after}' IS NOT NULL AND (later.data#>>'{siteChange,before,contact_person}',later.data#>>'{siteChange,before,contact_phone}')
      IS DISTINCT FROM (later.data#>>'{siteChange,after,contact_person}',later.data#>>'{siteChange,after,contact_phone}'))
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(COALESCE(later.data->'quotationMasterChanges','[]'::jsonb)) change
     WHERE (change#>>'{before,site,contact_person}',change#>>'{before,site,contact_phone}')
      IS DISTINCT FROM (change#>>'{after,site,contact_person}',change#>>'{after,site,contact_phone}')))) AS corrected_later
  FROM internal_purchase_orders i
  LEFT JOIN LATERAL (SELECT COALESCE((SELECT w.record_id FROM project_workflow_issuances w WHERE w.ipo_id=i.id LIMIT 1),
   CASE WHEN i.snapshot->>'workflowRecordId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (i.snapshot->>'workflowRecordId')::uuid END) AS id) link ON true
  LEFT JOIN project_workflow_records r ON r.id=link.id
  LEFT JOIN sites s ON s.id=CASE WHEN r.id IS NOT NULL THEN r.site_id ELSE (SELECT b.site_id FROM operations_boq_issuances o
   JOIN boq_revisions v ON v.id=o.boq_revision_id JOIN boqs b ON b.id=v.boq_id WHERE o.ipo_id=i.id ORDER BY o.created_at DESC,o.id DESC LIMIT 1) END
  WHERE i.id=ANY($1::uuid[])`,[ids])).rows;
 return new Map(rows.map(r=>{
  const site=contact(r.site_name,r.site_phone);
  return [r.id as string,chooseContact([...(r.corrected_later?[site]:[]),contact(r.po_name,r.po_phone),contact(r.record_name,r.record_phone),site,contact(r.ipo_name,r.ipo_phone)])];
 }));
}

/** POC of one Operations site. The caller has already checked the site is in the actor's scope. */
export async function siteContact(c:Db,siteId:string,site:Record<string,any>):Promise<SiteContact>{
 const ipoId=await linkedIpoId(c,siteId,site);
 return ipoId?(await siteContactsByIpo(c,[ipoId])).get(ipoId)??none:none;
}
