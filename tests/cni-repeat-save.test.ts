import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { testDatabase } from "./database.js";
import { createApp } from "../server/app.js";
import { readConfig } from "../server/config.js";
import { digest, newToken } from "../server/auth/crypto.js";

// A C&I quotation saved twice (double click, retry, or pressing "Save" again because nothing seemed to happen)
// must not make extra versions; a reviewed survey holds one C&I quotation and leaves Design Review once it has one.
test("C&I save is idempotent per request key and a survey can create only one C&I quotation", async () => {
  const db = await testDatabase();
  try {
    const origin = "http://localhost:3000";
    const app = createApp(db.pool, readConfig({ NODE_ENV: "test", APP_ORIGIN: origin, DATABASE_URL: db.url, ADMIN_SETUP_TOKEN: "cni-repeat-save-setup-token-12345678" }));
    const users: Record<string, { cookie: string; csrf: string; id: string }> = {};
    for (const role of ["Coordinator", "OtherCoordinator", "Management"]) {
      const id = randomUUID(), token = newToken(), csrf = randomUUID();
      await db.pool.query("INSERT INTO users(id,email,display_name,password_hash,role) VALUES($1,$2,$3,'test-only',$4)", [id, `${role.toLowerCase()}@example.test`, role, role === "OtherCoordinator" ? "Coordinator" : role]);
      await db.pool.query("INSERT INTO auth_sessions(token_hash,user_id,csrf_token,expires_at) VALUES($1,$2,$3,now()+interval '1 hour')", [digest(token), id, csrf]);
      users[role] = { cookie: `pz_session=${token}`, csrf, id };
    }
    const post = (path: string, body: object, role = "Coordinator") => request(app).post(`/api${path}`).set("Cookie", users[role].cookie).set("Origin", origin).set("X-CSRF-Token", users[role].csrf).send(body);
    const versions = async (id: string) => Number((await db.pool.query("SELECT count(*) FROM cni_proposal_versions WHERE proposal_id=$1", [id])).rows[0].count);
    const base = { siteCode: "REPEAT-1", customerId: 3, siteName: "Repeat save C&I site", quantity: 2, presentation: "Inclusive", discount: "0" };

    // 1. Same request key twice: one quotation, the second answer is the first one's.
    const key = randomUUID();
    const first = (await post("/cni", { ...base, requestKey: key }).expect(201)).body;
    const again = (await post("/cni", { ...base, requestKey: key }).expect(200)).body;
    assert.equal(again.id, first.id);
    assert.equal(again.versionId, first.versionId);
    assert.equal(again.repeated, true);
    assert.equal(await versions(first.id), 1);
    assert.equal(Number((await db.pool.query("SELECT count(*) FROM cni_proposals WHERE customer_id=3 AND id=$1", [first.id])).rows[0].count), 1);
    // Another user cannot reuse someone else's key to read their quotation.
    await post("/cni", { ...base, requestKey: key }, "OtherCoordinator").expect(409);

    // 2. A revision repeated with the same key makes one new version, not two.
    const reviseKey = randomUUID();
    const revision = { ...base, discount: "100000", proposalId: first.id, expectedVersion: 1, requestKey: reviseKey };
    const revised = (await post("/cni", revision).expect(201)).body;
    assert.equal(revised.version, 2);
    const repeatedRevision = (await post("/cni", revision).expect(200)).body;
    assert.equal(repeatedRevision.versionId, revised.versionId);
    assert.equal(await versions(first.id), 2);
    // Without a key, the existing version check still refuses a stale second revision.
    await post("/cni", { ...base, proposalId: first.id, expectedVersion: 1 }).expect(409);
    assert.equal(await versions(first.id), 2);

    // 3. From a reviewed survey: linked in the same save, and a second quotation for the survey is refused.
    const recordId = randomUUID();
    await db.pool.query(
      `INSERT INTO project_workflow_records(id,customer_id,site_name,site_code,route,stage,coordinator_id,data,request_key,created_by)
       VALUES($1,3,'Survey C&I site','SURV-CNI-1','survey-quote','design_handed_off',$2,'{"technicalVerifiedAt":"2026-12-01"}',$3,$2)`,
      [recordId, users.Coordinator.id, randomUUID()],
    );
    const listed = async () => {
      const list = (await request(app).get("/api/project-workflow?department=coordination").set("Cookie", users.Coordinator.cookie).expect(200)).body;
      const rows = list.records ?? list;
      assert.ok(Array.isArray(rows));
      return rows.some((r: any) => r.id === recordId);
    };
    assert.equal(await listed(), true);
    const surveyBase = { ...base, siteCode: "SURV-CNI-1", siteName: "Survey C&I site", workflowRecordId: recordId };
    await post("/cni", { ...surveyBase, requestKey: randomUUID() }, "OtherCoordinator").expect(404);
    const fromSurvey = (await post("/cni", { ...surveyBase, requestKey: randomUUID() }).expect(201)).body;
    const linked = (await db.pool.query("SELECT version,data FROM project_workflow_records WHERE id=$1", [recordId])).rows[0];
    assert.equal(linked.data.cniProposalId, fromSurvey.id);
    assert.equal(linked.version, 2);
    const event = (await db.pool.query("SELECT action FROM project_workflow_events WHERE record_id=$1", [recordId])).rows;
    assert.deepEqual(event.map((e) => e.action), ["link-cni-quotation"]);
    const refused = await post("/cni", { ...surveyBase, requestKey: randomUUID() }).expect(409);
    assert.match(refused.body.message, new RegExp(`already created for this survey`));
    assert.match(refused.body.message, new RegExp(fromSurvey.number.replace(/[()]/g, "\\$&")));
    assert.equal(Number((await db.pool.query("SELECT count(*) FROM cni_proposal_versions v JOIN cni_proposals p ON p.id=v.proposal_id WHERE v.snapshot->>'siteCode'='SURV-CNI-1'")).rows[0].count), 1);
    // The survey's own customer and site code are used, and a revision cannot re-link a survey.
    await post("/cni", { ...surveyBase, proposalId: fromSurvey.id, expectedVersion: 1 }).expect(400);

    // 4. The linked survey leaves the Coordination list (it is followed on the C&I quotation task instead).
    assert.equal(await listed(), false);

    // 5. Once approved and sent, Confirm Sale reuses the survey's record and moves it to customer follow-up.
    await post(`/cni/${fromSurvey.id}/review`, { versionId: fromSurvey.versionId, action: "Approved", remarks: "Approved" }, "Management").expect(200);
    await post("/coordinator/dispatch", { cniVersionId: fromSurvey.versionId, recipient: "Customer", notes: "Sent", confirmed: true }).expect(201);
    const adopted = (await post("/project-workflow/adopt-cabinet", { proposalId: fromSurvey.id }).expect(200)).body;
    assert.equal(adopted.id, recordId);
    const moved = (await db.pool.query("SELECT stage,version FROM project_workflow_records WHERE id=$1", [recordId])).rows[0];
    assert.deepEqual(moved, { stage: "customer_tracking", version: 3 });
    assert.equal((await post("/project-workflow/adopt-cabinet", { proposalId: fromSurvey.id }).expect(200)).body.id, recordId);
    assert.equal((await db.pool.query("SELECT version FROM project_workflow_records WHERE id=$1", [recordId])).rows[0].version, 3);
  } finally {
    await db.close();
  }
});
