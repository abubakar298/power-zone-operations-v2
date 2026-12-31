import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { testDatabase } from "./database.js";
import { createApp } from "../server/app.js";
import { readConfig } from "../server/config.js";
import { digest, newToken } from "../server/auth/crypto.js";

// Crystal Feeds (31 December 2026): two C&I quotations for one site, one with and one without GST. Only one could
// reach Confirm Sale, so a second new quotation for the same customer, site name and site code is refused.
test("a second C&I quotation for the same customer, site name and code is refused while the first is open", async () => {
  const db = await testDatabase();
  try {
    const origin = "http://localhost:3000";
    const app = createApp(db.pool, readConfig({ NODE_ENV: "test", APP_ORIGIN: origin, DATABASE_URL: db.url, ADMIN_SETUP_TOKEN: "cni-one-per-site-setup-token-123456" }));
    const users: Record<string, { cookie: string; csrf: string; id: string }> = {};
    for (const role of ["Coordinator", "OtherCoordinator", "Management"]) {
      const id = randomUUID(), token = newToken(), csrf = randomUUID();
      await db.pool.query("INSERT INTO users(id,email,display_name,password_hash,role) VALUES($1,$2,$3,'test-only',$4)", [id, `${role.toLowerCase()}@example.test`, role, role === "OtherCoordinator" ? "Coordinator" : role]);
      await db.pool.query("INSERT INTO auth_sessions(token_hash,user_id,csrf_token,expires_at) VALUES($1,$2,$3,now()+interval '1 hour')", [digest(token), id, csrf]);
      users[role] = { cookie: `pz_session=${token}`, csrf, id };
    }
    const post = (path: string, body: object, role = "Coordinator") => request(app).post(`/api${path}`).set("Cookie", users[role].cookie).set("Origin", origin).set("X-CSRF-Token", users[role].csrf).send(body);
    const count = async () => Number((await db.pool.query("SELECT count(*) FROM cni_proposals")).rows[0].count);
    const base = { siteCode: "CF-1", customerId: 3, siteName: "Crystal Feeds", quantity: 2, presentation: "Inclusive", discount: "0" };

    const first = (await post("/cni", { ...base, requestKey: randomUUID() }).expect(201)).body;
    const before = await count();

    // The same site again, with other GST wording, capitals or spaces, or by another coordinator: refused, nothing saved.
    for (const [body, role] of [
      [{ ...base, presentation: "Separate" }, "Coordinator"],
      [{ ...base, siteCode: "cf-1", siteName: "  crystal   FEEDS " }, "Coordinator"],
      [base, "OtherCoordinator"],
    ] as const) {
      const refused = await post("/cni", { ...body, requestKey: randomUUID() }, role).expect(409);
      assert.ok(refused.body.message.includes(first.number), refused.body.message);
      assert.match(refused.body.message, /Revise/);
    }
    assert.equal(await count(), before);

    // Revising the first one is still the way to change it, also from with GST to without.
    const revised = (await post("/cni", { ...base, saleType: "Cash Deal", cashGstTreatment: "No GST added", proposalId: first.id, expectedVersion: 1, requestKey: randomUUID() }).expect(201)).body;
    assert.equal(revised.version, 2);

    // Another customer, another code or another site name is a different site.
    await post("/cni", { ...base, siteCode: "CF-2" }).expect(201);
    await post("/cni", { ...base, siteName: "Crystal Feeds Unit 2" }).expect(201);
    const other = (await db.pool.query("SELECT id FROM customers WHERE status='Active' AND id<>3 ORDER BY id LIMIT 1")).rows[0].id;
    await post("/cni", { ...base, customerId: other }).expect(201);

    // Two saves at the same moment make one quotation.
    const race = await Promise.all([1, 2].map(() => post("/cni", { ...base, siteCode: "RACE-1", requestKey: randomUUID() })));
    assert.deepEqual(race.map((r) => r.status).sort(), [201, 409]);

    // Once Management archives the first quotation, a new one can be made.
    await db.pool.query("INSERT INTO quotation_archive_events(id,cni_proposal_id,archived,created_by) VALUES($1,$2,true,$3)", [randomUUID(), first.id, users.Management.id]);
    const second = (await post("/cni", base).expect(201)).body;
    await post("/cni", base).expect(409);

    // A finished sale (IPO made) or a declined one no longer blocks a new order for the site.
    const recordId = randomUUID();
    await db.pool.query(
      `INSERT INTO project_workflow_records(id,customer_id,site_name,site_code,route,stage,coordinator_id,data,request_key,created_by)
       VALUES($1,3,'Crystal Feeds','CF-1','quick-quote','customer_tracking',$2,$3,$4,$2)`,
      [recordId, users.Coordinator.id, { cniProposalId: second.id }, randomUUID()],
    );
    await post("/cni", base).expect(409);
    await db.pool.query("UPDATE project_workflow_records SET stage='issued' WHERE id=$1", [recordId]);
    await post("/cni", base).expect(201);
  } finally {
    await db.close();
  }
});
