import type {Pool,PoolClient} from 'pg';
import type {ReplacementLabel} from '../../shared/replacement-requests.js';
/** New jobs made for a paid replacement: "Replacement of CHP-345 · Site name". Read only.
 * The latest decision and the latest linked job count; a cancelled request labels nothing. */
export async function replacementLabels(c:Pool|PoolClient):Promise<ReplacementLabel[]>{
 const rows=(await c.query(`SELECT DISTINCT ON(j.job) j.job AS site_id,j.ipo_id,r.site->>'name' AS name,r.site->>'ipo' AS ipo FROM replacement_requests r
  JOIN LATERAL(SELECT data->>'siteId' AS job,data->>'ipoId' AS ipo_id FROM replacement_request_events WHERE request_id=r.id AND action='job-linked' ORDER BY version DESC LIMIT 1) j ON true
  WHERE NOT EXISTS(SELECT 1 FROM replacement_request_events WHERE request_id=r.id AND action='cancelled')
   AND (SELECT data->>'kind' FROM replacement_request_events WHERE request_id=r.id AND action='decided' ORDER BY version DESC LIMIT 1)='paid'
  ORDER BY j.job,r.number`)).rows;
 return rows.map(r=>({siteId:r.site_id,ipoId:r.ipo_id??null,text:'Replacement of '+[r.ipo,r.name].filter(Boolean).join(' · ')}));
}
