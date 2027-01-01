import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { testDatabase } from "./database.js";
import { createApp } from "../server/app.js";
import { readConfig } from "../server/config.js";
import { digest, newToken } from "../server/auth/crypto.js";
import { ProjectWorkflowRepository } from "../server/project-workflow/repository.js";

// Crystal Feeds (31 December 2026): a C&I quotation made while the site's survey request was still open could never
// reach Confirm Sale. The two are now linked, and a survey request that is not needed can be closed.
test("a C&I quotation is linked to the open survey request of its site, and a request can be closed", async () => {
  const db = await testDatabase();
  try {
    const origin = "http://localhost:3000";
    const app = createApp(db.pool, readConfig({ NODE_ENV: "test", APP_ORIGIN: origin, DATABASE_URL: db.url, ADMIN_SETUP_TOKEN: "cni-open-survey-setup-token-1234567" }));
    const users: Record<string, { cookie: string; csrf: string; id: string }> = {};
    for (const [name, role] of [["Coordinator", "Coordinator"], ["Other", "Coordinator"], ["Management", "Management"], ["Design", "Design"]]) {
      const id = randomUUID(), token = newToken(), csrf = randomUUID();
      await db.pool.query("INSERT INTO users(id,email,display_name,password_hash,role) VALUES($1,$2,$3,'test-only',$4)", [id, `${name.toLowerCase()}@example.test`, name, role]);
      await db.pool.query("INSERT INTO auth_sessions(token_hash,user_id,csrf_token,expires_at) VALUES($1,$2,$3,now()+interval '1 hour')", [digest(token), id, csrf]);
      users[name] = { cookie: `pz_session=${token}`, csrf, id };
    }
    const post = (path: string, body: object, as = "Coordinator") => request(app).post(`/api${path}`).set("Cookie", users[as].cookie).set("Origin", origin).set("X-CSRF-Token", users[as].csrf).send(body);
    const get = async (path: string, as = "Coordinator") => (await request(app).get(`/api${path}`).set("Cookie", users[as].cookie).expect(200)).body;
    const survey = async (code: string, stage = "survey_requested", data: object = { sentToDesignAt: "2026-12-08T13:21:45Z" }) => {
      const id = randomUUID();
      const site = (await db.pool.query("INSERT INTO sites(id,customer_id,name,code,status) SELECT max(id)+1,3,'Crystal Feeds',$1,'Active' FROM sites RETURNING id", [code])).rows[0].id;
      await db.pool.query(
        `INSERT INTO project_workflow_records(id,customer_id,site_id,site_name,site_code,route,stage,coordinator_id,data,request_key,created_by)
         VALUES($1,3,$2,'Crystal Feeds',$3,'survey-quote',$4,$5,$6,$7,$5)`,
        [id, site, code, stage, users.Coordinator.id, data, randomUUID()],
      );
      return id;
    };
    const row = async (id: string) => (await db.pool.query("SELECT stage,version,data FROM project_workflow_records WHERE id=$1", [id])).rows[0];
    const listed = async (id: string, department = "coordination") =>
      (await get(`/project-workflow?department=${department}`, department === "design" ? "Design" : "Coordinator")).records.some((r: any) => r.id === id);
    const base = { customerId: 3, siteName: "Crystal Feeds", quantity: 2, presentation: "Inclusive", discount: "0" };
    const quote = async (code: string) => (await post("/cni", { ...base, siteCode: code }).expect(201)).body;
    const approveAndSend = async (q: any) => {
      await post(`/cni/${q.id}/review`, { versionId: q.versionId, action: "Approved", remarks: "ok" }, "Management").expect(200);
      await post("/coordinator/dispatch", { cniVersionId: q.versionId, recipient: "Customer", notes: "Sent", confirmed: true }).expect(201);
    };
    const close = (id: string, version: number, as = "Coordinator", requestKey: string = randomUUID()) => post(`/project-workflow/${id}/close-request`, { version, requestKey, reason: "Customer does not need the survey" }, as);

    // 1. The form is told about the open request; saving links it and Design keeps its survey.
    const first = await survey("001");
    assert.equal((await get("/cni/open-survey?customerId=3&siteCode=001&siteName=crystal%20feeds")).survey.problem, null);
    assert.equal((await get("/cni/open-survey?customerId=3&siteCode=NONE")).survey, null);
    // The wrong site name, or another coordinator's request, is refused before anything is saved.
    assert.match((await post("/cni", { ...base, siteName: "Another site", siteCode: "001" }).expect(409)).body.message, /belongs to the open survey request of "Crystal Feeds"/);
    assert.match((await post("/cni", { ...base, siteCode: "001" }, "Other").expect(409)).body.message, /Coordinator/);
    const one = await quote("001");
    assert.equal(one.surveyLinked, "open");
    assert.deepEqual([(await row(first)).stage, (await row(first)).data.cniProposalId], ["survey_requested", one.id]);
    assert.equal(await listed(first), true);
    assert.equal(await listed(first, "design"), true);

    // 2. Confirm Sale asks first while the survey is unfinished, then goes on to the IPO on the same project.
    await approveAndSend(one);
    const asked = (await post("/project-workflow/adopt-cabinet", { proposalId: one.id }).expect(200)).body;
    assert.deepEqual(asked, { id: first, surveyOpen: true });
    assert.equal((await row(first)).stage, "survey_requested");
    assert.deepEqual((await post("/project-workflow/adopt-cabinet", { proposalId: one.id, surveyNotNeeded: true }).expect(200)).body, { id: first });
    assert.equal((await row(first)).stage, "customer_tracking");
    assert.equal(await listed(first, "design"), false);
    const repo = new ProjectWorkflowRepository(db.pool);
    const evidence = await repo.attach(users.Coordinator.id, first, { kind: "PO / confirmation", filename: "a.pdf", mime: "application/pdf", base64: Buffer.from("%PDF-1.4\n%%EOF").toString("base64") });
    await repo.action(users.Coordinator.id, first, { version: (await row(first)).version, requestKey: randomUUID(), action: "receipt", input: { reference: "WA-1", date: "2026-12-31", evidenceId: evidence.id, basisType: "cni", cniVersionId: one.versionId, confirmationType: "WhatsApp approval", reviewed: true, notes: "Test", saleDetails: { invoiceCompany: "PZES (PVT Ltd)", salesPerson: "Fixture", poNumber: "" } } });
    assert.equal((await row(first)).stage, "issued");

    // 3. A survey request made after the quotation is found at Confirm Sale (also the older sites).
    const two = await quote("002");
    await approveAndSend(two);
    const second = await survey("002");
    assert.deepEqual((await post("/project-workflow/adopt-cabinet", { proposalId: two.id }).expect(200)).body, { id: second, surveyOpen: true });
    assert.equal((await row(second)).data.cniProposalId, undefined);
    assert.equal((await post("/project-workflow/adopt-cabinet", { proposalId: two.id, surveyNotNeeded: true }).expect(200)).body.id, second);
    assert.deepEqual([(await row(second)).stage, (await row(second)).data.cniProposalId], ["customer_tracking", two.id]);

    // 4. A finished survey is linked too, and a site without a feasible solution is refused.
    const third = await survey("003", "design_handed_off", { designHandoffAt: "2026-12-10" });
    const three = await quote("003");
    assert.equal(three.surveyLinked, "finished");
    assert.equal(await listed(third), false);
    await approveAndSend(three);
    assert.deepEqual((await post("/project-workflow/adopt-cabinet", { proposalId: three.id }).expect(200)).body, { id: third });
    await survey("004", "design_handed_off", { designHandoffAt: "2026-12-10", noFeasibleSolution: { remarks: "Roof" } });
    assert.match((await post("/cni", { ...base, siteCode: "004" }).expect(409)).body.message, /no feasible solution/);

    // 5. Closing: only the request's own coordinator or Management, with a reason; the site is free again.
    const fifth = await survey("005");
    const five = await quote("005");
    const version = (await row(fifth)).version;
    await close(fifth, version, "Other").expect(404);
    await close(fifth, version, "Design").expect(403);
    await close(fifth, version - 1).expect(409);
    await post(`/project-workflow/${fifth}/close-request`, { version, requestKey: randomUUID(), reason: " " }).expect(400);
    const key = randomUUID();
    await close(fifth, version, "Coordinator", key).expect(200);
    assert.equal((await close(fifth, version, "Coordinator", key).expect(200)).body.repeated, true);
    const closed = await row(fifth);
    assert.equal(closed.stage, "declined");
    assert.equal(closed.data.cniProposalId, undefined);
    assert.equal(closed.data.requestClosed.reason, "Customer does not need the survey");
    assert.equal(await listed(fifth), false);
    assert.equal(await listed(fifth, "design"), false);
    assert.equal(Number((await db.pool.query("SELECT count(*) FROM project_workflow_events WHERE record_id=$1 AND action='close-request'", [fifth])).rows[0].count), 1);
    // Its quotation carries on with its own project.
    await approveAndSend(five);
    const own = (await post("/project-workflow/adopt-cabinet", { proposalId: five.id }).expect(200)).body;
    assert.notEqual(own.id, fifth);
    assert.equal(own.surveyOpen, undefined);

    // 6. Not once the survey team has it, nor after Design handed it off.
    await close(await survey("006", "survey_scheduled", { surveyDispatchId: randomUUID() }), 1).expect(409);
    await close(await survey("007", "design_handed_off", { designHandoffAt: "2026-12-10" }), 1).expect(409);
  } finally {
    await db.close();
  }
});
