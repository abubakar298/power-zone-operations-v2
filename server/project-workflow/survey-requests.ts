import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { fingerprint } from "../boq/repository.js";
import { HttpError } from "../http/errors.js";
import { transaction } from "../db/transaction.js";

// Crystal Feeds (31 December 2026): a C&I quotation was made for a site whose survey request was still open. Nothing
// connected the two, so the open request blocked Confirm Sale and no screen could release it. Now the quotation is
// linked to that request (when it is saved, or at Confirm Sale), and a request that is not needed can be closed.
export const unfinishedSurveyStages = ["request_review", "survey_requested", "survey_scheduled", "report_received", "technical_review", "technical_revision", "commercial_revision"];
const plain = (v: unknown) => String(v ?? "").trim().replace(/\s+/g, " ").toLowerCase();
const isManager = (role: string) => ["Admin", "Management"].includes(role);

/** Whether a BOQ quotation was already made from this survey request. */
async function hasBoqQuotation(c: Pool | PoolClient, data: any) {
  if (data.quotationId || data.latestQuotationId) return true;
  const drafts = [data.draftId, data.sentQuotationDraftId].filter(Boolean);
  return !!drafts.length && !!(await c.query(
    "SELECT 1 FROM boq_draft_finalizations f JOIN quotation_versions q ON q.boq_revision_id=f.revision_id WHERE f.draft_id::text=ANY($1::text[]) LIMIT 1",
    [drafts],
  )).rowCount;
}

/** The open survey request of a site and, if a C&I quotation cannot be linked to it, the reason. */
export async function openSurveyForCni(
  c: Pool | PoolClient,
  actor: { id: string; role: string },
  site: { customerId: number; siteName?: string; siteCode: string },
  lock = false,
): Promise<{ record: any; problem?: string } | undefined> {
  const record = (await c.query(
    `SELECT r.*,u.display_name AS coordinator FROM project_workflow_records r JOIN users u ON u.id=r.coordinator_id
      WHERE r.customer_id=$1 AND lower(r.site_code)=lower($2) AND r.route='survey-quote' AND r.legacy_type IS DISTINCT FROM 'ubl'
        AND r.stage=ANY($3::text[]) ORDER BY r.created_at DESC LIMIT 1 ${lock ? "FOR UPDATE OF r" : ""}`,
    [site.customerId, site.siteCode.trim(), [...unfinishedSurveyStages, "design_handed_off"]],
  )).rows[0];
  if (!record) return;
  const problem = async () => {
    if (!isManager(actor.role) && record.coordinator_id !== actor.id)
      return `This site has an open survey request of ${record.coordinator}. Only ${record.coordinator} can make its C&I quotation or close the request.`;
    if (site.siteName && plain(site.siteName) !== plain(record.site_name))
      return `Site code ${record.site_code} belongs to the open survey request of "${record.site_name}". Use that site name, or the correct code of this site.`;
    if (record.data.noFeasibleSolution)
      return "Design found no feasible solution for this site. Open its survey in Design Review and return it to Design first.";
    if (record.data.cniProposalId) {
      const other = (await c.query(
        `SELECT v.number FROM cni_proposal_versions v WHERE v.proposal_id::text=$1 AND NOT EXISTS(
           SELECT 1 FROM quotation_archives_current a WHERE a.cni_proposal_id=v.proposal_id AND a.archived) ORDER BY v.version DESC LIMIT 1`,
        [record.data.cniProposalId],
      )).rows[0];
      if (other) return `The survey request of this site already has a C&I quotation (${other.number}).`;
    }
    if (await hasBoqQuotation(c, record.data))
      return "A BOQ quotation was already made from the survey request of this site. Continue with that quotation.";
    return undefined;
  };
  return { record, problem: await problem() };
}

/** Closes a survey request that is no longer needed. Its history and files stay; the site is free for new work. */
export async function closeSurveyRequest(pool: Pool, actor: string, id: string, raw: unknown) {
  const input = z.object({ version: z.number().int().positive(), requestKey: z.uuid(), reason: z.string().trim().min(1, "Enter the reason.").max(2000) }).strict().parse(raw);
  return transaction(pool, async (c) => {
    await c.query("SELECT pg_advisory_xact_lock(742019004)");
    const user = (await c.query("SELECT id,role FROM users WHERE id=$1 AND active", [actor])).rows[0];
    if (!user || !["Coordinator", "Admin", "Management"].includes(user.role))
      throw new HttpError(403, "Only Coordination can close a survey request.");
    const r = (await c.query("SELECT * FROM project_workflow_records WHERE id=$1 FOR UPDATE", [id])).rows[0];
    if (!r || (!isManager(user.role) && r.coordinator_id !== actor)) throw new HttpError(404, "Survey request not found.");
    const repeated = (await c.query("SELECT record_id,action,created_by FROM project_workflow_events WHERE request_key=$1", [input.requestKey])).rows[0];
    if (repeated) {
      if (repeated.record_id !== id || repeated.action !== "close-request" || repeated.created_by !== actor)
        throw new HttpError(409, "Request key already used for different work.");
      return { id, version: r.version, repeated: true };
    }
    if (r.version !== input.version) throw new HttpError(409, "This record changed. Reload before continuing.");
    if (r.legacy_type === "ubl" || !r.route.startsWith("survey") || r.data.designHandoffAt ||
        !["request_review", "survey_requested", "survey_scheduled", "commercial_revision"].includes(r.stage))
      throw new HttpError(409, "Only a survey request that Design has not surveyed yet can be closed.");
    if (r.stage === "survey_scheduled" && (r.data.surveyDispatchId || r.data.surveyInProgress))
      throw new HttpError(409, "The survey team already has this survey. Ask Design to return the request to Coordination, then close it.");
    if (r.data.receiptId || r.data.ipoId || (await hasBoqQuotation(c, r.data)))
      throw new HttpError(409, "A quotation was already made from this request, so it cannot be closed.");
    if ((await c.query(
      "SELECT 1 FROM headsup_advance_members WHERE record_id=$1 UNION ALL SELECT 1 FROM survey_submission_group_members m JOIN survey_submission_groups g ON g.id=m.group_id WHERE m.record_id=$1 AND g.status='Open'",
      [id],
    )).rowCount)
      throw new HttpError(409, "This request is part of a heads-up or an open survey group, so it cannot be closed.");
    // A linked C&I quotation carries on by itself: Confirm Sale then opens its own project for the site.
    const { cniProposalId, ...kept } = r.data;
    const data = { ...kept, requestClosed: { reason: input.reason, at: new Date().toISOString(), by: actor, fromStage: r.stage, ...(cniProposalId ? { cniProposalId } : {}) } };
    await c.query("UPDATE project_workflow_records SET stage='declined',data=$2,version=version+1,updated_at=now() WHERE id=$1", [id, data]);
    await c.query(
      "INSERT INTO project_workflow_events(id,record_id,version,action,snapshot,request_key,input_fingerprint,created_by) VALUES($1,$2,$3,'close-request',$4,$5,$6,$7)",
      [randomUUID(), id, r.version + 1, { stage: "declined", reason: input.reason, data }, input.requestKey, fingerprint(input), actor],
    );
    await c.query("INSERT INTO audit_log(user_id,action) VALUES($1,$2)", [actor, `project.workflow.close-request:${id}:v${r.version + 1}`]);
    return { id, version: r.version + 1, repeated: false };
  });
}
