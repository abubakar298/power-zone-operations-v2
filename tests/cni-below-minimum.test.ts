import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { testDatabase } from "./database.js";
import { createApp } from "../server/app.js";
import { readConfig } from "../server/config.js";
import { digest, newToken } from "../server/auth/crypto.js";
import { NotificationsRepository } from "../server/notifications/repository.js";

// Owner request, 22 December 2026: Coordination may send a C&I price below PKR 15,500,000 per cabinet. Management is
// told, and only Management can approve it, in the portal.
test("A C&I price below the minimum is saved, flagged to Management and approved only by Management", async () => {
  const db = await testDatabase();
  try {
    const origin = "http://localhost:3000";
    const app = createApp(db.pool, readConfig({ NODE_ENV: "test", APP_ORIGIN: origin, DATABASE_URL: db.url, ADMIN_SETUP_TOKEN: "cni-below-minimum-setup-token-1234567" }));
    const users: Record<string, { cookie: string; csrf: string; id: string }> = {};
    for (const role of ["Coordinator", "Management"]) {
      const id = randomUUID(), token = newToken(), csrf = randomUUID();
      await db.pool.query("INSERT INTO users(id,email,display_name,password_hash,role) VALUES($1,$2,$3,'test-only',$4)", [id, `${role.toLowerCase()}@example.test`, role, role]);
      await db.pool.query("INSERT INTO auth_sessions(token_hash,user_id,csrf_token,expires_at) VALUES($1,$2,$3,now()+interval '1 hour')", [digest(token), id, csrf]);
      users[role] = { cookie: `pz_session=${token}`, csrf, id };
    }
    const post = (path: string, body: object, role = "Coordinator") => request(app).post(`/api${path}`).set("Cookie", users[role].cookie).set("Origin", origin).set("X-CSRF-Token", users[role].csrf).send(body);
    const task = async (id: string, role = "Coordinator") => (await request(app).get(`/api/coordinator${role === "Management" ? "?scope=team" : ""}`).set("Cookie", users[role].cookie).expect(200)).body.tasks.find((t: any) => t.id === id);
    const base = { siteCode: "LOW-1", customerId: 3, siteName: "Below minimum site", quantity: 1, presentation: "Inclusive" };

    const low = (await post("/cni", { ...base, discount: "1500000" }).expect(201)).body;
    const atMinimum = (await post("/cni", { ...base, siteCode: "MIN-1", discount: "1000000" }).expect(201)).body;
    assert.equal(low.snapshot.pricing.payable, "15000000.00");
    assert.equal(low.snapshot.pricing.belowMinimumPrice, true);

    // Both lists show the mark and the discount.
    for (const role of ["Coordinator", "Management"]) {
      const listed = await task(low.id, role);
      assert.deepEqual([listed.stage, listed.belowMinimumPrice, listed.documentAmount, listed.discountAmount, listed.discountPercent], ["Quotation approval", true, "15000000.00", "1500000.00", "9.09"]);
    }
    assert.equal((await task(atMinimum.id)).belowMinimumPrice, undefined);

    // The bell and email reference tell Management, without the price.
    await db.pool.query("UPDATE notification_settings SET activated_at=now()-interval '1 hour'");
    await new NotificationsRepository(db.pool).sync();
    const reference = async (id: string) => (await db.pool.query("SELECT reference FROM notifications WHERE user_id=$1 AND entity_key=$2 AND kind='Approval requested'", [users.Management.id, `cni:${id}`])).rows[0].reference;
    assert.match(await reference(low.id), /^BELOW MINIMUM PRICE \| /);
    assert.doesNotMatch(await reference(low.id), /15000000|15,000,000/);
    assert.doesNotMatch(await reference(atMinimum.id), /BELOW MINIMUM/);

    // Atif cannot approve it, by review or by recording a WhatsApp instruction; at the minimum the latter still works.
    const upload = randomUUID();
    await db.pool.query("INSERT INTO survey_uploads(id,owner_id,filename,mime,size,sha256,content) VALUES($1,$2,'approval.png','image/png',9,'isolated-hash',$3)", [upload, users.Coordinator.id, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0])]);
    const instruction = { channel: "WhatsApp", approver: "Management", comments: "Management instructed this exact price", evidenceIds: [upload], confirmed: true };
    await post(`/cni/${low.id}/review`, { versionId: low.versionId, action: "Approved", remarks: "" }).expect(403);
    const refused = await post(`/cni/${low.id}/versions/${low.versionId}/external-approval`, instruction).expect(422);
    assert.match(refused.body.message, /Only Management can approve/);
    await post(`/cni/${atMinimum.id}/versions/${atMinimum.versionId}/external-approval`, instruction).expect(201);
    // Not approved, so it cannot be sent to the customer.
    const send = { cniVersionId: low.versionId, recipient: "Customer", notes: "Trying to send", confirmed: true };
    assert.ok((await post("/coordinator/dispatch", send)).status >= 400);

    await post(`/cni/${low.id}/review`, { versionId: low.versionId, action: "Approved", remarks: "Approved at this price" }, "Management").expect(200);
    assert.equal((await task(low.id)).stage, "Approved quotations awaiting send");
    await post("/coordinator/dispatch", send).expect(201);
  } finally { await db.close(); }
});
