import type { PoolClient } from "pg";
import { randomUUID } from "node:crypto";
import { fingerprint } from "../boq/repository.js";
import { HttpError } from "../http/errors.js";

// A C&I quotation prepared from a technically reviewed survey ("Create Quotation" in Design Review) is linked
// to that survey's project record in the same transaction that saves the quotation. The record then leaves
// Design Review (the department list hides records with a linked C&I quotation until they are issued) and the
// quotation is followed on the Coordination C&I tasks. A survey can hold only one C&I quotation: a second new
// quotation for the same survey is refused with the number already made, so repeated clicks cannot add more.
export async function lockSurveyForCni(c: PoolClient, actor: { id: string; role: string }, recordId: string) {
  const r = (await c.query(
    "SELECT * FROM project_workflow_records WHERE id=$1 FOR UPDATE",
    [recordId],
  )).rows[0];
  const manager = ["Admin", "Management"].includes(actor.role);
  if (!r || (!manager && r.coordinator_id !== actor.id))
    throw new HttpError(404, "The survey for this quotation is not available to your account.");
  if (r.data?.cniProposalId) {
    const existing = (await c.query(
      "SELECT number FROM cni_proposal_versions WHERE proposal_id=$1 ORDER BY version DESC LIMIT 1",
      [r.data.cniProposalId],
    )).rows[0];
    throw new HttpError(
      409,
      `A C&I quotation${existing ? ` (${existing.number})` : ""} was already created for this survey. Open it from Management Review instead of creating another.`,
    );
  }
  if (r.stage !== "design_handed_off" || r.route !== "survey-quote" || r.data?.noFeasibleSolution)
    throw new HttpError(409, "A C&I quotation can be created only from a technically reviewed survey in Design Review.");
  return r;
}

export async function linkCniToSurvey(
  c: PoolClient,
  actorId: string,
  record: any,
  proposal: { id: string; customerId: number; siteCode: string; number: string },
) {
  if (record.customer_id !== proposal.customerId || record.site_code !== proposal.siteCode)
    throw new HttpError(422, "The C&I quotation must use the survey's customer and site code.");
  const data = { ...record.data, cniProposalId: proposal.id };
  await c.query(
    "UPDATE project_workflow_records SET data=$2,version=version+1,updated_at=now() WHERE id=$1",
    [record.id, data],
  );
  await c.query(
    "INSERT INTO project_workflow_events(id,record_id,version,action,snapshot,request_key,input_fingerprint,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
    [
      randomUUID(),
      record.id,
      record.version + 1,
      "link-cni-quotation",
      { stage: record.stage, reason: `C&I quotation ${proposal.number} created from this survey.`, data },
      randomUUID(),
      fingerprint({ cniProposalId: proposal.id }),
      actorId,
    ],
  );
}
