import type {PoolClient} from 'pg';
import {HttpError} from '../http/errors.js';
import {lockBoqPreparation} from './preparation.js';

const newerBoq='A newer BOQ revision exists. Start from the latest revision.';
/** The BOQ revision that a revised draft is numbered after: normally the one it started from.
 * User, 23 Dec 2026 (Sindhi Hotel, CPZ-QT-26-027-0005-012-R1): a quotation revision starts from its quotation's own
 * BOQ, so a newer BOQ that never became a quotation (its revision was closed) blocked every later revision. An open
 * quotation revision now continues after that unused BOQ, keeping its own quantities; nothing saved is changed.
 * Still refused when the newer BOQ is in use: quoted, ordered, or belonging to another open revision. */
export async function revisionToFollow(c:PoolClient,draftId:string,base:{id:string;boq_id:string;revision:number}):Promise<{id:string;revision:number}>{
 await lockBoqPreparation(c,base.id);
 const newer=(await c.query('SELECT id,revision FROM boq_revisions WHERE boq_id=$1 AND revision>$2 ORDER BY revision DESC',[base.boq_id,base.revision])).rows;
 if(!newer.length)return base;
 if(!(await c.query('SELECT 1 FROM quotation_revision_requests_current WHERE draft_id=$1',[draftId])).rowCount)throw new HttpError(409,newerBoq);
 const ids=newer.map(r=>r.id);
 const quoted=(await c.query('SELECT q.number FROM quotation_versions q JOIN boq_revisions r ON r.id=q.boq_revision_id WHERE r.id=ANY($1::uuid[]) ORDER BY r.revision DESC,q.version DESC LIMIT 1',[ids])).rows[0];
 if(quoted)throw new HttpError(409,`A newer quotation of this BOQ exists: ${quoted.number}. Close this revision and revise that quotation instead.`);
 if((await c.query("SELECT 1 FROM quotation_revision_requests_current r JOIN boq_draft_finalizations f ON f.draft_id=r.draft_id WHERE f.revision_id=ANY($1::uuid[])",[ids])).rowCount)throw new HttpError(409,'Another open revision already has a newer BOQ. Finish or close that revision first.');
 if((await c.query("SELECT 1 FROM customer_purchase_orders WHERE boq_revision_id=ANY($1::uuid[]) UNION ALL SELECT 1 FROM internal_purchase_orders WHERE snapshot->>'boqRevisionId'=ANY($2::text[])",[ids,ids])).rowCount)throw new HttpError(409,newerBoq);
 return newer[0];
}
