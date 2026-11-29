import { before, after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { createApp } from "../server/app.js";
import { readConfig } from "../server/config.js";
import { testDatabase } from "./database.js";
import { hashPassword } from "../server/auth/crypto.js";

// Every signed-in user can change their own password (owner, 29 Nov 2026).
const origin = "http://localhost:3000";
const oldPassword = "shared by admin 2026!";
const newPassword = "only I know this one 77";
let db: Awaited<ReturnType<typeof testDatabase>>;
let app: ReturnType<typeof createApp>;
before(async () => {
  db = await testDatabase();
  app = createApp(
    db.pool,
    readConfig({ NODE_ENV: "test", APP_ORIGIN: origin, DATABASE_URL: db.url, ADMIN_SETUP_TOKEN: "test-setup-key-for-isolated-tests-only" }),
  );
});
after(async () => {
  await db?.close();
});
beforeEach(async () => {
  await db.pool.query("DELETE FROM auth_sessions");
  await db.pool.query("DELETE FROM auth_rate_limits");
});

async function addUser(role: string) {
  const email = `${role.toLowerCase().replace(/\s+/g, "-")}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.test`;
  await db.pool.query(
    "INSERT INTO users (id,email,display_name,password_hash,role) VALUES (gen_random_uuid(),$1,$2,$3,$4)",
    [email, `${role} user`, await hashPassword(oldPassword), role],
  );
  return email;
}
const post = (path: string, body: object) => request(app).post(path).set("Origin", origin).send(body);
async function login(email: string, password: string) {
  const r = await post("/api/auth/login", { email, password }).expect(200);
  return { cookie: r.headers["set-cookie"][0].split(";")[0] as string, csrf: r.body.csrfToken as string };
}
const change = (s: { cookie: string; csrf: string }, body: object) =>
  post("/api/auth/change-password", body).set("Cookie", s.cookie).set("X-CSRF-Token", s.csrf);
const stillSignedIn = async (s: { cookie: string }) =>
  (await request(app).get("/api/auth/session").set("Cookie", s.cookie)).status === 200;

test("a user changes their own password, every session ends, and only the new password signs in", async () => {
  const email = await addUser("Accounts");
  const laptop = await login(email, oldPassword);
  const phone = await login(email, oldPassword);
  const { rows: [{ password_hash: storedBefore }] } = await db.pool.query("SELECT password_hash FROM users WHERE email=$1", [email]);

  // Not signed in, or without the CSRF token: refused.
  await post("/api/auth/change-password", { currentPassword: oldPassword, newPassword, confirmPassword: newPassword }).expect(401);
  await post("/api/auth/change-password", { currentPassword: oldPassword, newPassword, confirmPassword: newPassword }).set("Cookie", laptop.cookie).expect(403);

  const wrong = await change(laptop, { currentPassword: "not my password at all", newPassword, confirmPassword: newPassword }).expect(400);
  assert.equal(wrong.body.message, "Your current password is incorrect.");
  const mismatch = await change(laptop, { currentPassword: oldPassword, newPassword, confirmPassword: `${newPassword}x` }).expect(400);
  assert.match(mismatch.body.message, /do not match/);
  const short = await change(laptop, { currentPassword: oldPassword, newPassword: "short", confirmPassword: "short" }).expect(400);
  assert.match(short.body.message, /at least 12 characters/);
  const same = await change(laptop, { currentPassword: oldPassword, newPassword: oldPassword, confirmPassword: oldPassword }).expect(400);
  assert.match(same.body.message, /different from your current password/);
  // Failed attempts change nothing and keep both sessions.
  const { rows: [{ password_hash: storedAfterFailures }] } = await db.pool.query("SELECT password_hash FROM users WHERE email=$1", [email]);
  assert.equal(storedAfterFailures, storedBefore);
  assert.equal(await stillSignedIn(laptop), true);
  assert.equal(await stillSignedIn(phone), true);

  const ok = await change(laptop, { currentPassword: oldPassword, newPassword, confirmPassword: newPassword }).expect(200);
  assert.match(ok.body.message, /Sign in again with your new password/);
  assert.doesNotMatch(JSON.stringify(ok.body), new RegExp(newPassword));
  assert.match(String(ok.headers["set-cookie"]?.[0] ?? ""), /Expires=Thu, 01 Jan 1970/);

  // This session and the other device are both signed out.
  assert.equal(await stillSignedIn(laptop), false);
  assert.equal(await stillSignedIn(phone), false);
  const userId = (await db.pool.query("SELECT id FROM users WHERE email=$1", [email])).rows[0].id;
  assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM auth_sessions WHERE user_id=$1", [userId])).rows[0].n, 0);

  // Old password no longer works; the new one does.
  await post("/api/auth/login", { email, password: oldPassword }).expect(401);
  const fresh = await login(email, newPassword);
  assert.equal(await stillSignedIn(fresh), true);

  // The audit trail records the change, never the password.
  const audit = await db.pool.query("SELECT action FROM audit_log WHERE user_id=$1 AND action='auth.password_changed'", [userId]);
  assert.equal(audit.rowCount, 1);
  const events = await db.pool.query("SELECT kind,detail FROM security_events WHERE user_id=$1 AND kind LIKE 'password-change%' ORDER BY created_at", [userId]);
  assert.deepEqual(events.rows.map((r) => r.kind), ["password-change.failed", "password-change.failed", "password-change.failed", "password-change.failed", "password-change"]);
  const logged = JSON.stringify(events.rows) + JSON.stringify((await db.pool.query("SELECT * FROM audit_log WHERE user_id=$1", [userId])).rows);
  assert.doesNotMatch(logged, new RegExp(oldPassword));
  assert.doesNotMatch(logged, new RegExp(newPassword));
});

test("every role can change its own password", async () => {
  for (const role of ["Admin", "Management", "Accounts", "Inventory", "Operations", "Coordinator", "Design", "Employee", "IT Support"]) {
    const email = await addUser(role);
    const s = await login(email, oldPassword);
    await change(s, { currentPassword: oldPassword, newPassword, confirmPassword: newPassword }).expect(200);
    await post("/api/auth/login", { email, password: oldPassword }).expect(401);
    await login(email, newPassword);
  }
});

test("repeated password-change attempts are throttled", async () => {
  const email = await addUser("Operations");
  const s = await login(email, oldPassword);
  for (let i = 0; i < 10; i++)
    await change(s, { currentPassword: "wrong password guess", newPassword, confirmPassword: newPassword }).expect(400);
  await change(s, { currentPassword: oldPassword, newPassword, confirmPassword: newPassword }).expect(429);
  await login(email, oldPassword);
});
