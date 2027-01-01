import {teamAccessProfileSchema,teamProfileRole,type TeamAccessProfile} from '../../shared/team-access-profile.js';
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { transaction } from "../db/transaction.js";
import { HttpError } from "../http/errors.js";
import type { StoredUser, User } from "../auth/repository.js";
import { unseal, type EmailDelivery } from "../email/delivery.js";

type Purpose = "invite" | "reset" | "verify";
export interface AccountToken {
  id: string;
  purpose: Purpose;
  email: string;
  role: User["role"] | null;
  user_id: string | null;
  expires_at: Date;
  used_at: Date | null;
  revoked_at: Date | null;
}
const adminOnly = "Only an administrator can add or change an Admin account.";
export class AccountsRepository {
  constructor(private pool: Pool) {}
  private async lock(client: PoolClient) {
    await client.query(
      "SELECT singleton FROM admin_bootstrap WHERE singleton FOR UPDATE",
    );
  }
  private async actor(client: PoolClient, id: string, passwordHash: string, allowed: User["role"][] = ["Admin"]) {
    const r = await client.query<StoredUser>(
      "SELECT * FROM users WHERE id=$1 FOR UPDATE",
      [id],
    );
    const user = r.rows[0];
    if (
      !user?.active ||
      !allowed.includes(user.role) ||
      user.password_hash !== passwordHash
    )
      throw new HttpError(403, "Your account access changed. Sign in again.");
    return user.role;
  }
  private async audit(
    client: PoolClient,
    actor: string | null,
    action: string,
    target?: string,
  ) {
    await client.query(
      "INSERT INTO audit_log (user_id,action,target_user_id) VALUES ($1,$2,$3)",
      [actor, action, target ?? null],
    );
  }
  private async cancelTokens(
    client: PoolClient,
    where: string,
    params: unknown[],
  ) {
    const r = await client.query<{ id: string }>(
      `UPDATE account_tokens SET revoked_at=now() WHERE used_at IS NULL AND revoked_at IS NULL AND ${where} RETURNING id`,
      params,
    );
    if (r.rowCount)
      await client.query(
        "UPDATE email_outbox SET status='cancelled',encrypted_message=NULL WHERE id=ANY($1::uuid[]) AND status IN ('queued','failed')",
        [r.rows.map((t) => t.id)],
      );
  }
  async accessOptions(actorId:string){
    const actor=(await this.pool.query("SELECT role,active FROM users WHERE id=$1",[actorId])).rows[0];
    if(!actor?.active||!["Admin","Management"].includes(actor.role))throw new HttpError(403,"Administrator access required.");
    return {warehouses:await this.knownWarehouses(this.pool)};
  }
  private async knownWarehouses(c:Pool|PoolClient){return (await c.query("SELECT warehouse FROM inventory_warehouse_authority_current UNION SELECT warehouse FROM inventory_material_access UNION SELECT payload->>'warehouse' AS warehouse FROM inventory_warehouse_source_balances WHERE payload->>'warehouse' IS NOT NULL ORDER BY warehouse")).rows.map(r=>r.warehouse as string);}
  async list() {
    const users = await this.pool.query(
      `SELECT u.id,u.email,u.display_name,u.role,u.active,u.email_verified_at,u.created_at,
        (SELECT jsonb_build_object('kind',b.kind,'team',b.team,'extraTeams',COALESCE((SELECT jsonb_agg(q.team ORDER BY q.team) FROM operations_board_qc_regions q WHERE q.user_id=b.user_id AND b.kind='qc' AND q.team<>b.team),'[]'::jsonb)) FROM operations_board_access b WHERE b.user_id=u.id) AS operations_access,
        COALESCE((SELECT jsonb_agg(jsonb_build_object('warehouse',w.warehouse,'capability',w.capability) ORDER BY w.warehouse) FROM inventory_material_access w WHERE w.user_id=u.id),'[]'::jsonb) AS warehouse_access,
        EXISTS(SELECT 1 FROM procurement_access p WHERE p.user_id=u.id AND p.capability='buyer') AS procurement_buyer
       FROM users u ORDER BY u.created_at,u.id`,
    );
    const invitations = await this.pool
      .query(`SELECT t.id,t.email,t.role,t.expires_at,o.status AS delivery_status FROM account_tokens t JOIN email_outbox o ON o.id=t.id
      WHERE t.purpose='invite' AND t.used_at IS NULL AND t.revoked_at IS NULL ORDER BY t.created_at DESC`);
    return { users: users.rows, invitations: invitations.rows };
  }
  async createDirect(input: {
    email: string;
    displayName: string;
    role: User["role"];
    passwordHash: string;
    actorId: string;
    actorHash: string;
    scopedAccess?:TeamAccessProfile;
  }) {
    return transaction(this.pool, async (c) => {
      await this.lock(c);
      const actorRole=await this.actor(c, input.actorId, input.actorHash, ["Admin", "Management"]);
      if(actorRole==="Management"&&input.role==="Admin")throw new HttpError(403,adminOnly);
      const profile=input.scopedAccess?teamAccessProfileSchema.parse(input.scopedAccess):undefined;
      if(profile&&teamProfileRole(profile)!==input.role)throw new HttpError(422,"The access profile does not match the base role.");
      if(profile?.kind==="Storekeeper"){const known=await this.knownWarehouses(c);if(profile.warehouses.some(w=>!known.includes(w)))throw new HttpError(422,"Select warehouses from the current warehouse register.");}
      if (
        (await c.query("SELECT id FROM users WHERE email=$1", [input.email]))
          .rowCount
      )
        throw new HttpError(409, "An account already exists for this email.");
      await this.cancelTokens(c, "email=$1 AND purpose='invite'", [
        input.email,
      ]);
      const id = randomUUID();
      await c.query(
        "INSERT INTO users(id,email,display_name,role,password_hash) VALUES($1,$2,$3,$4,$5)",
        [id, input.email, input.displayName, input.role, input.passwordHash],
      );
      if(profile){
        if(profile.kind==='Storekeeper')for(const warehouse of [...profile.warehouses].sort())await c.query("INSERT INTO inventory_material_access(user_id,warehouse,capability,granted_by) VALUES($1,$2,'storekeeper',$3)",[id,warehouse,input.actorId]);
        else await c.query('INSERT INTO operations_board_access(user_id,kind,team,granted_by) VALUES($1,$2,$3,$4)',[id,profile.kind==='QC'?'qc':'lead',profile.region,input.actorId]);
        await this.audit(c,input.actorId,'account.scoped_access.created:'+JSON.stringify(profile),id);
      }
      await this.audit(c, input.actorId, actorRole==="Management"?"account.created.by_management":"account.created.by_admin", id);
      return { id, email: input.email, role: input.role };
    });
  }
  async issue(input: {
    hash: string;
    purpose: Purpose;
    email: string;
    role?: User["role"];
    userId?: string;
    actorId?: string;
    actorHash?: string;
    encrypted: string;
    hours: number;
  }) {
    return transaction(this.pool, async (c) => {
      await this.lock(c);
      if (input.actorId) await this.actor(c, input.actorId, input.actorHash!);
      if (input.purpose === "invite") {
        if (
          (await c.query("SELECT id FROM users WHERE email=$1", [input.email]))
            .rowCount
        )
          throw new HttpError(
            409,
            "This email already has an account. Manage it below.",
          );
      } else {
        const user = (
          await c.query(
            "SELECT active,email_verified_at,email FROM users WHERE id=$1 FOR UPDATE",
            [input.userId],
          )
        ).rows[0];
        if (
          !user?.active ||
          user.email !== input.email ||
          (input.purpose === "reset" && !user.email_verified_at)
        )
          return false;
      }
      await this.cancelTokens(c, "purpose=$1 AND email=$2", [
        input.purpose,
        input.email,
      ]);
      const id = randomUUID();
      await c.query(
        `INSERT INTO account_tokens (id,token_hash,purpose,email,role,user_id,created_by,expires_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,now()+$8 * interval '1 hour')`,
        [
          id,
          input.hash,
          input.purpose,
          input.email,
          input.role ?? null,
          input.userId ?? null,
          input.actorId ?? null,
          input.hours,
        ],
      );
      await c.query(
        "INSERT INTO email_outbox(id,encrypted_message) VALUES ($1,$2)",
        [id, input.encrypted],
      );
      await this.audit(
        c,
        input.actorId ?? input.userId ?? null,
        `account.${input.purpose}.requested`,
        input.userId,
      );
      return true;
    });
  }
  async lookup(hash: string, purpose: Purpose) {
    const r = await this.pool.query<AccountToken>(
      `SELECT id,purpose,email,role,user_id,expires_at,used_at,revoked_at FROM account_tokens
      WHERE token_hash=$1 AND purpose=$2 AND used_at IS NULL AND revoked_at IS NULL AND expires_at>now()`,
      [hash, purpose],
    );
    return r.rows[0];
  }
  async consume(
    hash: string,
    purpose: Purpose,
    passwordHash?: string,
    displayName?: string,
  ) {
    return transaction(this.pool, async (c) => {
      await this.lock(c);
      const t = (
        await c.query<AccountToken>(
          `SELECT * FROM account_tokens WHERE token_hash=$1 AND purpose=$2
        AND used_at IS NULL AND revoked_at IS NULL AND expires_at>now() FOR UPDATE`,
          [hash, purpose],
        )
      ).rows[0];
      if (!t)
        throw new HttpError(
          400,
          "This link is invalid, expired or already used. Request a new one.",
        );
      let id = t.user_id;
      if (purpose === "invite") {
        if (
          (await c.query("SELECT id FROM users WHERE email=$1", [t.email]))
            .rowCount
        )
          throw new HttpError(
            409,
            "This email already has an account. Sign in instead.",
          );
        id = randomUUID();
        await c.query(
          `INSERT INTO users(id,email,display_name,role,password_hash,email_verified_at)
          VALUES($1,$2,$3,$4,$5,now())`,
          [id, t.email, displayName, t.role, passwordHash],
        );
      } else {
        const u = (
          await c.query(
            "SELECT active,email,email_verified_at FROM users WHERE id=$1 FOR UPDATE",
            [id],
          )
        ).rows[0];
        if (
          !u?.active ||
          u.email !== t.email ||
          (purpose === "reset" && !u.email_verified_at)
        )
          throw new HttpError(
            400,
            "This link is invalid, expired or already used. Request a new one.",
          );
        if (purpose === "reset") {
          await c.query("UPDATE users SET password_hash=$1 WHERE id=$2", [
            passwordHash,
            id,
          ]);
          await c.query("DELETE FROM auth_sessions WHERE user_id=$1", [id]);
          await this.cancelTokens(c, "user_id=$1 AND id<>$2", [id, t.id]);
        } else
          await c.query(
            "UPDATE users SET email_verified_at=COALESCE(email_verified_at,now()) WHERE id=$1",
            [id],
          );
      }
      await c.query("UPDATE account_tokens SET used_at=now() WHERE id=$1", [
        t.id,
      ]);
      await c.query(
        "UPDATE email_outbox SET status=CASE WHEN status='accepted' THEN status ELSE 'cancelled' END,encrypted_message=NULL WHERE id=$1",
        [t.id],
      );
      await this.audit(c, id, `account.${purpose}.completed`, id!);
    });
  }
  async change(
    actorId: string,
    actorHash: string,
    targetId: string,
    change: { role?: User["role"]; scopedAccess?: TeamAccessProfile; active?: boolean; revokeSessions?: boolean; qcRegion?: { team: "central" | "south"; enabled: boolean } },
  ) {
    await transaction(this.pool, async (c) => {
      await this.lock(c);
      const actorRole = await this.actor(c, actorId, actorHash, ["Admin", "Management"]);
      const target = (
        await c.query<StoredUser>(
          "SELECT * FROM users WHERE id=$1 FOR UPDATE",
          [targetId],
        )
      ).rows[0];
      if (!target) throw new HttpError(404, "Account not found.");
      if (actorRole === "Management" && (target.role === "Admin" || change.role === "Admin"))
        throw new HttpError(403, adminOnly);
      if (
        targetId === actorId &&
        (change.active === false || (change.role && change.role !== actorRole))
      )
        throw new HttpError(
          409,
          actorRole === "Admin"
            ? "You cannot disable or demote your own administrator account."
            : "You cannot disable your own account or change its role.",
        );
      if (change.scopedAccess || (actorRole === "Management" && change.role && change.role !== target.role))
        await this.requireNoKeyDuty(c, target);
      if (
        target.active &&
        target.role === "Admin" &&
        (change.active === false || (change.role && change.role !== "Admin"))
      ) {
        const n = (
          await c.query(
            "SELECT count(*) FROM users WHERE active AND role='Admin'",
          )
        ).rows[0].count;
        if (Number(n) <= 1)
          throw new HttpError(
            409,
            "At least one active administrator is required.",
          );
      }
      await c.query(
        "UPDATE users SET role=COALESCE($1,role),active=COALESCE($2,active) WHERE id=$3",
        [change.role ?? null, change.active ?? null, targetId],
      );
      if (change.scopedAccess) await this.replaceScopedAccess(c, actorId, targetId, change.scopedAccess);
      if (change.qcRegion) {
        const board = (await c.query("SELECT kind,team FROM operations_board_access WHERE user_id=$1 FOR UPDATE", [targetId])).rows[0];
        if (!target.active || (change.role ?? target.role) !== "Operations" || board?.kind !== "qc")
          throw new HttpError(422, "Extra regions can be given only to an active QC account.");
        if (board.team === change.qcRegion.team)
          throw new HttpError(422, "This is already the account's main QC region.");
        if (change.qcRegion.enabled)
          await c.query("INSERT INTO operations_board_qc_regions(user_id,team,granted_by) VALUES($1,$2,$3) ON CONFLICT(user_id,team) DO NOTHING", [targetId, change.qcRegion.team, actorId]);
        else
          await c.query("DELETE FROM operations_board_qc_regions WHERE user_id=$1 AND team=$2", [targetId, change.qcRegion.team]);
      }
      // Every access change revokes existing sessions and recovery links, including reactivation.
      await c.query("DELETE FROM auth_sessions WHERE user_id=$1", [targetId]);
      await this.cancelTokens(c, "user_id=$1", [targetId]);
      const action = change.scopedAccess
        ? "account.scoped_access.changed:" + JSON.stringify({ ...change.scopedAccess, ...(change.qcRegion ? { qcRegion: change.qcRegion } : {}) })
        : change.qcRegion
        ? `account.qc_region.${change.qcRegion.enabled ? "added" : "removed"}:${change.qcRegion.team}`
        : change.role
        ? "account.role.changed"
        : change.active !== undefined
          ? change.active
            ? "account.activated"
            : "account.deactivated"
          : "account.sessions.revoked";
      await this.audit(c, actorId, action, targetId);
    });
  }
  /** No screen can give these duties back, so a change here would leave the department without them. */
  private async requireNoKeyDuty(c: PoolClient, target: StoredUser) {
    if (target.role === "Operations" && (await c.query("SELECT 1 FROM operations_board_access WHERE user_id=$1 AND kind='head'", [target.id])).rowCount)
      throw new HttpError(409, "This person is the Operations head. Ask IT to hand that duty to someone else first.");
    if (target.role === "Inventory" && (await c.query("SELECT 1 FROM inventory_material_access WHERE user_id=$1 AND capability IN('dispatcher','head')", [target.id])).rowCount)
      throw new HttpError(409, "This person issues warehouse material. Ask IT to hand that duty to someone else first.");
  }
  private async replaceScopedAccess(c: PoolClient, actorId: string, targetId: string, input: TeamAccessProfile) {
    const profile = teamAccessProfileSchema.parse(input);
    if (profile.kind === "Storekeeper") {
      const known = await this.knownWarehouses(c);
      if (profile.warehouses.some((w) => !known.includes(w))) throw new HttpError(422, "Select warehouses from the current warehouse register.");
      await c.query("DELETE FROM inventory_material_access WHERE user_id=$1", [targetId]);
      for (const warehouse of [...profile.warehouses].sort())
        await c.query("INSERT INTO inventory_material_access(user_id,warehouse,capability,granted_by) VALUES($1,$2,'storekeeper',$3)", [targetId, warehouse, actorId]);
      return;
    }
    const kind = profile.kind === "QC" ? "qc" : "lead";
    const current = (await c.query("SELECT kind,team FROM operations_board_access WHERE user_id=$1 FOR UPDATE", [targetId])).rows[0];
    if (current?.kind === kind && current.team === profile.region) return;
    // Extra QC regions and delegated QC duty belonged to the earlier assignment.
    await c.query("DELETE FROM operations_board_qc_regions WHERE user_id=$1", [targetId]);
    await c.query("UPDATE operations_board_qc_delegations SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL", [targetId]);
    await c.query(
      "INSERT INTO operations_board_access(user_id,kind,team,granted_by) VALUES($1,$2,$3,$4) ON CONFLICT(user_id) DO UPDATE SET kind=EXCLUDED.kind,team=EXCLUDED.team,granted_by=EXCLUDED.granted_by,granted_at=now()",
      [targetId, kind, profile.region, actorId],
    );
  }
  async revokeInvitation(actorId: string, actorHash: string, id: string) {
    await transaction(this.pool, async (c) => {
      await this.lock(c);
      await this.actor(c, actorId, actorHash);
      const t = (
        await c.query(
          "SELECT id FROM account_tokens WHERE id=$1 AND purpose='invite' AND used_at IS NULL AND revoked_at IS NULL",
          [id],
        )
      ).rows[0];
      if (!t) throw new HttpError(404, "Pending invitation not found.");
      await this.cancelTokens(c, "id=$1", [id]);
      await this.audit(c, actorId, "account.invite.revoked");
    });
  }
  async deliverOne(delivery: EmailDelivery, key: string) {
    return transaction(this.pool, async (c) => {
      // SKIP LOCKED supports multiple web instances; provider idempotency covers a crash after sending.
      const row = (
        await c.query(`SELECT o.* FROM email_outbox o JOIN account_tokens t ON t.id=o.id
        WHERE o.status='queued' AND o.next_attempt_at<=now() AND t.used_at IS NULL AND t.revoked_at IS NULL AND t.expires_at>now()
        ORDER BY o.next_attempt_at LIMIT 1 FOR UPDATE OF o SKIP LOCKED`)
      ).rows[0];
      if (!row) return false;
      try {
        const providerId = await delivery.send(
          unseal(row.encrypted_message, key),
          row.id,
        );
        await c.query(
          "UPDATE email_outbox SET status='accepted',accepted_at=now(),provider_id=$2,encrypted_message=NULL,attempts=attempts+1 WHERE id=$1",
          [row.id, providerId],
        );
      } catch {
        await c.query(
          `UPDATE email_outbox SET attempts=attempts+1,status=CASE WHEN attempts>=4 THEN 'failed' ELSE 'queued' END,
          next_attempt_at=now()+interval '1 minute' * power(2,attempts) WHERE id=$1`,
          [row.id],
        );
      }
      return true;
    });
  }
  async cleanup() {
    await this.pool
      .query(`UPDATE email_outbox o SET encrypted_message=NULL,status=CASE WHEN status='accepted' THEN status ELSE 'cancelled' END
      FROM account_tokens t WHERE o.id=t.id AND o.encrypted_message IS NOT NULL AND (t.expires_at<=now() OR t.used_at IS NOT NULL OR t.revoked_at IS NOT NULL)`);
  }
}
