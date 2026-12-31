import { createHash } from "node:crypto";
import { Decimal } from "decimal.js";
import type { Pool, PoolClient } from "pg";
import { withStoredContent } from "../documents/stored-content.js";
import { HttpError } from "../http/errors.js";
import { cniReferenceTerms } from "./cni-assets.js";
import { buildCniPdf } from "./cni-report.js";
import { customerView, documentProblem, documentTotals, type CustomerDocumentInput, type DocumentTotals, type SavedCustomerDocument } from "./customer-document.js";
import { buildQuotationPdf } from "./report.js";

type Db = Pool | PoolClient;

/** Checks the paper and works out its totals. An attached file must be a PDF this account uploaded (Management may
 * keep another person's file on a revision). */
export async function readCustomerDocument(c: Db, actor: string, document: CustomerDocumentInput, separate: boolean): Promise<CustomerDocumentInput & DocumentTotals & { sha256?: string }> {
  const problem = documentProblem(document);
  if (problem) throw new HttpError(422, problem);
  let totals: DocumentTotals;
  try { totals = documentTotals(document, separate); } catch (error) { throw new HttpError(422, (error as Error).message); }
  if (new Decimal(totals.total).lte(0)) throw new HttpError(422, "The quotation total must be more than zero.");
  if (document.kind === "edited") return { ...document, ...totals };
  const file = (await c.query(
    "SELECT f.id,f.filename,f.sha256 FROM survey_uploads f JOIN users u ON u.id=$2 WHERE f.id=$1 AND f.mime='application/pdf' AND (f.owner_id=$2 OR u.role IN('Admin','Management'))",
    [document.uploadId, actor],
  )).rows[0];
  if (!file) throw new HttpError(422, "Attach the quotation as a PDF file uploaded from your own account.");
  return { ...document, filename: file.filename, sha256: file.sha256, ...totals };
}

async function attachedPdf(c: Db, document: SavedCustomerDocument & { kind: "attached" }): Promise<Buffer> {
  const file = (await c.query("SELECT id,content,sha256 FROM survey_uploads WHERE id=$1", [document.uploadId])).rows[0];
  if (!file) throw new HttpError(404, "The attached quotation file is not available.");
  await withStoredContent(c, "survey_uploads", file, { id: file.id });
  if (createHash("sha256").update(file.content).digest("hex") !== document.sha256)
    throw new HttpError(409, "The attached quotation file does not match the saved quotation.");
  return file.content;
}

/** The PDF the customer gets: the attached file itself, the edited rows on our paper, or the portal's quotation. */
export async function quotationPdf(c: Db, snapshot: any, number?: string): Promise<Buffer> {
  if (snapshot.customerDocument?.kind === "attached") return attachedPdf(c, snapshot.customerDocument);
  return buildQuotationPdf(customerView(snapshot), number);
}

/** C&I terms for the standard quotation paper: one numbered term for each section of the C&I terms. */
function cniTerms() {
  const [notes, ...sections] = cniReferenceTerms.replace(/Security Level: Confidential/g, "").split(/\n(?=\d\. )/);
  const flow = (text: string) => text.replace(/\n(?![A-H]\. )/g, " ").replace(/\s+$/gm, "").trim();
  return { notes: [flow(notes.replace(/^Notes:\s*/, "").replace(/^1-\s*/, ""))], terms: sections.map((section) => flow(section.replace(/^\d\. /, ""))) };
}

/** C&I: an edited quotation prints on the standard quotation paper; everything else keeps the C&I proposal. */
export async function cniQuotationPdf(c: Db, snapshot: any, number: string, draft: boolean): Promise<Buffer> {
  const document: SavedCustomerDocument | undefined = snapshot.customerDocument;
  if (document?.kind === "attached") return attachedPdf(c, document);
  if (document?.kind !== "edited") return buildCniPdf(snapshot, number, draft);
  const customer = snapshot.customer;
  return buildQuotationPdf(customerView({
    ...cniTerms(), customerDocument: document, lines: [], footer: [], presentation: "Full Breakup",
    customer: { name: customer.name, contactPerson: customer.contact_person ?? "", phone: customer.phone ?? "" },
    input: { quotedDate: String(snapshot.issuedDate).slice(0, 10), proposedBy: snapshot.preparedBy, validity: `${snapshot.validityDays} Days` },
    siteName: snapshot.siteName, siteCode: snapshot.siteCode ?? "", solutionId: "C&I BESS", boqNumber: "N/A",
    subject: "Quotation for Commercial and Industrial Battery Energy Storage System (BESS).",
  } as any), draft ? `${number} - DRAFT` : number);
}
