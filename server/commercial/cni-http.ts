import {requireUnarchivedQuotation} from './archives.js';
import {cniCommercialItem} from './cni-commercial-description.js';
import {requireOneCniPerSite} from './cni-one-per-site.js';
import {
  externalEvidenceSchema,
  validateExternal,
} from "../approvals/external.js";
import {
  allocateReference,
  isPortalReference,
  isShortReference,
  revisedReference,
  versionReference,
} from "../documents/references.js";
import { snapshotCniCost, reviewCni } from "./cni-costing.js";
import { Router, type RequestHandler } from "express";
import type { Pool, PoolClient } from "pg";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { equalSecrets } from "../auth/crypto.js";
import { HttpError } from "../http/errors.js";
import { requireOwnedResource, managementOnly } from "../http/permissions.js";
import { priceCni, cniPolicy, savedCniPrice, cniBreakups, CNI_BELOW_MINIMUM_MESSAGE } from "./cni-policy.js";
import { cniQuotationPdf, readCustomerDocument } from "./customer-pdf.js";
import { customerDocumentSchema, type SavedCustomerDocument } from "./customer-document.js";
import { CNI_CONSOLIDATED_OFFER } from "./cni-offer-consolidated.js";
import { Decimal } from "decimal.js";
import { cniAdditionalSchema, cniDocumentPrice, cniTotals, priceCniAdditional } from "./cni-additional.js";
import { linkCniToSurvey, lockSurveyForCni } from "../project-workflow/cni-survey-link.js";
import { openSurveyForCni } from "../project-workflow/survey-requests.js";
const schema = z
  .object({
    customerId: z.number().int().nonnegative(),
    siteName: z.string().trim().min(1).max(200),
    siteCode: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9_-]{1,40}$/)
      .optional(),
    quantity: z.number().int().min(1).max(1000),
    saleType:z.enum(["Tax Deal","Cash Deal"]).optional(),
    cashGstTreatment:z.enum(["Included in selling price","No GST added"]).optional(),
    presentation: z.enum(["Inclusive", "Separate"]),
    includeDiscountInSellingPrice: z.boolean().optional(),
    addManagementDiscount: z.boolean().optional(),
    breakup: z.enum(cniBreakups).optional(),
    discount: z
      .string()
      .regex(/^\d{1,14}(\.\d{1,2})?$/)
      .default("0"),
    validityDays: z.number().int().min(1).max(90).default(7),
    proposalId: z.uuid().optional(),
    expectedVersion: z.number().int().positive().optional(),
    // One key per save attempt: a repeated key returns the version already saved (double click, retry).
    requestKey: z.uuid().optional(),
    // The technically reviewed survey this quotation is prepared from (new quotations only).
    workflowRecordId: z.uuid().optional(),
    // An additional costing item added on top of the cabinet price (owner request, 15 December 2026).
    additionalItem: cniAdditionalSchema.optional(),
    // Several additional items (owner request, 16 December 2026). New screens send this list.
    additionalItems: z.array(cniAdditionalSchema).max(20).optional(),
    // The customer's own version of this quotation: edited rows or an attached PDF (31 December 2026).
    document: customerDocumentSchema.optional(),
  })
  .strict();
/** The additional items of a save or preview request, priced for its deal. */
const requestExtras = (v: z.infer<typeof schema>, deal: { saleType?: string; cashGstTreatment?: string }) =>
  (v.additionalItems ?? (v.additionalItem ? [v.additionalItem] : [])).map((item) => priceCniAdditional(item, deal));
/** Prices the cabinet. With an edited or attached document the payable follows that document. */
async function priceRequest(c: Pool | PoolClient, actor: string, v: z.infer<typeof schema>) {
  const input = {
    saleType:v.saleType,cashGstTreatment:v.cashGstTreatment,
    quantity: v.quantity,
    discount: v.discount,
    presentation: v.presentation,
    includeDiscountInSellingPrice: v.includeDiscountInSellingPrice,
    addManagementDiscount: v.addManagementDiscount,
    breakup: v.breakup,
    taxRate: cniPolicy.taxRate,
  };
  let customerDocument: SavedCustomerDocument | undefined;
  try {
    const standard = priceCni(input);
    const extras = requestExtras(v, standard);
    if (!v.document) return { pricing: standard, extras, customerDocument };
    const read = await readCustomerDocument(c, actor, v.document, standard.presentation === "Separate");
    const price = cniDocumentPrice(read.total, extras, v.quantity, cniPolicy.standardUnitPayable, cniPolicy.version);
    const pricing = priceCni({ ...input, discount: price.discount, includeDiscountInSellingPrice: undefined, addManagementDiscount: undefined }, price.saved);
    const totals = cniTotals({ pricing, additionalItems: extras });
    if (totals.payable !== read.total) throw new Error("The quotation total does not match its prices. Check the total and try again.");
    if (read.gst && new Decimal(read.gst).sub(totals.tax).abs().gt(5))
      throw new Error(`The GST does not match the total: GST for this total is PKR ${Number(totals.tax).toLocaleString("en-PK", { maximumFractionDigits: 0 })}. Check the total and the GST.`);
    const listed = cniTotals({ pricing: priceCni({ ...input, discount: "0", addManagementDiscount: undefined }), additionalItems: extras });
    customerDocument = { ...read, standardTotal: listed.payable };
    return { pricing, extras, customerDocument };
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(400, (e as Error).message);
  }
}
export function cniHttp(pool: Pool, requireSession: RequestHandler) {
  const r = Router();
  r.use(requireSession);
  r.use((req, _res, next) => {
    if (
      req.method !== "GET" &&
      !equalSecrets(req.get("X-CSRF-Token") ?? "", req.authSession!.csrfToken)
    )
      throw new HttpError(403, "Refresh and try again.");
    next();
  });
  const parse = <T>(s: z.ZodType<T>, v: unknown) => {
    const p = s.safeParse(v);
    if (!p.success) throw new HttpError(400, p.error.issues[0].message);
    return p.data;
  };
  const own = async (req: any, id: string) => {
    if (req.authSession.user.role === "Coordinator")
      await requireOwnedResource(pool, req.authSession.user.id, "cni", id);
  };
  r.get("/", async (req, res) => {
    const actor = req.authSession!.user;
    const rows = await pool.query(
      `SELECT p.id,p.customer_id,v.id AS version_id,v.version,v.number,v.snapshot,v.created_at,
   (SELECT action FROM cni_proposal_actions WHERE version_id=v.id ORDER BY created_at DESC,id DESC LIMIT 1) AS action
   FROM cni_proposals p JOIN LATERAL (SELECT * FROM cni_proposal_versions WHERE proposal_id=p.id ORDER BY version DESC LIMIT 1) v ON true
   WHERE ($1::boolean OR p.created_by=$2) AND NOT EXISTS(SELECT 1 FROM quotation_archives_current a WHERE a.cni_proposal_id=p.id AND a.archived) AND NOT EXISTS(SELECT 1 FROM test_workflow_archives a WHERE a.key LIKE 'LOCAL-REVIEW-SAMPLES-%' AND (a.records->'localPreviewDocumentIds' ? p.id::text OR a.records->'localPreviewDocumentIds' ? v.id::text)) ORDER BY v.created_at DESC`,
      [actor.role !== "Coordinator", actor.id],
    );
    res.json({ proposals: rows.rows, policy: cniPolicy });
  });
  // The site's open survey request, shown on the form before the quotation is saved and linked to it.
  r.get("/open-survey", async (req, res) => {
    const site = parse(z.object({ customerId: z.coerce.number().int().nonnegative(), siteCode: z.string().trim().min(1).max(40), siteName: z.string().trim().max(200).optional() }).strict(), req.query);
    const found = await openSurveyForCni(pool, req.authSession!.user, site);
    res.json({ survey: found ? { requestedAt: found.record.created_at, siteName: found.record.site_name, finished: found.record.stage === "design_handed_off", problem: found.problem ?? null } : null });
  });
  r.get("/:id", async (req, res) => {
    const id = parse(z.uuid(), req.params.id);
    await own(req, id);
    const versions = await pool.query(
      "SELECT id,proposal_id,version,number,snapshot,created_by,created_at FROM cni_proposal_versions WHERE proposal_id=$1 ORDER BY version DESC",
      [id],
    );
    if (!versions.rowCount) throw new HttpError(404, "Proposal not found.");
    const actions = await pool.query(
      "SELECT a.* FROM cni_proposal_actions a JOIN cni_proposal_versions v ON v.id=a.version_id WHERE v.proposal_id=$1 ORDER BY a.created_at",
      [id],
    );
    const externalApprovals = (
      await pool.query(
        "SELECT a.id,a.version_id,a.evidence,a.created_at,COALESCE(jsonb_agg(jsonb_build_object('id',u.id,'filename',u.filename)) FILTER(WHERE u.id IS NOT NULL),'[]'::jsonb) AS files FROM cni_external_approvals a LEFT JOIN cni_external_approval_files f ON f.approval_id=a.id LEFT JOIN survey_uploads u ON u.id=f.upload_id WHERE a.version_id=ANY($1::uuid[]) GROUP BY a.id",
        [versions.rows.map((v) => v.id)],
      )
    ).rows;
    res.json({
      id,
      versions: versions.rows,
      actions: actions.rows,
      externalApprovals,
    });
  });
  // Preview the quotation PDF before it is saved and sent to Management (owner request, 16 December 2026).
  // Nothing is stored; the document is marked as a draft.
  r.post("/preview.pdf", async (req, res) => {
    const v = parse(schema, req.body);
    const actor = req.authSession!.user;
    if (v.proposalId) await own(req, v.proposalId);
    const { pricing, extras: additionalItems, customerDocument } = await priceRequest(pool, actor.id, v);
    const customer = await pool.query(
      "SELECT id,name,short_code,contact_person,phone,email,address,city,province FROM customers WHERE id=$1 AND status='Active'",
      [v.customerId],
    );
    if (!customer.rowCount) throw new HttpError(400, "Select an active customer.");
    const commercialItem = await cniCommercialItem(pool);
    const snapshot = {
      ...(commercialItem ? { commercialItem } : {}),
      ...(additionalItems.length ? { additionalItems } : {}),
      customer: customer.rows[0],
      siteName: v.siteName,
      siteCode: v.siteCode,
      pricing,
      validityDays: v.validityDays,
      preparedBy: actor.display_name,
      issuedDate: new Date().toISOString(),
      pdfTemplate: "PHOTON-APPROVED-1",
      offerLayout: CNI_CONSOLIDATED_OFFER,
      ...(customerDocument ? { customerDocument } : {}),
    };
    res
      .type("application/pdf")
      .set("Cache-Control", "no-store")
      .set("Content-Disposition", 'inline; filename="CNI-QUOTATION-PREVIEW-DRAFT.pdf"')
      .send(await cniQuotationPdf(pool, snapshot, "PREVIEW - NOT SAVED", true));
  });
  r.post("/", async (req, res) => {
    const v = parse(schema, req.body);
    const actor = req.authSession!.user;
    if (v.proposalId) await own(req, v.proposalId);
    const { pricing, extras: additionalItems, customerDocument } = await priceRequest(pool, actor.id, v);
    if (v.workflowRecordId && v.proposalId)
      throw new HttpError(400, "A survey can be linked only when its first C&I quotation is created.");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      if (v.requestKey) {
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["cni.save:" + v.requestKey]);
        const repeated = (await client.query(
          "SELECT id,proposal_id,version,number,snapshot,created_by FROM cni_proposal_versions WHERE request_key=$1",
          [v.requestKey],
        )).rows[0];
        if (repeated) {
          if (repeated.created_by !== actor.id) throw new HttpError(409, "This save was already used. Refresh and try again.");
          await client.query("COMMIT");
          res.status(200).json({ id: repeated.proposal_id, versionId: repeated.id, number: repeated.number, version: repeated.version, snapshot: repeated.snapshot, repeated: true });
          return;
        }
      }
      let survey = v.workflowRecordId ? await lockSurveyForCni(client, actor, v.workflowRecordId) : undefined;
      if (survey && survey.customer_id !== v.customerId)
        throw new HttpError(422, "The C&I quotation must use the survey's customer.");
      const customer = await client.query(
        "SELECT id,name,short_code,contact_person,phone,email,address,city,province FROM customers WHERE id=$1 AND status='Active'",
        [v.customerId],
      );
      if (!customer.rowCount)
        throw new HttpError(400, "Select an active customer.");
      const id = v.proposalId ?? randomUUID();
      let version = 1;
      if (v.proposalId) {
        await requireUnarchivedQuotation(client,id);
        const existing = await client.query(
          "SELECT * FROM cni_proposals WHERE id=$1 FOR UPDATE",
          [id],
        );
        if (!existing.rowCount) throw new HttpError(404, "Proposal not found.");
        if (existing.rows[0].customer_id !== v.customerId)
          throw new HttpError(
            400,
            "Revisions must retain the original customer.",
          );
        const last = await client.query(
          "SELECT max(version) AS version FROM cni_proposal_versions WHERE proposal_id=$1",
          [id],
        );
        if (last.rows[0].version !== v.expectedVersion)
          throw new HttpError(
            409,
            "This proposal changed. Reload before revising.",
          );
        version = Number(last.rows[0].version) + 1;
      } else {
        const newSiteCode = survey?.site_code ?? v.siteCode;
        if (newSiteCode) await requireOneCniPerSite(client, v.customerId, v.siteName, newSiteCode);
        // A quotation made separately belongs to the site's open survey request: link them, so Confirm Sale works.
        if (!survey && newSiteCode) {
          const open = await openSurveyForCni(client, actor, { customerId: v.customerId, siteName: v.siteName, siteCode: newSiteCode }, true);
          if (open?.problem) throw new HttpError(409, open.problem);
          survey = open?.record;
        }
        await client.query(
          "INSERT INTO cni_proposals(id,created_by,customer_id) VALUES($1,$2,$3)",
          [id, actor.id, v.customerId],
        );
      }
      const prior = v.proposalId
        ? (
            await client.query(
              "SELECT number,snapshot FROM cni_proposal_versions WHERE proposal_id=$1 ORDER BY version DESC LIMIT 1",
              [id],
            )
          ).rows[0]
        : undefined;
      const siteCode = survey?.site_code ?? v.siteCode ?? prior?.snapshot.siteCode;
      if (!siteCode)
        throw new HttpError(400, "Enter the site code for this proposal.");
      if (prior?.snapshot.siteCode && prior.snapshot.siteCode !== siteCode)
        throw new HttpError(400, "Revision site identity cannot change.");
      const versionId = randomUUID(),
        number =
          prior && !isPortalReference(prior.number)
            ? `CNI-${id.slice(0, 8).toUpperCase()}-V${version}`
            : versionReference(
                await allocateReference(
                  client,
                  "QT",
                  id,
                  v.customerId,
                  siteCode,
                ),
                version,
              );
      const commercialItem=await cniCommercialItem(client);
      const snapshot = {
        ...(commercialItem?{commercialItem}:{}),
        ...(additionalItems.length ? { additionalItems } : {}),
        customer: customer.rows[0],
        siteName: v.siteName,
        siteCode,
        pricing,
        validityDays: v.validityDays,
        preparedBy: actor.display_name,
        issuedDate: new Date().toISOString(),
        pdfTemplate: "PHOTON-APPROVED-1",
        offerLayout: CNI_CONSOLIDATED_OFFER,
        ...(customerDocument ? { customerDocument } : {}),
      };
      await client.query(
        "INSERT INTO cni_proposal_versions(id,proposal_id,version,number,snapshot,internal_cost_snapshot,created_by,request_key) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
        [
          versionId,
          id,
          version,
          number,
          snapshot,
          snapshotCniCost(v.quantity),
          actor.id,
          v.requestKey ?? null,
        ],
      );
      if (survey) await linkCniToSurvey(client, actor.id, survey, { id, customerId: v.customerId, siteCode, number });
      await client.query(
        "INSERT INTO cni_proposal_actions(id,version_id,action,created_by) VALUES($1,$2,'Approval requested',$3)",
        [randomUUID(), versionId, actor.id],
      );
      await client.query(
        "INSERT INTO audit_log(user_id,action) VALUES($1,$2)",
        [actor.id, `C&I ${number}: quotation approval requested`],
      );
      await client.query("COMMIT");
      res.status(201).json({ id, versionId, number, version, snapshot, ...(survey ? { surveyLinked: survey.stage === "design_handed_off" ? "finished" : "open" } : {}) });
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    } finally {
      client.release();
    }
  });
  r.post("/:id/versions/:versionId/external-approval", async (req, res) => {
    const id = parse(z.uuid(), req.params.id),
      versionId = parse(z.uuid(), req.params.versionId);
    await own(req, id);
    const evidence = parse(externalEvidenceSchema, req.body);
    if (evidence.channel !== "WhatsApp" || !evidence.evidenceIds.length)
      throw new HttpError(400, "Attach Management instruction screenshots.");
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      const p = (
        await c.query("SELECT * FROM cni_proposals WHERE id=$1 FOR UPDATE", [
          id,
        ])
      ).rows[0];
      if (!p) throw new HttpError(404, "Proposal not found.");
      await requireUnarchivedQuotation(c,id);
      const v = (
        await c.query(
          "SELECT * FROM cni_proposal_versions WHERE proposal_id=$1 ORDER BY version DESC LIMIT 1",
          [id],
        )
      ).rows[0];
      if (v?.id !== versionId)
        throw new HttpError(409, "Approve only the latest saved version.");
      if (v.snapshot.pricing?.belowMinimumPrice) throw new HttpError(422, CNI_BELOW_MINIMUM_MESSAGE);
      await validateExternal(
        c,
        req.authSession!.user.id,
        p.created_by,
        evidence,
      );
      const action = (
        await c.query(
          "SELECT action FROM cni_proposal_actions WHERE version_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1",
          [versionId],
        )
      ).rows[0];
      if (action?.action !== "Approval requested")
        throw new HttpError(409, "This version already has a decision.");
      const approvalId = randomUUID();
      await c.query(
        "INSERT INTO cni_external_approvals(id,version_id,evidence,recorded_by) VALUES($1,$2,$3,$4)",
        [approvalId, versionId, evidence, req.authSession!.user.id],
      );
      for (const upload of evidence.evidenceIds)
        await c.query(
          "INSERT INTO cni_external_approval_files(approval_id,upload_id) VALUES($1,$2)",
          [approvalId, upload],
        );
      await c.query(
        "INSERT INTO cni_proposal_actions(id,version_id,action,remarks,created_by) VALUES($1,$2,'Approved',$3,$4)",
        [
          randomUUID(),
          versionId,
          `Management instruction recorded: ${evidence.approver}. ${evidence.comments}`,
          req.authSession!.user.id,
        ],
      );
      await c.query("INSERT INTO audit_log(user_id,action) VALUES($1,$2)", [
        req.authSession!.user.id,
        "approval.cni.external-chat.recorded:" + versionId,
      ]);
      await c.query("COMMIT");
      res.status(201).json({ ok: true });
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  });
  r.get("/:id/financial-review", managementOnly, async (req, res) => {
    const id = parse(z.uuid(), req.params.id);
    const row = await pool.query(
      "SELECT id,snapshot,internal_cost_snapshot FROM cni_proposal_versions WHERE proposal_id=$1 ORDER BY version DESC LIMIT 1",
      [id],
    );
    if (!row.rowCount) throw new HttpError(404, "Proposal not found.");
    if (
      req.query.versionId &&
      parse(z.uuid(), req.query.versionId) !== row.rows[0].id
    )
      throw new HttpError(409, "Proposal changed. Reload the review.");
    res.json(
      reviewCni(
        row.rows[0].snapshot.pricing,
        row.rows[0].internal_cost_snapshot,
      ),
    );
  });
  r.post("/:id/financial-preview", managementOnly, async (req, res) => {
    const id = parse(z.uuid(), req.params.id);
    const adjustment = parse(
      z.union([
        z
          .object({
            versionId: z.uuid().optional(),
            discount: z.string().regex(/^\d{1,14}(\.\d{1,2})?$/),
          })
          .strict(),
        z
          .object({
            versionId: z.uuid().optional(),
            targetMarkup: z.string().regex(/^\d{1,3}(\.\d{1,2})?$/),
          })
          .strict(),
      ]),
      req.body,
    );
    const row = await pool.query(
      "SELECT id,snapshot,internal_cost_snapshot FROM cni_proposal_versions WHERE proposal_id=$1 ORDER BY version DESC LIMIT 1",
      [id],
    );
    if (!row.rowCount) throw new HttpError(404, "Proposal not found.");
    if (adjustment.versionId && adjustment.versionId !== row.rows[0].id)
      throw new HttpError(409, "Proposal changed. Reload the review.");
    try {
      res.json(
        reviewCni(
          row.rows[0].snapshot.pricing,
          row.rows[0].internal_cost_snapshot,
          adjustment,
        ),
      );
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
  });
  r.post("/:id/review", managementOnly, async (req, res) => {
    const id = parse(z.uuid(), req.params.id);
    const v = parse(
      z
        .object({
          versionId: z.uuid(),
          action: z.enum(["Approved", "Revision requested"]),
          remarks: z.string().trim().max(2000),
          recommendedDiscount: z
            .string()
            .regex(/^\d{1,14}(\.\d{1,2})?$/)
            .optional(),
        })
        .strict(),
      req.body,
    );
    if (v.action === "Revision requested" && !v.remarks)
      throw new HttpError(400, "Enter revision instructions.");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT id FROM cni_proposals WHERE id=$1 FOR UPDATE",
        [id],
      );
      await requireUnarchivedQuotation(client,id);
      const latest = await client.query(
        "SELECT * FROM cni_proposal_versions WHERE proposal_id=$1 ORDER BY version DESC LIMIT 1",
        [id],
      );
      if (latest.rows[0]?.id !== v.versionId)
        throw new HttpError(409, "Only the latest proposal can be reviewed.");
      const action = await client.query(
        "SELECT action FROM cni_proposal_actions WHERE version_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1",
        [v.versionId],
      );
      if (action.rows[0]?.action !== "Approval requested")
        throw new HttpError(
          409,
          "This proposal is not awaiting quotation approval.",
        );
      const instructions =
        v.recommendedDiscount === undefined
          ? {}
          : {
              recommendedDiscount: reviewCni(
                latest.rows[0].snapshot.pricing,
                latest.rows[0].internal_cost_snapshot,
                { discount: v.recommendedDiscount },
              ).recommendedDiscount,
            };
      if (
        v.action === "Approved" &&
        v.recommendedDiscount !== undefined &&
        v.recommendedDiscount !== latest.rows[0].snapshot.pricing.discount
      ) {
        if (latest.rows[0].snapshot.customerDocument)
          throw new HttpError(422, "This quotation was edited or attached by Coordination. Return it with the price you want, so the customer's document changes too.");
        const prior = latest.rows[0],
          snapshot = {
            ...prior.snapshot,
            pdfTemplate: "PHOTON-APPROVED-1",
            pricing: priceCni({
              saleType:prior.snapshot.pricing.saleType,cashGstTreatment:prior.snapshot.pricing.cashGstTreatment,
              quantity: prior.snapshot.pricing.quantity,
              presentation: prior.snapshot.pricing.presentation,
              includeDiscountInSellingPrice: prior.snapshot.pricing.includeDiscountInSellingPrice,
              addManagementDiscount: prior.snapshot.pricing.addManagementDiscount,
              breakup: prior.snapshot.pricing.breakup,
              taxRate: prior.snapshot.pricing.taxRate,
              discount: v.recommendedDiscount,
            }, savedCniPrice(prior.snapshot.pricing)),
          };
        const nextId = randomUUID(),
          version = prior.version + 1,
          number = isShortReference(prior.number)
            ? versionReference(prior.number, version)
            : prior.number.startsWith("CPZ-")
            ? revisedReference(prior.number, version)
            : prior.number.replace(/-V\d+$/, `-V${version}`);
        await client.query(
          "INSERT INTO cni_proposal_actions(id,version_id,action,remarks,instructions,created_by) VALUES($1,$2,'Revision requested',$3,$4,$5)",
          [
            randomUUID(),
            v.versionId,
            "Management created adjusted quotation",
            instructions,
            req.authSession!.user.id,
          ],
        );
        await client.query(
          "INSERT INTO cni_proposal_versions(id,proposal_id,version,number,snapshot,internal_cost_snapshot,created_by) VALUES($1,$2,$3,$4,$5,$6,$7)",
          [
            nextId,
            id,
            version,
            number,
            snapshot,
            prior.internal_cost_snapshot,
            req.authSession!.user.id,
          ],
        );
        await client.query(
          "INSERT INTO cni_proposal_actions(id,version_id,action,remarks,instructions,created_by) VALUES($1,$2,'Approved',$3,$4,$5)",
          [
            randomUUID(),
            nextId,
            v.remarks,
            instructions,
            req.authSession!.user.id,
          ],
        );
        await client.query(
          "INSERT INTO audit_log(user_id,action) VALUES($1,$2)",
          [
            req.authSession!.user.id,
            `C&I ${number}: Management created and approved adjusted quotation`,
          ],
        );
        await client.query("COMMIT");
        res.json({ ok: true, versionId: nextId });
        return;
      }
      await client.query(
        "INSERT INTO cni_proposal_actions(id,version_id,action,remarks,instructions,created_by) VALUES($1,$2,$3,$4,$5,$6)",
        [
          randomUUID(),
          v.versionId,
          v.action,
          v.remarks,
          instructions,
          req.authSession!.user.id,
        ],
      );
      await client.query(
        "INSERT INTO audit_log(user_id,action) VALUES($1,$2)",
        [req.authSession!.user.id, `C&I ${latest.rows[0].number}: ${v.action}`],
      );
      await client.query("COMMIT");
      res.json({ ok: true });
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    } finally {
      client.release();
    }
  });
  r.get("/:id/versions/:versionId/proposal.pdf", async (req, res) => {
    const id = parse(z.uuid(), req.params.id),
      versionId = parse(z.uuid(), req.params.versionId);
    await own(req, id);
    const row = await pool.query(
      "SELECT * FROM cni_proposal_versions WHERE id=$1 AND proposal_id=$2",
      [versionId, id],
    );
    if (!row.rowCount) throw new HttpError(404, "Proposal not found.");
    const action = await pool.query(
      "SELECT action FROM cni_proposal_actions WHERE version_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1",
      [versionId],
    );
    const s = row.rows[0].snapshot;
    const draft = action.rows[0]?.action !== "Approved";
    res
      .type("application/pdf")
      .set(
        "Content-Disposition",
        `inline; filename="${row.rows[0].number}${draft ? "-DRAFT" : ""}.pdf"`,
      )
      .send(await cniQuotationPdf(pool, s, row.rows[0].number, draft));
  });
  return r;
}
