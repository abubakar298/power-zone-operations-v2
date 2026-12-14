import { HttpError } from "../http/errors.js";
import type { Pool, PoolClient } from "pg";
import { transaction } from "../db/transaction.js";
import { securityEvent } from "../security/events.js";

export interface User {
  id: string;
  email: string;
  display_name: string;
  restrictedCostAccess?: boolean;
  supportAccess?: boolean;
  role:
    | "Admin"
    | "Management"
    | "Employee"
    | "Coordinator"
    | "Operations"
    | "Inventory"
    | "Accounts"
    | "Design"
    | "IT Support";
}
export interface StoredUser extends User {
  password_hash: string;
  active: boolean;
  email_verified_at?: Date | null;
}
export interface Session {
  user: User;
  csrfToken: string;
  expiresAt: Date;
  tokenHash: string;
  lastActivityAt?: Date;
  reauthAt?: Date | null;
}

export class AuthRepository {
  constructor(private pool: Pool) {}

  private requireManagement(user: User) {
    if (!['Admin','Management','IT Support'].includes(user.role)) throw new HttpError(403,'Management or IT Support access is required to open a department account.');
  }
  async departmentUsers(principal: User) {
    this.requireManagement(principal);
    return (await this.pool.query<User>(`SELECT id,email,display_name,role,EXISTS(SELECT 1 FROM restricted_cost_access a WHERE a.user_id=users.id) AS "restrictedCostAccess" FROM users WHERE active AND (role IN ('Coordinator','Design','Accounts','Operations','Inventory') OR (role='Management' AND $1)) ORDER BY display_name,id`,[principal.role==='IT Support'])).rows;
  }
  async departmentUser(principal: User, id: string) {
    this.requireManagement(principal);
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError(400,'Select an active department user.');
    const user=(await this.departmentUsers(principal)).find(u=>u.id===id);
    if(!user)throw new HttpError(403,'This department user is inactive or unavailable.');
    return principal.role==='IT Support'?{...user,supportAccess:true,restrictedCostAccess:false}:user;
  }
  async departmentAudit(principal: User, target: User|null, details: Record<string,unknown>) {
    this.requireManagement(principal);
    await this.pool.query('INSERT INTO audit_log(user_id,action) VALUES($1,$2)',[principal.id,'management.department-view:'+JSON.stringify({actingUserId:target?.id??null,actingRole:target?.role??null,...details})]);
  }

  async setupRequired() {
    const r = await this.pool.query(
      "SELECT completed_at FROM admin_bootstrap WHERE singleton = true",
    );
    if (r.rowCount !== 1) throw new Error("Missing admin bootstrap migration");
    return r.rows[0].completed_at === null;
  }

  async bootstrap(user: StoredUser) {
    return transaction(this.pool, async (client) => {
      const row = await client.query(
        "SELECT completed_at FROM admin_bootstrap WHERE singleton = true FOR UPDATE",
      );
      if (row.rowCount !== 1)
        throw new Error("Missing admin bootstrap migration");
      if (row.rows[0].completed_at !== null) return false;
      await client.query(
        `INSERT INTO users (id, email, display_name, password_hash, role)
        VALUES ($1,$2,$3,$4,'Admin')`,
        [user.id, user.email, user.display_name, user.password_hash],
      );
      await client.query(
        "UPDATE admin_bootstrap SET completed_at = now() WHERE singleton = true",
      );
      await this.audit(client, user.id, "admin.setup");
      return true;
    });
  }

  async findUser(email: string) {
    const result = await this.pool.query<StoredUser>(
      `SELECT id, email, display_name, role, password_hash, active, email_verified_at,EXISTS(SELECT 1 FROM restricted_cost_access a WHERE a.user_id=users.id) AS "restrictedCostAccess" FROM users WHERE email = $1`,
      [email],
    );
    return result.rows[0];
  }

  async createSession(
    userId: string,
    tokenHash: string,
    csrf: string,
    hours: number,
    oldTokenHash?: string,
    expectedPasswordHash?: string,
  ) {
    return transaction(this.pool, async (client) => {
      const current = await client.query<StoredUser>(
        "SELECT active,password_hash FROM users WHERE id=$1 FOR UPDATE",
        [userId],
      );
      if (
        !current.rows[0]?.active ||
        (expectedPasswordHash &&
          current.rows[0].password_hash !== expectedPasswordHash)
      )
        throw new HttpError(401, "Email or password is incorrect.");
      if (oldTokenHash)
        await client.query("DELETE FROM auth_sessions WHERE token_hash = $1", [
          oldTokenHash,
        ]);
      const r = await client.query<{ expires_at: Date }>(
        `INSERT INTO auth_sessions (user_id,token_hash,csrf_token,expires_at)
        VALUES ($1,$2,$3,now() + $4 * interval '1 hour') RETURNING expires_at`,
        [userId, tokenHash, csrf, hours],
      );
      await this.audit(client, userId, "auth.login");
      return r.rows[0].expires_at;
    });
  }

  async getSession(tokenHash: string): Promise<Session | undefined> {
    const r = await this.pool.query<
      User & { csrf_token: string; expires_at: Date; last_activity_at: Date; reauth_at: Date | null }
    >(
      `SELECT u.id,u.email,u.display_name,u.role,EXISTS(SELECT 1 FROM restricted_cost_access a WHERE a.user_id=u.id) AS "restrictedCostAccess",s.csrf_token,s.expires_at,s.last_activity_at,s.reauth_at
      FROM auth_sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > now() AND u.active = true`,
      [tokenHash],
    );
    if (!r.rows[0]) return undefined;
    const { csrf_token, expires_at, last_activity_at, reauth_at, ...user } = r.rows[0];
    return { user, csrfToken: csrf_token, expiresAt: expires_at, tokenHash, lastActivityAt: last_activity_at, reauthAt: reauth_at };
  }

  /** Real activity keeps a session alive; background refreshes do not (Moaz, 24 Oct 2026). */
  async touchSession(tokenHash: string) {
    await this.pool.query("UPDATE auth_sessions SET last_activity_at=now() WHERE token_hash=$1 AND last_activity_at < now() - interval '20 seconds'", [tokenHash]);
  }
  /** The password was entered again just now (before a money approval). */
  async markReauth(tokenHash: string) {
    await this.pool.query("UPDATE auth_sessions SET reauth_at=now(), last_activity_at=now() WHERE token_hash=$1", [tokenHash]);
  }
  async logSecurity(...args: Parameters<typeof securityEvent> extends [unknown, ...infer R] ? R : never) {
    await securityEvent(this.pool, ...args);
  }

  async deleteSession(session: Session) {
    await transaction(this.pool, async (client) => {
      await client.query("DELETE FROM auth_sessions WHERE token_hash = $1", [
        session.tokenHash,
      ]);
      await this.audit(client, session.user.id, "auth.logout");
    });
  }

  async changePassword(userId: string, expectedHash: string, newHash: string) {
    await transaction(this.pool, async (client) => {
      const result = await client.query(
        "UPDATE users SET password_hash=$3 WHERE id=$1 AND password_hash=$2 AND active=true RETURNING id",
        [userId, expectedHash, newHash],
      );
      if (!result.rowCount)
        throw new HttpError(
          409,
          "Your account changed. Sign in again before changing your password.",
        );
      await client.query("DELETE FROM auth_sessions WHERE user_id=$1", [
        userId,
      ]);
      await this.audit(client, userId, "auth.password_changed");
    });
  }

  async consumeRateLimit(bucketHash: string, limit: number) {
    // Atomic upsert works across API processes and survives restarts.
    const r = await this.pool.query<{ attempts: number }>(
      `INSERT INTO auth_rate_limits (bucket_hash,attempts,reset_at)
      VALUES ($1,1,now()+interval '15 minutes') ON CONFLICT (bucket_hash) DO UPDATE SET
      attempts = CASE WHEN auth_rate_limits.reset_at <= now() THEN 1 ELSE auth_rate_limits.attempts+1 END,
      reset_at = CASE WHEN auth_rate_limits.reset_at <= now() THEN now()+interval '15 minutes' ELSE auth_rate_limits.reset_at END
      RETURNING attempts`,
      [bucketHash],
    );
    return r.rows[0].attempts <= limit;
  }

  async cleanup() {
    await this.pool.query(
      "DELETE FROM auth_sessions WHERE expires_at <= now()",
    );
    await this.pool.query(
      "DELETE FROM auth_rate_limits WHERE reset_at <= now()",
    );
  }

  private async audit(client: PoolClient, userId: string, action: string) {
    await client.query(
      "INSERT INTO audit_log (user_id,action) VALUES ($1,$2)",
      [userId, action],
    );
  }
}
