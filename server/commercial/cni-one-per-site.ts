import type { PoolClient } from "pg";
import { HttpError } from "../http/errors.js";

// One open C&I quotation per site (owner request, 31 December 2026). Confirm Sale accepts one open project per
// customer and site code, so a second quotation for the same site could be sent but never confirmed. A new
// quotation is refused while another one for the same customer, site name and site code is open. It stops counting
// once Management archives it, its IPO is issued or the customer declined it. Revisions are not checked.
export async function requireOneCniPerSite(c: PoolClient, customerId: number, siteName: string, siteCode: string) {
  const name = siteName.trim().replace(/\s+/g, " ").toLowerCase(), code = siteCode.trim().toLowerCase();
  // Two saves for one site at the same moment wait for each other.
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`cni.site:${customerId}:${code}:${name}`]);
  const open = (await c.query(
    `SELECT v.number FROM cni_proposals p
       JOIN LATERAL (SELECT number,snapshot FROM cni_proposal_versions WHERE proposal_id=p.id ORDER BY version DESC LIMIT 1) v ON true
      WHERE p.customer_id=$1 AND lower(v.snapshot->>'siteCode')=$2
        AND lower(regexp_replace(btrim(v.snapshot->>'siteName'),'\\s+',' ','g'))=$3
        AND NOT EXISTS(SELECT 1 FROM quotation_archives_current a WHERE a.cni_proposal_id=p.id AND a.archived)
        AND NOT EXISTS(SELECT 1 FROM project_workflow_records w WHERE w.data->>'cniProposalId'=p.id::text AND w.stage IN('issued','declined'))
        AND NOT EXISTS(SELECT 1 FROM test_workflow_archives t WHERE t.key LIKE 'LOCAL-REVIEW-SAMPLES-%' AND (t.records->'localPreviewDocumentIds' ? p.id::text))
      ORDER BY p.created_at DESC LIMIT 1`,
    [customerId, code, name],
  )).rows[0];
  if (open)
    throw new HttpError(
      409,
      `This site already has a C&I quotation (${open.number}) with the same site name and code. Use Revise on that quotation instead of creating another. If it is not needed, ask Management to archive it first.`,
    );
}
