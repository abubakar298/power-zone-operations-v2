import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { Decimal } from "decimal.js";
import { jsPDF } from "jspdf";
import { testDatabase } from "./database.js";
import { createApp } from "../server/app.js";
import { readConfig } from "../server/config.js";
import { MastersRepository } from "../server/masters/repository.js";
import { surveySchema } from "../server/boq/schema.js";
import { hashPassword } from "../server/auth/crypto.js";
import { CoordinatorRepository } from "../server/coordinator/repository.js";
import { OrdersRepository } from "../server/orders/repository.js";
import { orderSchema } from "../server/orders/schema.js";
import { quotationDisplayRows } from "../server/commercial/quotation-rows.js";
import { quotationPayable } from "../shared/quotation-payable.js";
import { documentDiscount } from "../server/documents/document-discount.js";
import { customerView, discountForTotal, documentProblem, documentTotals, editableRows, type EditedDocument } from "../server/commercial/customer-document.js";

/** An edited or attached quotation is the customer's paper; the prices, approval and IPO follow it (31 December 2026). */
const row = (description: string, amount: string | undefined, more: object = {}) => ({ description, unit: "No", qty: "1", amount, taxRate: "18" as const, ...more });
const edited = (rows: any[], more: object = {}): EditedDocument => ({ kind: "edited", showPrices: true, rows, ...more });

test("totals follow the rows: clubbed rows, both GST rates, discount and a typed final total", () => {
  const rows = [row("Solar panels", "1000.00", { taxRate: "10" }), row("Inverter", "2000.00"), row("Battery", undefined, { together: true })];
  assert.deepEqual(documentTotals(edited(rows), true), { total: "3460.00", gst: "460.00", footer: [
    { label: "Subtotal Before Tax", amount: "3000.00" }, { label: "SOLAR PANEL SALES TAX @10%", amount: "100.00" },
    { label: "SALES TAX ON OTHER ITEMS @18%", amount: "360.00" }, { label: "Net Total", amount: "3460.00" }] });
  assert.equal(documentTotals(edited(rows, { discount: "100" }), true).total, "3342.00");
  assert.deepEqual(documentTotals(edited(rows), false), { total: "3000.00", footer: [{ label: "Total", amount: "3000.00" }] });
  const discount = discountForTotal(edited(rows), true, "3400");
  assert.equal(new Decimal(documentTotals(edited(rows, { discount }), true).total).sub(3400).abs().lte("0.02"), true);
  assert.equal(documentTotals(edited(rows, { discount, finalTotal: "3400" }), true).total, "3400.00");
  assert.throws(() => documentTotals(edited(rows, { finalTotal: "3300" }), true), /does not match/);
  assert.throws(() => discountForTotal(edited(rows), true, "9000"), /Raise the price/);
  assert.match(documentProblem(edited([row("A", undefined)]))!, /price for row 1/);
  assert.match(documentProblem(edited([row("A", "1", { together: true })]))!, /first row/);
});
test("the paper keeps the typed unit and shows one price for clubbed rows", () => {
  const document = { ...edited([row("Installation, Testing", "10.00", { unit: "LS", qty: "3" }), row("Delivery", undefined, { together: true })]), total: "10.00", footer: [], standardTotal: "10.00" };
  const view: any = customerView({ customerDocument: document, lines: [], customerScopeVersion: 1, discountAuthorization: {} } as any);
  const printed = quotationDisplayRows(view.lines);
  assert.deepEqual([printed[0].unit, printed[0].qty, printed[0].span, printed[1].amount], ["LS", "3", 2, undefined]);
  assert.equal("discountAuthorization" in view, false);
  const hidden: any = customerView({ customerDocument: { ...document, showPrices: false } } as any);
  assert.equal(hidden.presentation, "No Breakup");
  assert.equal(hidden.lines.some((line: any) => line.amount !== undefined), false);
});

const origin = "http://localhost:3000";
let db: Awaited<ReturnType<typeof testDatabase>>, app: ReturnType<typeof createApp>, cookie: string, csrf: string, adminId: string, boqId: string, otherId: string;
const call = async (path: string, body: object, status = 200) => {
  const response = await request(app).post(path).set("Origin", origin).set("Cookie", cookie).set("X-CSRF-Token", csrf).send(body);
  assert.ok(status < 300 ? response.status < 300 : response.status === status, `${path}: ${response.status} ${response.body?.message}`);
  return response;
};
before(async () => {
  db = await testDatabase();
  app = createApp(db.pool, readConfig({ NODE_ENV: "test", APP_ORIGIN: origin, DATABASE_URL: db.url, ADMIN_SETUP_TOKEN: "customer-document-isolated-token-1234567" }));
  const login = { email: "customer-document@example.test", password: "commercial-test-passphrase-123" };
  await request(app).post("/api/auth/setup").set("Origin", origin).send({ ...login, displayName: "Document Admin", setupToken: "customer-document-isolated-token-1234567" }).expect(201);
  const session = await request(app).post("/api/auth/login").set("Origin", origin).send(login).expect(200);
  cookie = session.headers["set-cookie"][0].split(";")[0]; csrf = session.body.csrfToken; adminId = session.body.user.id;
  otherId = randomUUID();
  await db.pool.query("INSERT INTO users(id,email,display_name,password_hash,role) VALUES($1,$2,$3,$4,'Coordinator')", [otherId, "document-coordinator@example.test", "Coordinator", await hashPassword("employee-test-passphrase-123")]);
  const m = await new MastersRepository(db.pool).list();
  const brand = (category: string, name: string) => m.brands.find((b) => b.category === category && b.name === name)!.id;
  const s = surveySchema.parse({
    customerId: 3, siteName: "Customer document site", siteCode: "0777", location: "Lahore", panelQty: 60, panelWattage: "645", structure: "Elevated",
    dcMetres: "360", acInverter16: "15", acInverter25: "0", acPanel16: "0", acPanel25: "20", earth25: "20", earth6: "90", earth10: "90",
    inverter: "2×15 kW", batteryKwh: 40, smartMeter: true, genset: true,
    brands: { solar: brand("Solar Panel", "Any of the Above"), inverter: brand("Inverter", "Chint Power"), battery: brand("Battery & BMS", "Chint Power"), cable: brand("Cable", "Newage Cables"), switchgear: brand("Switchgear", "CHINT") },
    preparedBy: "Document Admin",
  });
  const draft = (await call("/api/boqs/drafts", { version: 0, inputs: s }, 201)).body, preview = (await call("/api/boqs/preview", s)).body;
  const review = (await call("/api/boqs/reviews", { draftId: draft.id, version: draft.version, fingerprint: preview.fingerprint }, 201)).body;
  boqId = (await call(`/api/boqs/reviews/${review.id}/decision`, { outcome: "Approved", comments: "" })).body.saved.id;
});
after(async () => { await db?.close(); });

const details = { quotedDate: "2026-12-31", validity: "7 Days", proposedBy: "Atif Hameed" };
const pricing = (more: object = {}) => ({ boqRevisionId: boqId, presentation: "Full Breakup", taxMode: "Show Sales Tax Separately", preparedBy: "Atif Hameed", ...more });
/** The portal's quotation as an editable document, as the screen builds it. */
async function start(taxMode = "Show Sales Tax Separately") {
  const quote = (await call("/api/commercial/quotations/preview", { ...details, ...(await revision()), pricingId: randomUUID(), previewPricing: pricing({ taxMode, ...(await revision()) }) })).body.snapshot;
  const rows = editableRows(quotationDisplayRows(quote.lines), (group) => (group === "solar" ? "10" : "18"));
  return { quote, rows };
}
async function revision(): Promise<{ revisionRequestId?: string }> {
  const latest = (await db.pool.query("SELECT id FROM quotation_versions WHERE boq_revision_id=$1 ORDER BY version DESC LIMIT 1", [boqId])).rows[0];
  if (!latest) return {};
  const open = (await db.pool.query("SELECT r.id FROM quotation_revision_requests_current r WHERE r.source_quotation_id=$1", [latest.id])).rows[0];
  return { revisionRequestId: open?.id ?? (await call("/api/commercial/revision-requests", { sourceQuotationId: latest.id, origin: "Internal management", costingChange: false, reason: "Customer document", requestedBy: "Atif", requestKey: randomUUID() }, 201)).body.id };
}
async function save(document: any, taxMode = "Show Sales Tax Separately") {
  const totals = documentTotals(document, taxMode === "Show Sales Tax Separately"), link = await revision();
  const input = pricing({ taxMode, documentTotal: totals.total, documentTax: totals.gst, ...link });
  const priced = (await call("/api/commercial/pricing/preview", input)).body;
  const price = (await call("/api/commercial/pricing", { ...input, fingerprint: priced.fingerprint, requestKey: randomUUID() }, 201)).body;
  const body = { ...details, ...link, pricingId: price.id, document, acknowledgePriceChange: true };
  const preview = (await call("/api/commercial/quotations/preview", body)).body;
  const saved = (await call("/api/commercial/quotations", { ...body, fingerprint: preview.fingerprint, requestKey: randomUUID() }, 201)).body;
  return { totals, pricing: price.snapshot, quotation: (await request(app).get(`/api/commercial/quotations/${saved.id}`).set("Cookie", cookie).expect(200)).body };
}
/** Management approves, then Confirm Sale builds the IPO. */
const order = async (quotationId: string) => {
  const events = new CoordinatorRepository(db.pool);
  if (!(await db.pool.query("SELECT 1 FROM coordination_events WHERE quotation_id=$1", [quotationId])).rowCount) await events.event(adminId, quotationId, "Submitted", "");
  await events.event(adminId, quotationId, "Approved", "", undefined, true);
  return new OrdersRepository(db.pool).preview(adminId, orderSchema.parse({ quotationId, evidenceType: "Written approval", evidenceNotes: "Customer document test", orderDate: "2026-12-31", invoiceCompany: "PZES (PVT Ltd)", salesPerson: "Atif Hameed", customerAccepted: true }));
};
const pdf = (id: string) => request(app).get(`/api/commercial/quotations/${id}/quotation.pdf`).set("Cookie", cookie).buffer(true).parse((res, done) => { const parts: Buffer[] = []; res.on("data", (d: Buffer) => parts.push(d)); res.on("end", () => done(null, Buffer.concat(parts))); }).expect(200);

test("an unchanged edit keeps the portal's total and still goes to Management", async () => {
  const { quote, rows } = await start();
  const discount = quote.footer.find((r: any) => r.label === "Special Discount")?.amount;
  const solar = rows.filter((r) => r.taxRate === "10").reduce((s, r) => s.add(r.amount ?? 0), new Decimal(0));
  const offSolar = solar.sub(new Decimal(quote.footer.find((r: any) => /10%/.test(r.label)).amount).div("0.1"));
  const { totals, quotation, pricing: priced } = await save(edited(rows, { discount, discountSolarShare: offSolar.div(discount).toFixed(20) }));
  assert.ok(new Decimal(totals.total).sub(quotationPayable(quote)!).abs().lte("0.05"), `${totals.total} ${quotationPayable(quote)}`);
  assert.equal(quotationPayable(quotation.snapshot), totals.total);
  assert.equal(priced.documentEdits, true);
  // The Coordinator cannot approve it alone, although the discount is within the pre-approved allowance.
  const own = randomUUID();
  await db.pool.query("INSERT INTO quotation_versions(id,pricing_id,boq_revision_id,version,number,snapshot,fingerprint,request_key,created_by) SELECT $1,pricing_id,boq_revision_id,version+100,number||'-OWN',snapshot-'revision',fingerprint,$2,$3 FROM quotation_versions WHERE id=$4", [own, randomUUID(), otherId, quotation.id]);
  await assert.rejects(new CoordinatorRepository(db.pool).event(otherId, own, "Approved", ""), /management access/);
});
test("a higher and a lower price reach the IPO exactly, with the GST of the paper", async () => {
  const { rows } = await start();
  const change = (factor: string) => edited(rows.map((r) => (r.amount ? { ...r, amount: new Decimal(r.amount).mul(factor).toFixed(0) } : r)));
  const cheaperPanels = edited(rows.map((r) => (r.taxRate === "10" && r.amount ? { ...r, amount: new Decimal(r.amount).mul("0.7").toFixed(0) } : r)));
  for (const document of [change("1.137"), cheaperPanels, change("0.55")]) {
    const { totals, quotation, pricing: priced } = await save(document);
    assert.equal(priced.netTotal, totals.total);
    const ipo: any = (await order(quotation.id)).snapshot;
    assert.equal(ipo.allocation.total, totals.total);
    assert.equal(ipo.peachtree.ipoPayable, totals.total);
    assert.ok(new Decimal(ipo.allocation.tax).sub(totals.gst!).abs().lte(1), `${ipo.allocation.tax} ${totals.gst}`);
    const standard = new Decimal(priced.documentPrice.standardTotal);
    assert.equal(documentDiscount(quotation.snapshot)!.discountAmount, Decimal.max(0, standard.sub(totals.total)).toFixed(2));
  }
});
test("Tax Included rows and a revision of an edited quotation work", async () => {
  const { rows } = await start("Tax Included");
  const { totals, quotation } = await save(edited(rows.map((r, i) => (i ? { ...r, amount: undefined, together: true } : { ...r, amount: "9000000" })), { showPrices: false }), "Tax Included");
  assert.equal(totals.total, "9000000.00");
  assert.equal((await order(quotation.id)).snapshot.allocation.total, "9000000.00");
  const copy = (await request(app).get(`/api/commercial/quotations/${quotation.id}/copy`).set("Cookie", cookie).expect(200)).body;
  const again = (await call("/api/commercial/quotations/preview", { ...copy, ...(await revision()) })).body.snapshot;
  assert.deepEqual(again.customerDocument, quotation.snapshot.customerDocument);
  await call("/api/commercial/quotations/preview", { ...copy, document: undefined, ...(await revision()) }, 409);
  await call("/api/commercial/quotations/preview", { ...copy, document: { ...copy.document, rows: copy.document.rows.map((r: any, i: number) => (i ? r : { ...r, amount: "1" })) }, ...(await revision()) }, 409);
});
test("an attached PDF is the quotation itself, byte for byte, and only its owner can attach it", async () => {
  const paper = new jsPDF(); paper.text("Atif's own quotation. Total 8,500,000", 20, 20);
  const bytes = Buffer.from(paper.output("arraybuffer"));
  const file = (await call("/api/survey-uploads", { filename: "My quotation.pdf", mime: "application/pdf", base64: bytes.toString("base64") }, 201)).body;
  const { quotation, pricing: priced } = await save({ kind: "attached", uploadId: file.id, filename: "ignored.pdf", total: "8500000" });
  assert.deepEqual((await pdf(quotation.id)).body, bytes);
  assert.equal(quotation.snapshot.customerDocument.filename, "My quotation.pdf");
  assert.equal(quotation.snapshot.customerDocument.total, "8500000.00");
  assert.equal(priced.netTotal, "8500000.00");
  await new CoordinatorRepository(db.pool).event(adminId, quotation.id, "Submitted", "");
  assert.match((await call(`/api/commercial/quotations/${quotation.id}/management-final`, { discount: "1000", notes: "" }, 422)).body.message, /edited or attached/);
  assert.equal((await order(quotation.id)).snapshot.allocation.total, "8500000.00");
  const text = (await call("/api/survey-uploads", { filename: "note.txt", mime: "text/plain", base64: Buffer.from("x").toString("base64") }, 201)).body;
  const input = pricing({ documentTotal: "8500000", ...(await revision()) });
  await call("/api/commercial/quotations/preview", { ...details, ...(await revision()), pricingId: randomUUID(), previewPricing: input, document: { kind: "attached", uploadId: text.id, filename: "note.txt", total: "8500000" } }, 422);
  // A GST that cannot belong to the total is refused with the reason.
  const wrong = await call("/api/commercial/pricing/preview", pricing({ documentTotal: "8500000", documentTax: "5000000", ...(await revision()) }), 422);
  assert.match(wrong.body.message, /GST does not match/);
});
test("C&I: the cabinet price follows an edited or attached quotation", async () => {
  const cni = { customerId: 3, siteName: "C&I site", siteCode: "CNI1", quantity: 3, presentation: "Separate", additionalItems: [{ description: "Cable", qty: "10", unit: "m", unitPrice: "1000", taxRate: "18" }] };
  for (const amount of ["45000001", "40000000", "30000000"]) {
    const document = edited([row("CHINT cabinet", amount, { qty: "3" }), row("Cable", undefined, { together: true })]);
    const totals = documentTotals(document, true);
    const saved = (await call("/api/cni", { ...cni, siteCode: `CNI-${randomUUID().slice(0, 6)}`, document }, 201)).body, { pricing: priced, additionalItems } = saved.snapshot;
    assert.equal(new Decimal(priced.payable).add(additionalItems[0].payable).toFixed(2), totals.total);
    assert.equal(priced.belowMinimumPrice === true, new Decimal(priced.payable).lt(46500000));
    const file = await request(app).get(`/api/cni/${saved.id}/versions/${saved.versionId}/proposal.pdf`).set("Cookie", cookie).expect(200);
    assert.match(file.headers["content-type"], /pdf/);
    await call(`/api/cni/${saved.id}/review`, { versionId: saved.versionId, action: "Approved", remarks: "", recommendedDiscount: "5" }, 422);
  }
  await call("/api/cni", { ...cni, document: edited([row("Cabinet", "100")]) }, 400);
});
