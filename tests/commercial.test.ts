import {quotationDisplayRows} from '../server/commercial/quotation-rows.js';
import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFile, mkdir } from "node:fs/promises";
import request from "supertest";
import { testDatabase } from "./database.js";
import { createApp } from "../server/app.js";
import { readConfig } from "../server/config.js";
import { MastersRepository } from "../server/masters/repository.js";
import { surveySchema } from "../server/boq/schema.js";
import {
  price,
  quote,
  NOTES,
  AFTER_SALE_SERVICE_NOTE,
  TERMS,
  cableExcessNote,
  discountedSellingReview,
} from "../server/commercial/engine.js";
import { pricingSchema, quotationSchema } from "../server/commercial/schema.js";
import { buildQuotationPdf } from "../server/commercial/report.js";
import { hashPassword } from "../server/auth/crypto.js";
import { revisedReference } from "../server/documents/references.js";
import { Decimal } from "decimal.js";
import { buildIpoPdf } from "../server/orders/report.js";
import { fingerprint } from "../server/boq/repository.js";
let db: Awaited<ReturnType<typeof testDatabase>>,
  app: ReturnType<typeof createApp>,
  cookie: string,
  csrf: string,
  adminId: string,
  employeeCookie: string,
  employeeCsrf: string,
  boq: any,
  pricing: any,
  issued: any;
const origin = "http://localhost:3000";
const inputs = () =>
  pricingSchema.parse({
    boqRevisionId: boq.id,
    presentation: "No Breakup",
    taxMode: "Show Sales Tax Separately",
    markups: {
      solar: "20",
      structure: "20",
      bess: "15",
      earthing: "20",
      balance: "20",
      rest: "20",
    },
    discount: "0",
    preparedBy: "Abu Bakar",
  });
function post(path: string, body: object, employee = false) {
  return request(app)
    .post("/api/commercial" + path)
    .set("Origin", origin)
    .set("Cookie", employee ? employeeCookie : cookie)
    .set("X-CSRF-Token", employee ? employeeCsrf : csrf)
    .send(body);
}
function get(path: string, employee = false) {
  return request(app)
    .get("/api/commercial" + path)
    .set("Cookie", employee ? employeeCookie : cookie);
}
async function commercialRevision(sourceId: string) {
  return (
    await post("/revision-requests", {
      sourceQuotationId: sourceId,
      origin: "Internal management",
      costingChange: false,
      reason: "Update commercial details",
      requestedBy: "Abu Bakar",
      requestKey: randomUUID(),
    }).expect(201)
  ).body.id as string;
}
before(async () => {
  db = await testDatabase();
  app = createApp(
    db.pool,
    readConfig({
      NODE_ENV: "test",
      APP_ORIGIN: origin,
      DATABASE_URL: db.url,
      ADMIN_SETUP_TOKEN: "commercial-isolated-setup-token-12345678",
    }),
  );
  await request(app)
    .post("/api/auth/setup")
    .set("Origin", origin)
    .send({
      email: "commercial@example.test",
      displayName: "Commercial Admin",
      password: "commercial-test-passphrase-123",
      setupToken: "commercial-isolated-setup-token-12345678",
    })
    .expect(201);
  const login = await request(app)
    .post("/api/auth/login")
    .set("Origin", origin)
    .send({
      email: "commercial@example.test",
      password: "commercial-test-passphrase-123",
    })
    .expect(200);
  cookie = login.headers["set-cookie"][0].split(";")[0];
  csrf = login.body.csrfToken;
  adminId = login.body.user.id;
  await db.pool.query("INSERT INTO restricted_cost_access(user_id,granted_reason) VALUES($1,'Isolated Director fixture')",[adminId]);
  const employeeId = randomUUID();
  await db.pool.query(
    "INSERT INTO users(id,email,display_name,password_hash,role) VALUES($1,$2,$3,$4,$5)",
    [
      employeeId,
      "commercial-employee@example.test",
      "Employee",
      await hashPassword("employee-test-passphrase-123"),
      "Employee",
    ],
  );
  const el = await request(app)
    .post("/api/auth/login")
    .set("Origin", origin)
    .send({
      email: "commercial-employee@example.test",
      password: "employee-test-passphrase-123",
    })
    .expect(200);
  employeeCookie = el.headers["set-cookie"][0].split(";")[0];
  employeeCsrf = el.body.csrfToken;
  const m = await new MastersRepository(db.pool).list();
  const brand = (category: string, name: string) =>
      m.brands.find((b) => b.category === category && b.name === name)!.id;
  const s = surveySchema.parse({
    customerId: 3,
    siteName: "Commercial reference 5850",
    siteCode: "05850",
    location: "Lahore",
    panelQty: 60,
    panelWattage: "645",
    structure: "Elevated",
    dcMetres: "360",
    acInverter16: "15",
    acInverter25: "0",
    acPanel16: "0",
    acPanel25: "20",
    earth25: "20",
    earth6: "90",
    earth10: "90",
    inverter: "2×15 kW",
    batteryKwh: 40,
    smartMeter: true,
    genset: true,
    brands: {
      solar: brand("Solar Panel", "Any of the Above"),
      inverter: brand("Inverter", "Chint Power"),
      battery: brand("Battery & BMS", "Chint Power"),
      cable: brand("Cable", "Newage Cables"),
      switchgear: brand("Switchgear", "CHINT"),
    },
    preparedBy: "Abu Bakar",
  });
  const bp = (path: string, body: object) =>
    request(app)
      .post("/api/boqs" + path)
      .set("Origin", origin)
      .set("Cookie", cookie)
      .set("X-CSRF-Token", csrf)
      .send(body);
  const d = (await bp("/drafts", { version: 0, inputs: s })).body,
    p = (await bp("/preview", s)).body,
    r = (
      await bp("/reviews", {
        draftId: d.id,
        version: d.version,
        fingerprint: p.fingerprint,
      })
    ).body;
  boq = (
    await bp(`/reviews/${r.id}/decision`, {
      outcome: "Approved",
      comments: "",
    }).expect(200)
  ).body.saved;
});
after(async () => {
  await db?.close();
});
test("approved-profile commercial case reconciles, markup is on cost, and discount follows tax", () => {
  const p = price(boq.snapshot, boq.number, inputs());
  assert.equal(p.rows[0].beforeTax, "1811160");
  assert.equal(p.solarTax, "181116.00");
  assert.equal(p.subtotal, "7487457.40");
  assert.equal(p.otherTax, "1021733.53");
  assert.equal(p.netTotal, "8690306.93");
  const discounted = price(boq.snapshot, boq.number, {
    ...inputs(),
    discount: "324826.93",
  });
  assert.equal(
    discounted.netTotal,
    p.total,
    "Legacy pricing discount must not affect pricing",
  );
  const quotationInput = {
    pricingId: randomUUID(),
    quotedDate: "2026-10-06",
    validity: "7 Days",
    proposedBy: "Abu Bakar",
    discount: "324826.93",
  };
  const q = quote(p, boq.snapshot, quotationInput);
  assert.equal(q.footer.at(-1)!.amount, "8365480.00");
  assert.throws(
    () => quote(p, boq.snapshot, { ...quotationInput, discount: "999999999" }),
    /discount/,
  );
});
test("all presentations reconcile without duplicated BESS/EPC amounts or internal quotation leaks", async () => {
  for (const presentation of [
    "No Breakup",
    "Basic Breakup",
    "Full Breakup",
  ] as const)
    for (const taxMode of [
      "Tax Included",
      "Show Sales Tax Separately",
    ] as const) {
      const input = {
        ...inputs(),
        presentation,
        taxMode,
        markups: {
          ...inputs().markups,
          bess: presentation === "Basic Breakup" ? "33" : "15",
        },
      };
      const p = price(boq.snapshot, boq.number, input),
        q = quote(
          p,
          boq.snapshot,
          quotationSchema.parse({
            pricingId: randomUUID(),
            quotedDate: "2026-10-06",
            validity: "7 Days",
            proposedBy: "Abu Bakar",
          }),
        );
      assert.deepEqual(q.notes, [cableExcessNote(boq.snapshot), ...NOTES, AFTER_SALE_SERVICE_NOTE]);
      assert.deepEqual(q.terms, TERMS);
      assert(!JSON.stringify(q).includes("approved_specification"));
      assert(!JSON.stringify(q).includes("rateVersion"));
      assert(!/"(?:markup|markups|profit)"\s*:/.test(JSON.stringify(q)));
      if (taxMode === "Tax Included") {
        assert.deepEqual(
          q.footer.map((r) => r.label),
          ["Total", "Special Discount", "Net Total"],
        );
        assert(
          !/GST|sales tax|tax included/i.test(
            JSON.stringify({ lines: q.lines, footer: q.footer }),
          ),
        );
      } else
        assert.deepEqual(
          q.footer.map((r) => r.label),
          [
            "Subtotal Before Tax",
            "SOLAR PANEL SALES TAX @10%",
            "SALES TAX ON OTHER ITEMS @18%",
            "Special Discount",
            "Net Total",
          ],
        );
      if (presentation === "Basic Breakup") {
        const amounts = q.lines.filter((l) => l.amount);
        assert.equal(amounts.length, 5);
        assert.equal(q.lines.find((l) => l.group === "bess")!.span, 3);
        assert.equal(
          amounts.reduce((a, l) => a.add(l.amount!), new Decimal(0)).toFixed(2),
          taxMode === "Tax Included" ? p.total : p.subtotal,
        );
      } else if (presentation === "Full Breakup") {
        const displayed=quotationDisplayRows(q.lines);
        assert(displayed.every(l=>l.amount!==undefined && l.span===1));
        assert.equal(displayed.reduce((v,l)=>v.add(l.amount!),new Decimal(0)).toFixed(2),taxMode === "Tax Included" ? p.total : p.subtotal);
        assert.equal(q.lines.length, 16);
        assert(q.lines.every((l) => l.amount !== undefined && l.span === 1));
        assert.equal(
          q.lines.reduce((a, l) => a.add(l.amount!), new Decimal(0)).toFixed(2),
          taxMode === "Tax Included" ? p.total : p.subtotal,
        );
        assert.equal(
          q.lines.filter((l) => l.description.startsWith("DC Protection"))
            .length,
          1,
        );
        assert.equal(
          q.lines.filter((l) => l.description.startsWith("AC Protection"))
            .length,
          1,
        );
      } else assert(q.lines.every((l) => !l.amount));
      assert(
        q.lines.some((l) =>
          l.description.includes(
            "IP65 Battery Control and Safety Unit for High Voltage Batteries",
          ),
        ),
      );
      const pdf = buildQuotationPdf(q);
      assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
      assert(
        pdf.length < 2_000_000,
        "Branded PDFs must remain practical to preview and share",
      );
      assert.equal(
        (pdf.toString("latin1").match(/\/Type \/Page\b/g) ?? []).length,
        1,
        "Reference quotation should fit on one A4 page",
      );
      await mkdir(".local/quotation-qa", { recursive: true });
      await writeFile(
        `.local/quotation-qa/${presentation.replaceAll(" ", "-")}-${taxMode === "Tax Included" ? "included" : "separate"}.pdf`,
        pdf,
      );
    }
});
test("authentication, fresh role checks, stale previews and duplicate-save protection", async () => {
  await request(app).get("/api/commercial/pricing").expect(401);
  await post("/pricing/preview", inputs(), true).expect(403);
  await get("/pricing", true).expect(403);
  await request(app)
    .post("/api/commercial/pricing/preview")
    .set("Origin", origin)
    .set("Cookie", cookie)
    .send(inputs())
    .expect(403);
  const p = (await post("/pricing/preview", inputs()).expect(200)).body;
  await post("/pricing", {
    ...inputs(),
    discount: "10",
    fingerprint: p.fingerprint,
    requestKey: randomUUID(),
  }).expect(409);
  const requestKey = randomUUID();
  const saved = await Promise.all([
    post("/pricing", { ...inputs(), fingerprint: p.fingerprint, requestKey }),
    post("/pricing", { ...inputs(), fingerprint: p.fingerprint, requestKey }),
  ]);
  assert.deepEqual(
    saved.map((r) => r.status),
    [201, 201],
  );
  pricing = saved[0].body;
  assert.equal(pricing.id, saved[1].body.id);
  assert.equal(pricing.number, `CP-${boq.number}-V1`);
  await db.pool.query("UPDATE users SET role='Employee' WHERE id=$1", [
    adminId,
  ]);
  await post("/pricing/preview", inputs()).expect(403);
  await db.pool.query("UPDATE users SET role='Admin' WHERE id=$1", [adminId]);
  await assert.rejects(
    db.pool.query("UPDATE commercial_pricing_versions SET snapshot='{}'"),
    /immutable/,
  );
});
test("saved quotation versions retain pricing, customer descriptions and PDF after masters/new pricing change", async () => {
  const input = {
    pricingId: pricing.id,
    quotedDate: "2026-10-06",
    validity: "7 Days",
    proposedBy: "Abu Bakar",
  };
  const p = (await post("/quotations/preview", input).expect(200)).body;
  const requestKey = randomUUID();
  const saved = await Promise.all([
    post("/quotations", { ...input, fingerprint: p.fingerprint, requestKey }),
    post("/quotations", { ...input, fingerprint: p.fingerprint, requestKey }),
  ]);
  assert.deepEqual(
    saved.map((r) => r.status),
    [201, 201],
  );
  issued = saved[0].body;
  await post("/quotations/preview", input).expect(409);
  assert.equal(issued.id, saved[1].body.id);
  assert.match(issued.number, /^QT-\d+$/, "a new quotation gets a short running number; its first version has no -R suffix");
  await get(`/quotations/${issued.id}/quotation.pdf`, true).expect(403);
  await get(`/quotations/${issued.id}/copy`, true).expect(403);
  await post(
    "/quotations",
    { ...input, fingerprint: p.fingerprint, requestKey: randomUUID() },
    true,
  ).expect(403);
  await db.pool.query(
    "INSERT INTO rate_versions(key,version,rate,status) VALUES('Solar PV Modules',2,100,'Active')",
  );
  const changed = {
    ...inputs(),
    markups: { ...inputs().markups, balance: "25" },
  };
  const p2 = (await post("/pricing/preview", changed)).body,
    pr2 = (
      await post("/pricing", {
        ...changed,
        fingerprint: p2.fingerprint,
        requestKey: randomUUID(),
      }).expect(201)
    ).body;
  assert.equal(pr2.version, 2);
  assert.equal(pr2.snapshot.cost, boq.snapshot.total);
  const old = (await get(`/quotations/${issued.id}`)).body;
  assert.deepEqual(old.snapshot, issued.snapshot);
  const copy = (await get(`/quotations/${issued.id}/copy`)).body;
  copy.revisionRequestId = await commercialRevision(issued.id);
  const wordingOnly=(await post("/quotations/preview", {
    ...copy,
    descriptions: copy.descriptions.map((d: string, i: number) =>
      i === 0 ? "Updated customer-facing specification wording" : d,
    ),
  }).expect(200)).body;
  assert.equal(wordingOnly.snapshot.lines[0].description,"Updated customer-facing specification wording");
  assert.equal(wordingOnly.snapshot.footer.at(-1).amount,issued.snapshot.footer.at(-1).amount);
  assert.deepEqual(wordingOnly.snapshot.lines.map((l:any)=>[l.qty,l.unit,l.amount]),issued.snapshot.lines.map((l:any)=>[l.qty,l.unit,l.amount]));
  copy.validity = "14 Days";
  const qp = (await post("/quotations/preview", copy)).body;
  const q2 = (
    await post("/quotations", {
      ...copy,
      fingerprint: qp.fingerprint,
      requestKey: randomUUID(),
    }).expect(201)
  ).body;
  assert.equal(q2.version, 2);
  assert.equal(
    q2.snapshot.lines[0].description,
    issued.snapshot.lines[0].description,
  );
  assert.equal(
    q2.snapshot.lines[0].description,
    issued.snapshot.lines[0].description,
  );
  await assert.rejects(
    db.pool.query("DELETE FROM quotation_versions"),
    /immutable/,
  );
});

test("quotation discount overrides pricing without changing the saved pricing or earlier quote", async () => {
  const input = {
    pricingId: pricing.id,
    revisionRequestId: await commercialRevision(issued.id),
    quotedDate: "2026-10-06",
    validity: "7 Days",
    proposedBy: "Abu Bakar",
    discount: "1000.50",
    acknowledgePriceChange:true,
  };
  await db.pool.query(
    "UPDATE customers SET contact_person='Test Contact',phone='042-0000000' WHERE id=$1",
    [pricing.snapshot.customer.id],
  );
  const preview = (await post("/quotations/preview", input).expect(200)).body;
  assert.equal(preview.snapshot.customer.contactPerson, "Test Contact");
  assert.equal(preview.snapshot.customer.phone, "042-0000000");
  assert.equal(
    preview.snapshot.footer.find((r: any) => r.label === "Special Discount")
      .amount,
    "1000.50",
  );
  assert.equal(
    preview.snapshot.footer.at(-1).amount,
    new Decimal(pricing.snapshot.total).minus("1000.50").toFixed(2),
  );
  const saved = (
    await post("/quotations", {
      ...input,
      fingerprint: preview.fingerprint,
      requestKey: randomUUID(),
    }).expect(201)
  ).body;
  assert.equal(saved.snapshot.input.discount, "1000.50");
  const copy = (await get(`/quotations/${saved.id}/copy`).expect(200)).body;
  assert.equal(copy.discount, "1000.50");
  assert.equal(
    (await get(`/pricing/${pricing.id}`).expect(200)).body.snapshot.discount,
    pricing.snapshot.discount,
  );
  assert.equal(
    (
      await get(`/quotations/${issued.id}`).expect(200)
    ).body.snapshot.footer.find((r: any) => r.label === "Special Discount")
      .amount,
    issued.snapshot.footer.find((r: any) => r.label === "Special Discount")
      .amount,
  );
  await post("/quotations/preview", {
    ...input,
    discount: "999999999999",
  }).expect(400);
  await post("/quotations/preview", { ...input, discount: "-1" }).expect(400);
  await post("/quotations", {
    ...input,
    discount: "2000",
    fingerprint: preview.fingerprint,
    requestKey: randomUUID(),
  }).expect(409);
});

test("BMS wording is persisted as an approved master revision and quotation default", async () => {
  const master = (
    await db.pool.query(
      "SELECT specification,status FROM item_spec_versions WHERE key='CH-BMS-HV' ORDER BY version DESC LIMIT 1",
    )
  ).rows[0];
  assert.equal(
    master.specification,
    "IP65 Battery Control and Safety Unit for High Voltage Batteries",
  );
  assert.equal(master.status, "Approved");
  assert.equal(
    (
      await db.pool.query(
        "SELECT description FROM quotation_description_defaults WHERE key='bms'",
      )
    ).rows[0].description,
    master.specification,
  );
});

test("Full Breakup additional cost, markup and tax reconcile and stay internal across versions", async () => {
  const independentBoq = randomUUID(), independentRoot=randomUUID(), independentDraft=randomUUID();
  await db.pool.query("INSERT INTO survey_drafts(id,owner_id,inputs) VALUES($1,$2,$3)",[independentDraft,adminId,boq.snapshot.survey]);
  await db.pool.query("INSERT INTO boqs(id,draft_id,site_id,customer_id,sequence,created_by) SELECT $1,$2,site_id,customer_id,sequence+100,$3 FROM boqs WHERE id=$4",[independentRoot,independentDraft,adminId,boq.boq_id]);
  await db.pool.query(
    "INSERT INTO boq_revisions(id,boq_id,revision,number,snapshot,created_by,revision_reason) VALUES($1,$2,1,$3,$4,$5,'Test fixture')",
    [
      independentBoq,
      independentRoot,
      // Its own number: with short BOQ numbers, revision 1 of the real BOQ is legitimately "<number>-R1".
      `${boq.number}-INDEPENDENT`,
      boq.snapshot,
      adminId,
    ],
  );
  const pricingInput = {
    ...inputs(),
    boqRevisionId: independentBoq,
    presentation: "Full Breakup" as const,
  };
  const pp = (await post("/pricing/preview", pricingInput).expect(200)).body;
  const saved = (
    await post("/pricing", {
      ...pricingInput,
      fingerprint: pp.fingerprint,
      requestKey: randomUUID(),
    }).expect(201)
  ).body;
  for (const taxMode of [
    "Tax Included",
    "Show Sales Tax Separately",
  ] as const) {
    const p = price(boq.snapshot, boq.number, { ...pricingInput, taxMode });
    for (const taxRate of ["0", "10", "18"] as const) {
      const input = quotationSchema.parse({
        pricingId: saved.id,
        quotedDate: "2026-10-06",
        validity: "7 Days",
        proposedBy: "Abu Bakar",
        additionalItem: {
          description: "Additional equipment",
          cost: "100.00",
          markup: "25",
          taxRate,
        },
      });
      const q = quote(p, boq.snapshot, input);
      assert.equal(q.lines.length, 17);
      const extraTax = new Decimal("125").mul(taxRate).div(100);
      assert.equal(
        q.lines[16].amount,
        taxMode === "Tax Included"
          ? new Decimal("125").add(extraTax).toFixed(2)
          : "125.00",
      );
      assert.equal(
        q.footer.at(-1)!.amount,
        new Decimal(p.total).add("125").add(extraTax).toFixed(2),
      );
      assert.equal(
        q.lines.reduce((a, l) => a.add(l.amount!), new Decimal(0)).toFixed(2),
        taxMode === "Tax Included" ? q.footer[0].amount : q.footer[0].amount,
      );
      assert(!JSON.stringify(q).includes('"cost"'));
      assert(!JSON.stringify(q).includes('"markup"'));
      const pdf = buildQuotationPdf(q);
      assert.equal(
        (pdf.toString("latin1").match(/\/Type \/Page\b/g) ?? []).length,
        1,
      );
      await writeFile(
        `.local/quotation-qa/Full-Breakup-extra-${taxMode === "Tax Included" ? "included" : "separate"}-${taxRate}.pdf`,
        pdf,
      );
    }
  }
  const input = quotationSchema.parse({
    pricingId: saved.id,
    quotedDate: "2026-10-06",
    validity: "7 Days",
    proposedBy: "Abu Bakar",
    additionalItem: {
      description: "Additional equipment",
      cost: "100.00",
      markup: "25",
      taxRate: "18",
    },
  });
  // New policy pricing requires classified BOQ scope. Keep the historical
  // quote-only-extra compatibility checks against an explicit legacy fixture.
  await post("/quotations/preview", input).expect(422);
  const legacySnapshot = price(boq.snapshot, revisedReference(boq.number,1), pricingInput);
  const legacyId = randomUUID();
  await db.pool.query(
    "INSERT INTO commercial_pricing_versions(id,boq_revision_id,version,number,snapshot,fingerprint,request_key,created_by) VALUES($1,$2,2,$3,$4,$5,$6,$7)",
    [legacyId, independentBoq, `CP-LEGACY-${independentBoq}`, legacySnapshot,
      fingerprint(legacySnapshot), randomUUID(), adminId],
  );
  input.pricingId = legacyId;
  const qp = (await post("/quotations/preview", input).expect(200)).body;
  await post("/quotations", {
    ...input,
    additionalItem: { ...input.additionalItem!, cost: "125", markup: "0" },
    fingerprint: qp.fingerprint,
    requestKey: randomUUID(),
  }).expect(409);
  const savedQ = (
    await post("/quotations", {
      ...input,
      fingerprint: qp.fingerprint,
      requestKey: randomUUID(),
    }).expect(201)
  ).body;
  const copy = (await get(`/quotations/${savedQ.id}/copy`).expect(200)).body;
  assert.deepEqual(copy.additionalItem, input.additionalItem);
  assert.equal(copy.descriptions.length, 16);
  copy.revisionRequestId = await commercialRevision(savedQ.id);
  await post("/quotations/preview", {
    ...copy,
    additionalItem: { ...copy.additionalItem, cost: "101" },
  }).expect(409);
  await post("/quotations/preview", {
    ...copy,
    additionalItem: { ...copy.additionalItem, markup: "35", taxRate: "10" },
  }).expect(200);
  assert.deepEqual(
    (await post("/quotations/preview", copy).expect(200)).body.snapshot.lines.map(({descriptionOverride,...line}:any)=>line),
    qp.snapshot.lines.map(({descriptionOverride,...line}:any)=>line),
  );
  assert(
    !JSON.stringify(
      (await get(`/quotations/${savedQ.id}`).expect(200)).body,
    ).includes('"markup"'),
  );
  for(const kind of ["Submitted","Approved"]) await request(app).post('/api/coordinator/events').set('Origin',origin).set('Cookie',cookie).set('X-CSRF-Token',csrf).send({quotationId:savedQ.id,kind,notes:'Isolated additional-scope approval fixture'}).expect(201);
  await get(`/quotations/${savedQ.id}/copy`, true).expect(403);
  await assert.rejects(
    db.pool.query(
      "UPDATE quotation_additional_inputs SET input='{}' WHERE quotation_id=$1",
      [savedQ.id],
    ),
    /immutable/i,
  );
});

test("customer PO and IPO preserve accepted selling amounts, discount allocation and immutable records", async () => {
  // IPO entry now requires an approved, current version. Retain the original
  // financial fixture by deliberately proposing its terms as a new revision.
  const compatibleInput={...inputs(),discountPercent:"0",discountMode:"Custom"};
  const compatiblePreview=(await post('/pricing/preview',compatibleInput).expect(200)).body;
  pricing=(await post('/pricing',{...compatibleInput,fingerprint:compatiblePreview.fingerprint,requestKey:randomUUID()}).expect(201)).body;
  const latest=(await db.pool.query("SELECT id FROM quotation_versions WHERE boq_revision_id=$1 ORDER BY version DESC LIMIT 1",[issued.boq_revision_id])).rows[0];
  const revisionInput={...issued.snapshot.input,pricingId:pricing.id,discount:"0",revisionRequestId:await commercialRevision(latest.id),acknowledgePriceChange:true};
  const revisedPreview=(await post('/quotations/preview',revisionInput).expect(200)).body;
  issued=(await post('/quotations',{...revisionInput,fingerprint:revisedPreview.fingerprint,requestKey:randomUUID()}).expect(201)).body;
  for(const kind of ["Submitted","Approved"]) await request(app).post('/api/coordinator/events').set('Origin',origin).set('Cookie',cookie).set('X-CSRF-Token',csrf).send({quotationId:issued.id,kind,acknowledgePriceChange:true,notes:'Isolated approval before customer confirmation'}).expect(201);
  const input = {
    quotationId: issued.id,
    poNumber: "TEST-PO-001",
    orderDate: "2026-10-06",
    invoiceCompany: "PZES (Pvt) Ltd.",
    salesPerson: "Abu Bakar",
    customerAccepted: true,
    evidenceType: "Customer PO",
    evidenceNotes: "Customer PO received and checked against accepted quote.",
  };
  const op = (path: string, body: object, employee = false) =>
    request(app)
      .post("/api/orders" + path)
      .set("Origin", origin)
      .set("Cookie", employee ? employeeCookie : cookie)
      .set("X-CSRF-Token", employee ? employeeCsrf : csrf)
      .send(body);
  await request(app).get("/api/orders").expect(401);
  await request(app)
    .post("/api/orders/preview")
    .set("Origin", origin)
    .set("Cookie", cookie)
    .send(input)
    .expect(403);
  await op("/preview", { ...input, customerAccepted: false }).expect(400);
  const file = await op("/documents", {
    filename: "customer-po.pdf",
    mime: "application/pdf",
    base64: Buffer.from("%PDF-1.4\nIsolated test document").toString("base64"),
  }).expect(201);
  await op("/documents", {
    filename: "bad.pdf",
    mime: "application/pdf",
    base64: Buffer.from("invalid").toString("base64"),
  }).expect(400);
  await op("/preview", { ...input, documentId: file.body.id }, true).expect(
    403,
  );
  const body = { ...input, documentId: file.body.id };
  const p = (await op("/preview", body).expect(200)).body;
  const discounted = (
    await db.pool.query(
      "SELECT * FROM quotation_versions WHERE (snapshot->'input'->>'discount')::numeric>0 ORDER BY created_at DESC LIMIT 1",
    )
  ).rows[0];
  assert.ok(discounted);
  // A historical discounted version remains readable, but cannot start a new IPO.
  await op("/preview", { ...body, quotationId: discounted.id }).expect(409);
  assert.ok(new Decimal(discounted.snapshot.input.discount).gt(0));
  assert.equal(
    p.snapshot.allocation.total,
    issued.snapshot.footer.at(-1).amount,
  );
  assert.equal(p.snapshot.allocation.lines[0].allocatedDiscount, "0.00");
  await op(
    "",
    { input: body, fingerprint: p.fingerprint, requestKey: randomUUID() },
    true,
  ).expect(403);
  await op("", {
    input: body,
    fingerprint: "a".repeat(64),
    requestKey: randomUUID(),
  }).expect(409);
  const key = randomUUID();
  const saved = (
    await op("", {
      input: body,
      fingerprint: p.fingerprint,
      requestKey: key,
    }).expect(201)
  ).body;
  assert.equal(
    (
      await op("", {
        input: body,
        fingerprint: p.fingerprint,
        requestKey: key,
      }).expect(201)
    ).body.id,
    saved.id,
  );
  await op("", {
    input: body,
    fingerprint: p.fingerprint,
    requestKey: randomUUID(),
  }).expect(409);
  const changed = (
    await op("/preview", { ...body, paymentMode: "Bank" }).expect(200)
  ).body;
  await op("", {
    input: { ...body, paymentMode: "Bank" },
    fingerprint: changed.fingerprint,
    requestKey: key,
  }).expect(409);
  assert.equal(saved.snapshot.checkedBy, "Commercial Admin");
  assert.equal(
    saved.snapshot.peachtree.phaseTotal,
    saved.snapshot.allocation.subtotal,
  );
  const peach = await request(app)
    .get(`/api/orders/${saved.id}/peachtree.pdf`)
    .set("Cookie", cookie)
    .expect(200);
  assert.equal(peach.headers["content-type"], "application/pdf");
  await request(app).get(`/api/orders/${saved.id}/peachtree.pdf`).expect(401);
  await assert.rejects(
    db.pool.query(
      "UPDATE internal_purchase_orders SET number='bad' WHERE id=$1",
      [saved.id],
    ),
    /immutable/i,
  );
  await assert.rejects(
    db.pool.query("DELETE FROM customer_purchase_orders WHERE id=$1", [
      saved.customer_po_id,
    ]),
    /immutable/i,
  );
  const loaded = await request(app)
    .get(`/api/orders/${saved.id}`)
    .set("Cookie", cookie)
    .expect(200);
  assert.deepEqual(loaded.body.snapshot, saved.snapshot);
  await request(app)
    .get(`/api/orders/documents/${file.body.id}`)
    .set("Cookie", cookie)
    .expect(200);
  const pdf = buildIpoPdf(saved.snapshot, saved.number);
  assert.ok(pdf.length > 5000);
  await mkdir(".local/verification", { recursive: true });
  await writeFile(".local/verification/ipo-reference.pdf", pdf);
  assert.deepEqual(
    (await get(`/quotations/${issued.id}`)).body.snapshot,
    issued.snapshot,
  );
  const evidence = {
    ...input,
    poNumber: "",
    evidenceType: "WhatsApp approval",
    evidenceNotes:
      "Customer confirmed the exact quote by WhatsApp on 6 October.",
  };
  const preparingUser = (await db.pool.query("SELECT id FROM users WHERE email='commercial-employee@example.test'")).rows[0].id;
  await db.pool.query("UPDATE users SET role='Coordinator' WHERE id=$1", [preparingUser]);
  await db.pool.query("UPDATE survey_drafts SET owner_id=$1 WHERE id=(SELECT draft_id FROM boqs WHERE id=$2)", [preparingUser, boq.boq_id]);
  const ep = (await op("/preview", evidence, true).expect(200)).body;
  const submissionKey = randomUUID();
  const submitted = (
    await op(
      "/submissions",
      {
        input: evidence,
        fingerprint: ep.fingerprint,
        requestKey: submissionKey,
      },
      true,
    ).expect(201)
  ).body;
  assert.equal(
    (
      await op(
        "/submissions",
        {
          input: evidence,
          fingerprint: ep.fingerprint,
          requestKey: submissionKey,
        },
        true,
      ).expect(201)
    ).body.id,
    submitted.id,
  );
  await op(
    `/submissions/${submitted.id}/approve`,
    { requestKey: randomUUID() },
    true,
  ).expect(403);
  const approvalKey = randomUUID();
  const approved = (
    await op(`/submissions/${submitted.id}/approve`, {
      requestKey: approvalKey,
    }).expect(201)
  ).body;
  assert.equal(approved.submission_id, submitted.id);
  assert.equal(approved.snapshot.preparedBy, "Employee");
  // A second independent approval must not duplicate the first customer's PO.
  const legacyInput = { ...evidence, evidenceNotes: "Independent legacy approval fixture" };
  const legacyId = randomUUID(),
    legacyKey = randomUUID();
  const legacyOwner = (
    await db.pool.query(
      "SELECT id FROM users WHERE email='commercial-employee@example.test'",
    )
  ).rows[0].id;
  // HTTP previews are intentionally cost-redacted. A stored legacy submission
  // contains the full frozen payload, not its public display projection.
  const {OrdersRepository}=await import('../server/orders/repository.js');
  const {orderSchema}=await import('../server/orders/schema.js');
  const legacyPreview=await new OrdersRepository(db.pool).preview(legacyOwner,orderSchema.parse(legacyInput));
  const legacySnapshot={...legacyPreview.snapshot};
  delete (legacySnapshot as any).peachtree;
  await db.pool.query(
    "INSERT INTO ipo_submissions(id,input,snapshot,fingerprint,request_key,created_by) VALUES($1,$2,$3,$4,$5,$6)",
    [
      legacyId,
      legacyPreview.snapshot.input,
      legacySnapshot,
      fingerprint(legacySnapshot),
      legacyKey,
      legacyOwner,
    ],
  );
  const legacyApproved = (
    await op(`/submissions/${legacyId}/approve`, {
      requestKey: randomUUID(),
    }).expect(res => assert.equal(res.status, 201, JSON.stringify(res.body)))
  ).body;
  assert.equal(
    legacyApproved.snapshot.peachtree.phaseTotal,
    legacyApproved.snapshot.allocation.subtotal,
  );
  assert.equal(
    (
      await op(`/submissions/${submitted.id}/approve`, {
        requestKey: approvalKey,
      }).expect(201)
    ).body.id,
    approved.id,
  );
  await op(`/submissions/${submitted.id}/approve`, {
    requestKey: randomUUID(),
  }).expect(409);
  await assert.rejects(
    db.pool.query("UPDATE ipo_submissions SET input='{}' WHERE id=$1", [
      submitted.id,
    ]),
    /immutable/i,
  );
  await op("/preview", {
    ...evidence,
    quotationId: undefined,
    directItems: [],
  }).expect(400);
});
test("revision routing requires approved separate costing and preserves origin, scope and historical links", async () => {
  const base = {
    sourceQuotationId: issued.id,
    origin: "Customer",
    costingChange: true,
    reason: "Customer requested equipment and technical changes",
    requestedBy: "Customer contact",
    requestKey: randomUUID(),
  };
  // A generic employee remains unable to prepare commercial revisions.
  await db.pool.query("UPDATE users SET role='Employee' WHERE email='commercial-employee@example.test'");
  await post("/revision-requests", { ...base, costingChange: false }, true).expect(403);
  await db.pool.query("UPDATE users SET role='Coordinator' WHERE email='commercial-employee@example.test'");
  const started = (await post("/revision-requests", base, true).expect(201))
    .body;
  assert(
    (await get("/revision-requests", true).expect(200)).body.requests.some(
      (r: any) => r.id === started.id,
    ),
  );
  assert.equal(
    (await post("/revision-requests", base, true).expect(201)).body.draft_id,
    started.draft_id,
  );
  await post(
    "/revision-requests",
    { ...base, reason: "Changed reason" },
    true,
  ).expect(409);
  const oldSource = (await get(`/quotations/${issued.id}`)).body;
  await post("/quotations/preview", {
    pricingId: pricing.id,
    revisionRequestId: started.id,
    quotedDate: "2026-10-06",
    validity: "7 Days",
    proposedBy: "Abu Bakar",
  }).expect(409);
  const bp = (path: string, body: object, employee = false) =>
    request(app)
      .post("/api/boqs" + path)
      .set("Origin", origin)
      .set("Cookie", employee ? employeeCookie : cookie)
      .set("X-CSRF-Token", employee ? employeeCsrf : csrf)
      .send(body);
  const drafts = (
    await request(app)
      .get("/api/boqs/drafts")
      .set("Cookie", employeeCookie)
      .expect(200)
  ).body.drafts;
  const d = drafts.find((x: any) => x.id === started.draft_id);
  assert.equal(d.revision_origin, "Customer");
  const survey = {
    ...d.inputs,
    additionalItem: {
      description: "Additional reviewed equipment",
      specification: "Approved model and technical rating",
      qty: "2",
      unit: "No.",
      unitCost: "1234.56",
      taxRate: "10",
    },
    specifications: {
      "CH-BMS-HV": "Revised high voltage safety control specification",
    },
  };
  const savedDraft = (
    await bp(
      "/drafts",
      {
        id: d.id,
        version: d.version,
        inputs: survey,
        baseRevisionId: d.base_revision_id,
        revisionReason: base.reason,
        revisionOrigin: "Customer",
      },
      true,
    ).expect(200)
  ).body;
  const preview = (await bp("/preview", survey, true).expect(200)).body;
  assert.equal(
    preview.snapshot.lines.find((l: any) => l.key === "Additional Item").total,
    "2469.12",
  );
  assert.equal(
    preview.snapshot.lines.find((l: any) => l.key === "CH-BMS-HV")
      .specification,
    survey.specifications["CH-BMS-HV"],
  );
  const review = (
    await bp(
      "/reviews",
      {
        draftId: d.id,
        version: savedDraft.version,
        fingerprint: preview.fingerprint,
      },
      true,
    ).expect(201)
  ).body;
  await bp(
    `/reviews/${review.id}/decision`,
    { outcome: "Approved", comments: "Reviewed" },
    true,
  ).expect(403);
  const approved = (
    await bp(`/reviews/${review.id}/decision`, {
      outcome: "Approved",
      comments: "Reviewed costing and scope",
    }).expect(r=>assert.equal(r.status,200,JSON.stringify(r.body)))
  ).body.saved;
  const revisionContext = (await get(`/revision-context/${approved.id}`).expect(200)).body;
  assert.doesNotThrow(() => pricingSchema.parse({ ...revisionContext.pricing_input, boqRevisionId: approved.id }));
  assert.notEqual(approved.id, issued.boq_revision_id);
  assert.equal(approved.revision_origin, "Customer");
  const pi = {
    ...inputs(),
    boqRevisionId: approved.id,
    revisionRequestId: started.id,
    presentation: "Full Breakup",
    additionalMarkup: "20",
    additionalCategory: "other",
  };
  await post("/pricing/preview", {
    ...pi,
    revisionRequestId: undefined,
  }).expect(409);
  const pp = (await post("/pricing/preview", pi).expect(200)).body;
  const priced = (
    await post("/pricing", {
      ...pi,
      fingerprint: pp.fingerprint,
      requestKey: randomUUID(),
    }).expect(201)
  ).body;
  const qi = {
    pricingId: priced.id,
    acknowledgePriceChange: true,
    revisionRequestId: started.id,
    quotedDate: "2026-10-06",
    validity: "7 Days",
    proposedBy: "Abu Bakar",
  };
  const qp = (await post("/quotations/preview", qi).expect(200)).body;
  assert.equal(qp.snapshot.lines.length, 17);
  assert.equal(qp.snapshot.lines[16].qty, "2");
  assert.equal(qp.snapshot.lines[16].amount, "3209.86"); // approved 25% markup plus 5% cost uplift, not submitted 20%
  assert.equal(qp.snapshot.revision.origin, "Customer");
  assert.equal(qp.snapshot.revision.sourceQuotation, issued.number);
  const key = randomUUID();
  const revised = (
    await post("/quotations", {
      ...qi,
      fingerprint: qp.fingerprint,
      requestKey: key,
    }).expect(201)
  ).body;
  assert.equal(revised.boq_revision_id, approved.id);
  assert.equal(
    (
      await post("/quotations", {
        ...qi,
        fingerprint: qp.fingerprint,
        requestKey: key,
      }).expect(201)
    ).body.id,
    revised.id,
  );
  await post("/quotations", {
    ...qi,
    fingerprint: qp.fingerprint,
    requestKey: randomUUID(),
  }).expect(409);
  assert.deepEqual(
    (await get(`/quotations/${issued.id}`)).body.snapshot,
    oldSource.snapshot,
  );
  await assert.rejects(
    db.pool.query(
      "UPDATE quotation_revision_requests SET reason='Changed' WHERE id=$1",
      [started.id],
    ),
    /immutable/i,
  );
  await assert.rejects(
    db.pool.query(
      "DELETE FROM quotation_revision_links WHERE quotation_id=$1",
      [revised.id],
    ),
    /immutable/i,
  );
});

test("standard selling prices and one discount reconcile across six quote variants", async () => {
  const basis = inputs();
  const original = price(boq.snapshot, boq.number, basis);
  for (const presentation of [
    "No Breakup",
    "Basic Breakup",
    "Full Breakup",
  ] as const)
    for (const taxMode of [
      "Tax Included",
      "Show Sales Tax Separately",
    ] as const) {
      const p = price(boq.snapshot, boq.number, {
        ...basis,
        presentation,
        taxMode,
      });
      assert.equal(p.total, original.total);
      assert.deepEqual(p.rows, original.rows);
      const q = quote(p, boq.snapshot, {
        pricingId: randomUUID(),
        quotedDate: "2026-10-06",
        validity: "7 Days",
        proposedBy: "Atif Hameed",
        discount: "11800",
      });
      const amountLines = q.lines.filter((line) => line.amount !== undefined);
      if (presentation !== "No Breakup")
        assert.equal(
          amountLines.reduce((sum, line) => sum.add(line.amount!), new Decimal(0)).toFixed(2),
          taxMode === "Tax Included" ? p.total : p.subtotal,
          `${presentation} ${taxMode}: printed item amounts must remain standard selling prices`,
        );
      assert.equal(
        q.footer.find((row) => row.label === (taxMode === "Tax Included" ? "Total" : "Subtotal Before Tax"))!.amount,
        taxMode === "Tax Included" ? p.total : p.subtotal,
      );
      assert.equal(q.footer.find((row) => row.label === "Special Discount")!.amount, "11800.00");
      assert.equal(
        q.footer.at(-1)!.amount,
        new Decimal(original.total).minus("11800").toFixed(2),
      );

      const embeddedQuote=quote(p,boq.snapshot,{
        pricingId:randomUUID(),revisionRequestId:randomUUID(),quotedDate:"2026-10-06",validity:"7 Days",proposedBy:"Atif Hameed",discount:"11800",includeDiscountInSellingPrice:true,
      });
      const newQuotation=quote(p,boq.snapshot,{pricingId:randomUUID(),quotedDate:'2026-10-24',validity:'7 Days',proposedBy:'Atif Hameed',discount:'11800',includeDiscountInSellingPrice:true});
      assert.deepEqual(newQuotation.lines,embeddedQuote.lines,'New quotations and revisions allocate the same discount');
      assert.deepEqual(newQuotation.footer,embeddedQuote.footer);
      const inherited=quote({...p,input:{...p.input,includeDiscountInSellingPrice:true}},boq.snapshot,{pricingId:randomUUID(),quotedDate:'2026-10-24',validity:'7 Days',proposedBy:'Atif Hameed',discount:'11800'});
      assert.deepEqual(inherited.footer,embeddedQuote.footer,'Saved pricing retains its selected discount treatment');
      const separated=quote({...p,input:{...p.input,includeDiscountInSellingPrice:true}},boq.snapshot,{pricingId:randomUUID(),quotedDate:'2026-10-24',validity:'7 Days',proposedBy:'Atif Hameed',discount:'11800',includeDiscountInSellingPrice:false});
      assert.deepEqual(separated.footer,q.footer,'An explicit unchecked option restores separate discounts');
      // Ticked with no discount: no discount line at all, not "Special Discount 0" (16 December 2026).
      const zeroEmbedded=quote(p,boq.snapshot,{pricingId:randomUUID(),quotedDate:'2026-10-24',validity:'7 Days',proposedBy:'Atif Hameed',discount:'0',includeDiscountInSellingPrice:true});
      assert.equal(zeroEmbedded.footer.some(row=>/discount/i.test(row.label)),false,`${presentation} ${taxMode}: no zero discount row`);
      assert.ok(new Decimal(zeroEmbedded.footer.at(-1)!.amount).eq(original.total),'The payable is the full total');
      assert.equal(quote(p,boq.snapshot,{pricingId:randomUUID(),quotedDate:'2026-10-24',validity:'7 Days',proposedBy:'Atif Hameed',discount:'0'}).footer.some(row=>row.label==='Special Discount'),true,'Unticked quotations keep their discount row');
      await mkdir('.local/quotation-qa',{recursive:true});
      await writeFile(`.local/quotation-qa/embedded-${presentation.replaceAll(' ','-')}-${taxMode==='Tax Included'?'included':'separate'}.pdf`,buildQuotationPdf(embeddedQuote));
      assert.equal(embeddedQuote.footer.some(row=>/discount/i.test(row.label)),false,`${presentation} ${taxMode}: embedded discounts have no separate discount footer row`);
      const originalLinesByGroup=new Map<string,string>();
      for(const line of q.lines)if(line.amount!==undefined)originalLinesByGroup.set(line.group,(new Decimal(originalLinesByGroup.get(line.group)??0).add(line.amount)).toFixed(2));
      for(const group of ["solar","structure","earthing"]){
        const before=originalLinesByGroup.get(group),after=embeddedQuote.lines.filter(line=>line.group===group&&line.amount!==undefined).reduce((sum,line)=>sum.add(line.amount!),new Decimal(0)).toFixed(2);
        assert.equal(after,before??"0.00",`${presentation} ${taxMode}: ${group} stays at standard price`);
      }
      if(taxMode==="Tax Included"){
        assert.equal(embeddedQuote.footer.length,1);
        assert.equal(embeddedQuote.footer[0].label,"Total");
      }else{
        const subtotal=embeddedQuote.footer.find(row=>row.label==="Subtotal Before Tax")!.amount;
        const taxTotal=embeddedQuote.footer.filter(row=>/SALES TAX/.test(row.label)).reduce((sum,row)=>sum.add(row.amount),new Decimal(0));
        assert.equal(embeddedQuote.footer.at(-1)!.label,"Net Total");
        assert.equal(embeddedQuote.footer.at(-1)!.amount,new Decimal(subtotal).add(taxTotal).toFixed(2));
      }
      if(presentation!=="No Breakup"){
        const amountLines=embeddedQuote.lines.filter(line=>line.amount!==undefined);
        const displayedTotal=amountLines.reduce((sum,line)=>sum.add(line.amount!),new Decimal(0)).toFixed(2);
        assert.equal(displayedTotal,taxMode==="Tax Included"?embeddedQuote.footer[0].amount:embeddedQuote.footer.find(row=>row.label==="Subtotal Before Tax")!.amount);
      }

      const percentPriced = price(boq.snapshot, boq.number, {
        ...basis,
        presentation,
        taxMode,
        discountPercent: "1",
      });
      const percentQuote = quote(percentPriced, boq.snapshot, {
        pricingId: randomUUID(),
        quotedDate: "2026-10-06",
        validity: "7 Days",
        proposedBy: "Atif Hameed",
      });
      assert.equal(
        percentQuote.footer.find((row) => row.label === "Special Discount")!.amount,
        new Decimal(percentQuote.footer[0].amount)
          .add(percentQuote.footer.filter(row=>/SALES TAX/.test(row.label)).reduce((sum,row)=>sum.add(row.amount),new Decimal(0)))
          .sub(percentPriced.netTotal).toFixed(2),
      );
      assert.equal(
        percentQuote.footer.at(-1)!.amount,
        percentPriced.netTotal,
        `${presentation} ${taxMode}: a percentage discount is applied once`,
      );

      const roundedTarget = new Decimal(percentPriced.total)
        .minus("100000")
        .toFixed(2);
      const roundedPricing = price(boq.snapshot, boq.number, {
        ...basis,
        presentation,
        taxMode,
        roundedTotal: roundedTarget,
      });
      const roundedQuote = quote(roundedPricing, boq.snapshot, {
        pricingId: randomUUID(),
        quotedDate: "2026-10-06",
        validity: "7 Days",
        proposedBy: "Atif Hameed",
      });
      assert.equal(
        roundedQuote.footer.at(-1)!.amount,
        roundedTarget,
        `${presentation} ${taxMode}: rounding is included in the one discount`,
      );
    }
});


test("Operations issuance requires saved IPO, freezes exact approved requirements, and is immutable and retry safe", async () => {
  const ipo = (
    await db.pool.query(
      "SELECT * FROM internal_purchase_orders ORDER BY created_at LIMIT 1",
    )
  ).rows[0];
  const source = (
    await request(app)
      .get(`/api/operations/sources/${ipo.id}`)
      .set("Cookie", cookie)
      .expect(200)
  ).body.snapshot;
  assert.equal(source.ipoNumber, ipo.number);
  assert.equal(source.boqRevisionId, ipo.snapshot.boqRevisionId);
  assert.ok(source.items.length > 0);
  assert.ok(source.items.every((l: any) => !("rate" in l) && !("total" in l)));
  const b = (
    await db.pool.query("SELECT snapshot FROM boq_revisions WHERE id=$1", [
      source.boqRevisionId,
    ])
  ).rows[0].snapshot;
  assert.deepEqual(
    source.items.map((l: any) => [l.key, l.boqQty, l.boqUnit]),
    b.lines
      .filter((l: any) => Number(l.qty) > 0)
      .map((l: any) => [l.key, l.qty, l.unit]),
  );
  await request(app).get("/api/operations").expect(401);
  const input = {
    ipoId: ipo.id,
    notes: "Prepare the exact approved site requirements.",
    requestKey: randomUUID(),
  };
  await request(app)
    .post("/api/operations")
    .set("Origin", origin)
    .set("Cookie", cookie)
    .send(input)
    .expect(403);
  const issue = (body: any) =>
    request(app)
      .post("/api/operations")
      .set("Origin", origin)
      .set("Cookie", cookie)
      .set("X-CSRF-Token", csrf)
      .send(body);
  await issue({ ...input, ipoId: randomUUID() }).expect(404);
  const responses = await Promise.all([issue(input), issue(input)]);
  responses.forEach((r) => assert.equal(r.status, 201));
  const row = responses[0].body;
  assert.equal(row.id, responses[1].body.id);
  assert.deepEqual(row.snapshot.items, source.items);
  assert.equal(source.items[0].qty, String(b.survey.panelQty));
  assert.equal(source.items[0].unit, "No.");
  await issue({ ...input, notes: "Changed payload" }).expect(409);
  await issue({ ...input, requestKey: randomUUID() }).expect(409);
  await request(app)
    .get(`/api/operations/${row.id}/report.pdf`)
    .set("Cookie", cookie)
    .expect(200)
    .expect("Content-Type", /application\/pdf/);
  await request(app).get(`/api/operations/${row.id}/report.pdf`).expect(401);
  await assert.rejects(
    db.pool.query(
      "UPDATE operations_boq_issuances SET snapshot='{}' WHERE id=$1",
      [row.id],
    ),
  );
  await assert.rejects(
    db.pool.query("DELETE FROM operations_boq_issuances WHERE id=$1", [row.id]),
  );
  assert.deepEqual(
    (await request(app).get(`/api/operations/${row.id}`).set("Cookie", cookie))
      .body.snapshot,
    row.snapshot,
  );
});

test("coordination dashboard derives live tasks, clears completed handoffs and enforces personal/team scope", async () => {
  await request(app).get("/api/coordinator").expect(401);
  await request(app)
    .get("/api/coordinator?scope=team")
    .set("Cookie", employeeCookie)
    .expect(403);
  await request(app)
    .get("/api/coordinator?scope=other")
    .set("Cookie", cookie)
    .expect(400);
  const team = (
    await request(app)
      .get("/api/coordinator?scope=team")
      .set("Cookie", cookie)
      .expect(200)
  ).body;
  assert.equal(team.scope, "team");
  assert.equal(
    team.total,
    Object.values(team.counts).reduce((a: any, n: any) => a + n, 0),
  );
  assert.ok(team.activity.handoffs >= 1);
  const issued = (
    await db.pool.query(
      "SELECT o.ipo_id FROM operations_boq_issuances o JOIN ipo_accounts_handoffs h ON h.ipo_id=o.ipo_id",
    )
  ).rows.map((r: any) => r.ipo_id);
  assert.ok(
    team.tasks
      .filter((t: any) => t.kind === "Operations issuance")
      .every((t: any) => !issued.includes(t.ipo_id)),
  );
  const mine = (
    await request(app)
      .get("/api/coordinator")
      .set("Cookie", employeeCookie)
      .expect(200)
  ).body;
  const employee = (
    await db.pool.query("SELECT id FROM users WHERE email=$1", [
      "commercial-employee@example.test",
    ])
  ).rows[0];
  // Each personal IPO task is either approved by or submitted by this user.
  for (const t of mine.tasks.filter(
    (t: any) => t.kind === "Operations issuance",
  )) {
    const row = (
      await db.pool.query(
        "SELECT i.created_by,s.created_by AS submitted_by FROM internal_purchase_orders i LEFT JOIN ipo_submissions s ON s.id=i.submission_id WHERE i.id=$1",
        [t.ipo_id],
      )
    ).rows[0];
    assert.ok(employee);
    assert.ok(
      row.created_by === employee.id || row.submitted_by === employee.id,
    );
  }
  assert.ok(mine.total <= team.total);
  assert.equal(mine.scope, "mine");
  const refreshedTeam = (await request(app)
    .get("/api/coordinator?scope=team").set("Cookie", cookie).expect(200)).body;
  // Elapsed preparation time changes between requests; compare stable content.
  const stable = (value: any) => ({ ...value, tasks: value.tasks.map(
    ({ preparation_minutes, ...task }: any) => task), performance: undefined });
  assert.deepEqual(stable(refreshedTeam), stable(team));
  assert.deepEqual(refreshedTeam.performance.targets, team.performance.targets);
});

test("handoff stays pending until both Operations and Accounts receive the approved IPO", async () => {
  const before = (
    await request(app)
      .get("/api/coordinator?scope=team")
      .set("Cookie", cookie)
      .expect(200)
  ).body;
  const unissued = (
    await db.pool.query(
      "SELECT id FROM internal_purchase_orders i WHERE NOT EXISTS(SELECT 1 FROM operations_boq_issuances o WHERE o.ipo_id=i.id) AND NOT EXISTS(SELECT 1 FROM ipo_accounts_handoffs h WHERE h.ipo_id=i.id)",
    )
  ).rows;
  const task = before.tasks.find(
    (t: any) =>
      t.kind === "Operations issuance" &&
      unissued.some((i: any) => i.id === t.ipo_id),
  );
  assert.ok(task, "Isolated IPO fixture must contain a pending handoff");
  const r = await request(app)
    .post("/api/operations")
    .set("Origin", origin)
    .set("Cookie", cookie)
    .set("X-CSRF-Token", csrf)
    .send({
      ipoId: task.ipo_id,
      notes: "Dashboard completion verification",
      requestKey: randomUUID(),
    })
    .expect(201);
  const after = (
    await request(app)
      .get("/api/coordinator?scope=team")
      .set("Cookie", cookie)
      .expect(200)
  ).body;
  assert.equal(after.total, before.total);
  assert.equal(after.activity.handoffs, before.activity.handoffs + 1);
  const pendingHandoff = after.tasks.find((t: any) => t.ipo_id === task.ipo_id);
  assert.equal(pendingHandoff.stage, "Operations & Accounts Handoff");
  assert.equal(pendingHandoff.target, "orders");
  await request(app)
    .post(`/api/orders/${task.ipo_id}/accounts-handoff`)
    .set("Origin", origin)
    .set("Cookie", cookie)
    .set("X-CSRF-Token", csrf)
    .send({})
    .expect(201);
  const finished = (
    await request(app)
      .get("/api/coordinator?scope=team")
      .set("Cookie", cookie)
      .expect(200)
  ).body;
  assert.equal(finished.total, before.total - 1);
  assert.ok(!finished.tasks.some((t: any) => t.ipo_id === task.ipo_id));
  assert.equal(r.body.snapshot.ipoNumber, task.reference);
  const outsider = randomUUID();
  await db.pool.query(
    "INSERT INTO users(id,email,display_name,password_hash,role) VALUES($1,$2,$3,$4,$5)",
    [
      outsider,
      "unrelated-worker@example.test",
      "Unrelated worker",
      await hashPassword("unrelated-isolated-password"),
      "Employee",
    ],
  );
  const draft = randomUUID();
  await db.pool.query(
    "INSERT INTO survey_drafts(id,owner_id,inputs) VALUES($1,$2,$3)",
    [draft, outsider, { siteName: "Unrelated private draft" }],
  );
  const personal = (
    await request(app)
      .get("/api/coordinator")
      .set("Cookie", employeeCookie)
      .expect(200)
  ).body;
  assert.ok(!personal.tasks.some((t: any) => t.id === draft));
  const team = (
    await request(app)
      .get("/api/coordinator?scope=team")
      .set("Cookie", cookie)
      .expect(200)
  ).body;
  assert.ok(team.tasks.some((t: any) => t.id === draft));
});

test("Coordinator can prepare commercial work but cannot approve IPO evidence or BOQs or view management team scope", async () => {
  const id = randomUUID();
  await db.pool.query(
    "INSERT INTO users(id,email,display_name,password_hash,role) VALUES($1,$2,$3,$4,$5)",
    [
      id,
      "atif-isolated@example.test",
      "Atif Hameed",
      await hashPassword("atif-isolated-password-only"),
      "Coordinator",
    ],
  );
  const login = await request(app)
    .post("/api/auth/login")
    .set("Origin", origin)
    .send({
      email: "atif-isolated@example.test",
      password: "atif-isolated-password-only",
    })
    .expect(200);
  const ck = login.headers["set-cookie"][0].split(";")[0],
    token = login.body.csrfToken;
  await request(app)
    .post("/api/commercial/pricing/preview")
    .set("Origin", origin)
    .set("Cookie", ck)
    .set("X-CSRF-Token", token)
    .send(inputs())
    .expect(404);
  const sub = (await db.pool.query("SELECT id FROM ipo_submissions LIMIT 1"))
    .rows[0];
  await request(app)
    .post(`/api/orders/submissions/${sub.id}/approve`)
    .set("Origin", origin)
    .set("Cookie", ck)
    .set("X-CSRF-Token", token)
    .send({ requestKey: randomUUID() })
    .expect(404);
  const review = (
    await db.pool.query("SELECT id FROM boq_review_submissions LIMIT 1")
  ).rows[0];
  await request(app)
    .post(`/api/boqs/reviews/${review.id}/decision`)
    .set("Origin", origin)
    .set("Cookie", ck)
    .set("X-CSRF-Token", token)
    .send({ outcome: "Approved", comments: "" })
    .expect(404);
  await request(app)
    .get("/api/coordinator?scope=team")
    .set("Cookie", ck)
    .expect(403);
  await request(app).get("/api/accounts").set("Cookie", ck).expect(403);
  await db.pool.query("UPDATE users SET role='Employee' WHERE id=$1", [id]);
  await request(app)
    .post("/api/commercial/pricing/preview")
    .set("Origin", origin)
    .set("Cookie", ck)
    .set("X-CSRF-Token", token)
    .send(inputs())
    .expect(403);
});

test("admin can create a separate Coordinator login without email delivery, with current-password checks and no password leakage", async () => {
  const payload = {
    email: "direct-atif@example.test",
    displayName: "Atif Hameed",
    role: "Coordinator",
    password: "commercial-test-passphrase-123",
    newPassword: "direct-atif-test-passphrase",
    confirmPassword: "direct-atif-test-passphrase",
  };
  const create = (body: any, ck = cookie, token = csrf) =>
    request(app)
      .post("/api/accounts/create")
      .set("Origin", origin)
      .set("Cookie", ck)
      .set("X-CSRF-Token", token)
      .send(body);
  await request(app)
    .post("/api/accounts/create")
    .set("Origin", origin)
    .send(payload)
    .expect(401);
  await create(payload, employeeCookie, employeeCsrf).expect(403);
  await create({ ...payload, password: "wrong" }).expect(403);
  await create({ ...payload, confirmPassword: "different" }).expect(400);
  const response = (await create(payload).expect(201)).body;
  assert.equal(response.account.role, "Coordinator");
  assert.ok(!JSON.stringify(response).includes(payload.newPassword));
  const stored = (
    await db.pool.query("SELECT * FROM users WHERE id=$1", [
      response.account.id,
    ])
  ).rows[0];
  assert.ok(stored.password_hash.startsWith("scrypt$"));
  assert.notEqual(stored.password_hash, payload.newPassword);
  assert.equal(stored.email_verified_at, null);
  await create(payload).expect(409);
  const login = await request(app)
    .post("/api/auth/login")
    .set("Origin", origin)
    .send({ email: payload.email, password: payload.newPassword })
    .expect(200);
  assert.equal(login.body.user.displayName, "Atif Hameed");
  const ck = login.headers["set-cookie"][0].split(";")[0];
  await request(app).get("/api/coordinator").set("Cookie", ck).expect(200);
  assert.equal(
    (
      await db.pool.query(
        "SELECT COUNT(*)::integer n FROM audit_log WHERE target_user_id=$1 AND action='account.created.by_admin'",
        [response.account.id],
      )
    ).rows[0].n,
    1,
  );
});

test("coordination buckets record quotation review and PO receipt with immutable clocks and management-only decisions", async () => {
  const { CoordinatorRepository } =
    await import("../server/coordinator/repository.js");
  const repo = new CoordinatorRepository(db.pool);
  const q = (
    await db.pool.query(
      "SELECT * FROM quotation_versions WHERE created_by=$1 ORDER BY created_at DESC LIMIT 1",
      [adminId],
    )
  ).rows[0];
  assert.ok(q);
  const sourceId=q.id;q.id=randomUUID();
  await db.pool.query("INSERT INTO quotation_versions(id,pricing_id,boq_revision_id,version,number,snapshot,fingerprint,request_key,created_by) SELECT $1,pricing_id,boq_revision_id,(SELECT max(version)+1 FROM quotation_versions WHERE boq_revision_id=q.boq_revision_id),$2,snapshot,fingerprint,$3,created_by FROM quotation_versions q WHERE id=$4",[q.id,"INDEPENDENT-EVENT-FIXTURE",randomUUID(),sourceId]);
  const send = (kind: string, notes = "") =>
    request(app)
      .post("/api/coordinator/events")
      .set("Origin", origin)
      .set("Cookie", cookie)
      .set("X-CSRF-Token", csrf)
      .send({ quotationId: q.id, kind, notes, acknowledgePriceChange:true });
  await send("Approved").expect(409);
  const first = (await send("Submitted").expect(201)).body;
  assert.equal((await send("Submitted").expect(201)).body.id, first.id);
  await request(app)
    .post("/api/coordinator/events")
    .set("Origin", origin)
    .set("Cookie", employeeCookie)
    .set("X-CSRF-Token", employeeCsrf)
    .send({ quotationId: q.id, kind: "Approved" })
    .expect(403);
  await send("Approved").expect(201);
  await send("PO received", "SAMPLE-PO-RECEIPT").expect(201);
  const events = await db.pool.query(
    "SELECT * FROM coordination_events WHERE quotation_id=$1 ORDER BY created_at",
    [q.id],
  );
  assert.equal(events.rows.length, 3);
  await assert.rejects(
    db.pool.query(
      "UPDATE coordination_events SET notes='changed' WHERE quotation_id=$1",
      [q.id],
    ),
    /immutable/i,
  );
  await request(app)
    .post("/api/coordinator/events")
    .set("Cookie", cookie)
    .send({ quotationId: q.id, kind: "Submitted" })
    .expect(403);
  const overview = await repo.overview(adminId, true);
  assert.ok(overview.tasks.every((t: any) => t.stage && t.responsibility));
  assert.equal(overview.performance.preparation.target, 15);
  assert.equal(overview.performance.targets.quotationApproval, 20);
});

test("survey aging starts at receipt, excludes management waiting and never resets on draft edits", async () => {
  const { CoordinatorRepository } =
    await import("../server/coordinator/repository.js");
  const id = randomUUID(),
    review = randomUUID();
  await db.pool.query(
    "INSERT INTO survey_drafts(id,owner_id,inputs,created_at,updated_at) VALUES($1,$2,$3,now()-interval '60 minutes',now())",
    [id, adminId, { siteName: "SAMPLE-aging" }],
  );
  await db.pool.query(
    "INSERT INTO boq_review_submissions(id,draft_id,draft_version,snapshot,fingerprint,submitted_by,created_at) VALUES($1,$2,1,'{}','aging-test',$3,now()-interval '45 minutes')",
    [review, id, adminId],
  );
  const repo = new CoordinatorRepository(db.pool);
  const view = await repo.overview(adminId, false);
  const task = view.tasks.find((t: any) => t.draft_id === id);
  assert.equal(task.stage, "Survey & Costing Preparation");
  assert.equal(task.responsibility, "Coordinator");
  assert.ok(task.preparation_minutes >= 15 && task.preparation_minutes < 15.1);
  assert.ok(Date.now() - new Date(task.started_at).getTime() > 44 * 60000);
  await db.pool.query(
    "INSERT INTO boq_review_decisions(submission_id,outcome,comments,reviewed_by) VALUES($1,'Changes requested','Please revise',$2)",
    [review, adminId],
  );
  const changed = (await repo.overview(adminId, false)).tasks.find(
    (t: any) => t.draft_id === id,
  );
  assert.equal(changed.stage, "Survey & Costing Preparation");
  assert.ok(Date.now() - new Date(changed.started_at).getTime() < 10000);
  assert.ok(
    changed.preparation_minutes >= 15 && changed.preparation_minutes < 15.1,
  );
});

test("discount review and six-format export are read-only and management profitability is protected", async () => {
  const original = (await get(`/quotations/${issued.id}`).expect(200)).body;
  const before = await db.pool.query(
    "SELECT (SELECT count(*) FROM quotation_versions) AS quotes,(SELECT count(*) FROM coordination_events) AS events",
  );
  await post(
    `/quotations/${issued.id}/discount-review`,
    { discount: "1000" },
    true,
  ).expect(403);
  await post(`/quotations/${issued.id}/discount-review`, {
    discount: "-1",
  }).expect(400);
  await post(`/quotations/${issued.id}/discount-review`, {
    discount: "999999999999",
  }).expect(422);
  const review = (
    await post(`/quotations/${issued.id}/discount-review`, {
      discount: "1000",
    }).expect(200)
  ).body;
  assert.equal(
    new Decimal(review.original.payable)
      .minus(review.proposed.payable)
      .toFixed(2),
    new Decimal(discountedSellingReview(pricing.snapshot, "0").netTotal)
      .minus(discountedSellingReview(pricing.snapshot, "1000").netTotal)
      .toFixed(2),
  );
  assert.ok(new Decimal(review.original.profit).gt(review.proposed.profit));
  assert.ok(
    new Decimal(review.original.profitPercent).gt(
      review.proposed.profitPercent,
    ),
  );
  const reset = (
    await post(`/quotations/${issued.id}/discount-review`, {
      discount: "0",
    }).expect(200)
  ).body;
  assert.equal(reset.proposed.payable, reset.original.payable);
  const { CommercialRepository } =
    await import("../server/commercial/repository.js");
  const comparison = await new CommercialRepository(db.pool).quotationVariants(
    adminId,
    issued.id,
  );
  assert.equal(comparison.variants.length, 6);
  assert.equal(new Set(comparison.variants.map((v) => v.label)).size, 6);
  for (const v of comparison.variants)
    assert.equal(
      v.snapshot.footer.at(-1)!.amount,
      original.snapshot.footer.at(-1).amount,
    );
  const pdf = await get(`/quotations/${issued.id}/comparison.pdf`)
    .expect(200)
    .expect("Content-Type", /application\/pdf/);
  assert.ok(pdf.body.length > 10000);
  await get(`/quotations/${issued.id}/comparison.pdf`, true).expect(200);
  assert.deepEqual(
    (await get(`/quotations/${issued.id}`).expect(200)).body.snapshot,
    original.snapshot,
  );
  assert.deepEqual(
    (
      await db.pool.query(
        "SELECT (SELECT count(*) FROM quotation_versions) AS quotes,(SELECT count(*) FROM coordination_events) AS events",
      )
    ).rows,
    before.rows,
  );
});

test("quotation-linked BOQ revisions move between coordinator revision and management costing buckets", async () => {
  const { CoordinatorRepository } =
    await import("../server/coordinator/repository.js");
  const repo = new CoordinatorRepository(db.pool);
  const draft = randomUUID(),
    revisionRequest = randomUUID(),
    first = randomUUID(),
    second = randomUUID();
  const requester = (
    await db.pool.query("SELECT id FROM users WHERE id<>$1 LIMIT 1", [adminId])
  ).rows[0].id;
  await db.pool.query(
    "INSERT INTO survey_drafts(id,owner_id,inputs,base_revision_id,revision_reason) VALUES($1,$2,$3,$4,'Reduce solar capacity')",
    [draft, adminId, { siteName: "Revision bucket test" }, boq.id],
  );
  await db.pool.query(
    "INSERT INTO quotation_revision_requests(id,source_quotation_id,origin,costing_change,reason,requested_by,created_by,draft_id,request_key) VALUES($1,$2,'Internal management',true,'Reduce solar capacity','Director',$3,$4,$5)",
    [revisionRequest, issued.id, requester, draft, randomUUID()],
  );
  const task = async (team = false) =>
    (await repo.overview(adminId, team)).tasks.filter(
      (t: any) => t.request_id === revisionRequest || t.draft_id === draft,
    );
  let tasks = await task();
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].stage, "Revision required");
  await db.pool.query(
    "INSERT INTO boq_review_submissions(id,draft_id,draft_version,snapshot,fingerprint,submitted_by,base_revision_id) VALUES($1,$2,1,'{}','revision-bucket-1',$3,$4)",
    [first, draft, adminId, boq.id],
  );
  for (const team of [false, true]) {
    tasks = await task(team);
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].stage, "Survey & Costing Preparation");
    assert.equal(tasks[0].responsibility, "Coordinator");
    assert.equal(tasks[0].target, "boqs");
    assert.equal(tasks[0].draft_id, draft);
  }
  await db.pool.query(
    "INSERT INTO boq_review_decisions(submission_id,outcome,comments,reviewed_by) VALUES($1,'Changes requested','Check panel quantity',$2)",
    [first, adminId],
  );
  assert.equal((await task())[0].stage, "Revision required");
  await db.pool.query(
    "INSERT INTO boq_review_submissions(id,draft_id,draft_version,snapshot,fingerprint,submitted_by,base_revision_id) VALUES($1,$2,2,'{}','revision-bucket-2',$3,$4)",
    [second, draft, adminId, boq.id],
  );
  assert.equal((await task())[0].stage, "Survey & Costing Preparation");
  const { BoqRepository } = await import("../server/boq/repository.js");
  const review = await new BoqRepository(db.pool)
    .reviews()
    .get(adminId, second);
  assert.equal(review.revision_context.origin, "Internal management");
  assert.equal(review.revision_context.reason, "Reduce solar capacity");
  assert.equal(review.revision_context.source_quotation, issued.number);
  const { CommercialRepository } =
    await import("../server/commercial/repository.js");
  const quotationHistory = await new CommercialRepository(db.pool).quotationGet(
    issued.id,
  );
  assert.equal(
    quotationHistory.workflow_history.find((b: any) => b.id === boq.id)
      .budgeted_cost,
    boq.snapshot.total,
  );
  assert.deepEqual(quotationHistory.snapshot, issued.snapshot);
  assert.equal(
    quotationHistory.workflow_history
      .find((b: any) => b.id === boq.id)
      .quotations.find((q: any) => q.id === issued.id).net_total,
    issued.snapshot.footer.find((f: any) => f.label === "Net Total").amount,
  );
  const originalBudget = review.workflow_history.find(
    (b: any) => b.id === boq.id,
  );
  assert.equal(originalBudget.budgeted_cost, boq.snapshot.total);
  assert.ok(review.previous_instructions);
  assert.ok(review.previous_instructions.markups);
  const prior = (
    await db.pool.query(
      "SELECT instructions FROM costing_approval_instructions WHERE revision_id=$1",
      [boq.id],
    )
  ).rows[0];
  if (prior) assert.deepEqual(review.previous_instructions, prior.instructions);
  assert.ok(originalBudget.quotations.some((q: any) => q.id === issued.id));
  assert.equal(
    originalBudget.quotations.find((q: any) => q.id === issued.id).net_total,
    issued.snapshot.footer.find((f: any) => f.label === "Net Total").amount,
  );
  assert.equal(
    (
      await db.pool.query(
        "SELECT outcome FROM boq_review_decisions WHERE submission_id=$1",
        [first],
      )
    ).rows[0].outcome,
    "Changes requested",
  );
});

test("external chat approvals require owned screenshots and exact submitted versions, and retain immutable evidence", async () => {
  const actor = (
    await db.pool.query(
      "SELECT id FROM users WHERE email='direct-atif@example.test'",
    )
  ).rows[0].id;
  const login = await request(app)
    .post("/api/auth/login")
    .set("Origin", origin)
    .send({
      email: "direct-atif@example.test",
      password: "direct-atif-test-passphrase",
    })
    .expect(200);
  const ck = login.headers["set-cookie"][0].split(";")[0],
    token = login.body.csrfToken;
  const post = (url: string, body: any) =>
    request(app)
      .post(url)
      .set("Origin", origin)
      .set("Cookie", ck)
      .set("X-CSRF-Token", token)
      .send(body);
  await db.pool.query("UPDATE survey_drafts SET owner_id=$1 WHERE id=(SELECT draft_id FROM boqs WHERE id=$2)", [actor, boq.boq_id]);
  const qid = randomUUID();
  const ver =
    Number(
      (
        await db.pool.query(
          "SELECT max(version) AS v FROM quotation_versions WHERE boq_revision_id=$1",
          [issued.boq_revision_id],
        )
      ).rows[0].v,
    ) + 1;
  await db.pool.query(
    "INSERT INTO quotation_versions(id,pricing_id,boq_revision_id,version,number,snapshot,fingerprint,request_key,created_by) SELECT $1,pricing_id,boq_revision_id,$2,$3,snapshot,fingerprint,$4,$5 FROM quotation_versions WHERE id=$6",
    [qid, ver, "EXTERNAL-CHAT-TEST", randomUUID(), actor, issued.id],
  );
  const endpoint = `/api/coordinator/quotations/${qid}/external-approval`;
  const evidence = {
    approver: "Director",
    comments: "Exact test version approved on WhatsApp",
    evidenceIds: [randomUUID()],
    confirmed: true,
  };
  await post(endpoint, evidence).expect(403);
  const upload = (
    await post("/api/survey-uploads", {
      filename: "approval.png",
      mime: "image/png",
      base64: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]).toString(
        "base64",
      ),
    }).expect(201)
  ).body;
  evidence.evidenceIds = [upload.id];
  await post(endpoint, evidence).expect(201); // Prior Management instruction approves the saved version without another wait.
  await post("/api/coordinator/events", {
    quotationId: qid,
    kind: "Changes requested",
    notes: "Return for test",
  }).expect(403); // Management-only return decisions stay protected; within-allowance approval is delegated.
  await post(endpoint, { ...evidence, confirmed: false }).expect(400);
  await post(endpoint, { ...evidence, evidenceIds: [] }).expect(400);
  await post(endpoint, evidence).expect(409);
  const read = (
    await request(app)
      .get(`/api/commercial/quotations/${qid}`)
      .set("Cookie", ck)
      .expect(200)
  ).body;
  assert.equal(read.workflow_status, "Approved");
  assert.equal(read.external_approval.approver, "Director");
  assert.equal(read.external_approval.evidence[0].id, upload.id);
  await request(app)
    .get(`/api/boqs/uploads/${upload.id}`)
    .set("Cookie", cookie)
    .expect(200);
  await assert.rejects(
    db.pool.query(
      "UPDATE external_document_approvals SET approver='changed' WHERE quotation_id=$1",
      [qid],
    ),
    /immutable/i,
  );
  const oldInput = (
    await db.pool.query("SELECT input FROM ipo_submissions LIMIT 1")
  ).rows[0].input;
  const input = {
    ...oldInput,
    quotationId: qid,
    poNumber: "EXTERNAL-IPO-TEST",
  };
  const preview = (await post("/api/orders/preview", input).expect(200)).body;
  const submission = (
    await post("/api/orders/submissions", {
      input,
      fingerprint: preview.fingerprint,
      requestKey: randomUUID(),
    }).expect(201)
  ).body;
  const ipoEndpoint = `/api/orders/submissions/${submission.id}/external-approval`;
  await post(ipoEndpoint, {
    ...evidence,
    evidenceIds: [randomUUID()],
    requestKey: randomUUID(),
  }).expect(403);
  await post(`/api/orders/submissions/${submission.id}/approve`, {
    requestKey: randomUUID(),
  }).expect(403);
  const ipo = (
    await post(ipoEndpoint, { ...evidence, requestKey: randomUUID() }).expect(
      201,
    )
  ).body;
  assert.equal(ipo.snapshot.approvalChannel, "WhatsApp");
  assert.equal(ipo.snapshot.claimedApprover, "Director");
  assert.equal(
    ipo.snapshot.allocation.total,
    preview.snapshot.allocation.total,
  );
  assert.equal(
    (
      await db.pool.query(
        "SELECT count(*)::int AS n FROM external_document_approvals WHERE submission_id=$1",
        [submission.id],
      )
    ).rows[0].n,
    1,
  );
});

test('saved discount-in-price revisions retain six-format PDFs and convert to IPO without a second discount', async () => {
  const {OrdersRepository}=await import('../server/orders/repository.js');
  const {orderSchema}=await import('../server/orders/schema.js');
  const {CommercialRepository}=await import('../server/commercial/repository.js');
  for(const presentation of ['No Breakup','Basic Breakup','Full Breakup'] as const){
    for(const taxMode of ['Tax Included','Show Sales Tax Separately'] as const){
      const pi={...inputs(),presentation,taxMode,discountMode:'Custom',discountPercent:'0'};
      const pp=(await post('/pricing/preview',pi).expect(200)).body;
      const ps=(await post('/pricing',{...pi,fingerprint:pp.fingerprint,requestKey:randomUUID()}).expect(201)).body;
      const latest=(await db.pool.query('SELECT id FROM quotation_versions WHERE boq_revision_id=$1 ORDER BY version DESC LIMIT 1',[boq.id])).rows[0];
      const qi={pricingId:ps.id,revisionRequestId:await commercialRevision(latest.id),quotedDate:'2026-10-23',validity:'7 Days',proposedBy:'Atif Hameed',discount:'11800',includeDiscountInSellingPrice:true,acknowledgePriceChange:true};
      const qp=(await post('/quotations/preview',qi).expect(200)).body;
      const saved=await new CommercialRepository(db.pool).quotationSave(adminId,quotationSchema.parse(qi),qp.fingerprint,randomUUID());
      assert.equal(saved.snapshot.input.includeDiscountInSellingPrice,true);
      const variants=await new CommercialRepository(db.pool).quotationVariants(adminId,saved.id);
      assert.equal(variants.variants.length,6);
      for(const variant of variants.variants)assert.equal(variant.snapshot.footer.at(-1)!.amount,saved.snapshot.footer.at(-1)!.amount);
      const order=await new OrdersRepository(db.pool).preview(adminId,orderSchema.parse({quotationId:saved.id,evidenceType:'Written approval',evidenceNotes:'Read-only discount-in-price regression',orderDate:'2026-10-23',invoiceCompany:'PZES (PVT Ltd)',salesPerson:'Atif Hameed',customerAccepted:true}),db.pool,true);
      assert.equal(order.snapshot.allocation.total,saved.snapshot.footer.at(-1)!.amount);
      assert.equal(order.snapshot.allocation.originalDiscount,'0.00');
      assert.equal(order.snapshot.peachtree.ipoPayable,saved.snapshot.footer.at(-1)!.amount);
    }
  }
});

