import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Config } from "../config.js";
import { HttpError } from "../http/errors.js";
import { AuthRepository, type StoredUser, type User } from "./repository.js";
import {
  digest,
  dummyHash,
  equalSecrets,
  hashPassword,
  newToken,
  verifyPassword,
} from "./crypto.js";

const credentials = z
  .object({
    email: z
      .email()
      .max(254)
      .transform((s) => s.toLowerCase()),
    password: z.string().min(1).max(128),
  })
  .strict();
const setup = credentials.extend({
  password: z.string().min(12).max(128),
  displayName: z.string().trim().min(2).max(100),
  setupToken: z.string().min(1).max(256),
});
/** Shortest password accepted when a user sets or changes their own password. */
export const minimumPasswordLength = 12;
export const publicUser = (u: User) => ({
  id: u.id,
  email: u.email,
  displayName: u.display_name,
  role: u.role,
  supportAccess: u.role === "IT Support" || u.supportAccess === true,
  restrictedCostAccess: u.restrictedCostAccess === true,
});

export class AuthService {
  constructor(
    public repository: AuthRepository,
    private config: Config,
  ) {}

  private async throttle(ip: string, scope: string, limit: number) {
    if (
      !(await this.repository.consumeRateLimit(digest(`${scope}:${ip}`), limit))
    ) {
      throw new HttpError(
        429,
        "Too many attempts. Please try again in 15 minutes.",
      );
    }
  }

  async createAdmin(body: unknown, ip: string) {
    await this.throttle(ip, "setup", 10);
    if (!(await this.repository.setupRequired()))
      throw new HttpError(409, "Administrator setup is already complete.");
    const input = setup.safeParse(body);
    if (!input.success)
      throw new HttpError(
        400,
        "Enter a valid email, name, setup key and a password of 12–128 characters.",
      );
    if (!equalSecrets(input.data.setupToken, this.config.setupToken))
      throw new HttpError(403, "The setup key is invalid.");
    const user: StoredUser = {
      id: randomUUID(),
      email: input.data.email,
      display_name: input.data.displayName,
      password_hash: await hashPassword(input.data.password),
      role: "Admin",
      active: true,
    };
    if (!(await this.repository.bootstrap(user)))
      throw new HttpError(409, "Administrator setup is already complete.");
  }

  /** Any signed-in user changes their own password; every session ends, so they sign in again with the new one (owner, 29 Nov 2026). */
  async changePassword(user: User, body: unknown, ip: string) {
    await this.throttle(ip, `change-password:${user.id}`, 10);
    const field = z.string().max(128);
    const parsed = z
      .object({ currentPassword: field, newPassword: field, confirmPassword: field })
      .strict()
      .safeParse(body);
    if (!parsed.success)
      throw new HttpError(400, "Enter your current password, a new password and the new password again.");
    const { currentPassword, newPassword, confirmPassword } = parsed.data;
    if (!currentPassword) throw new HttpError(400, "Enter your current password.");
    if (newPassword.length < minimumPasswordLength)
      throw new HttpError(400, `Your new password must be at least ${minimumPasswordLength} characters long.`);
    if (newPassword !== confirmPassword)
      throw new HttpError(400, "The two new passwords do not match. Type the same new password in both boxes.");
    const stored = await this.repository.findUser(user.email);
    if (
      !stored ||
      stored.id !== user.id ||
      !(await verifyPassword(currentPassword, stored.password_hash))
    )
      throw new HttpError(400, "Your current password is incorrect.");
    if (currentPassword === newPassword)
      throw new HttpError(400, "Your new password must be different from your current password.");
    await this.repository.changePassword(
      user.id,
      stored.password_hash,
      await hashPassword(newPassword),
    );
  }

  /** Password re-entry before money approvals (Moaz, 24 Oct 2026). Every try counts toward the sign-in lockout. */
  async confirmPassword(user: User, body: unknown, ip: string) {
    await this.throttle(ip, "password-check-ip", 30);
    const input = z.object({ password: z.string().min(1).max(128) }).strict().safeParse(body);
    if (!input.success) throw new HttpError(400, "Enter your password.");
    if (!(await this.repository.consumeRateLimit(digest(`login-email:${user.email}`), 10)))
      throw new HttpError(429, "Too many attempts. Please try again in 15 minutes.");
    const stored = await this.repository.findUser(user.email);
    if (!stored?.active || !(await verifyPassword(input.data.password, stored.password_hash)))
      throw new HttpError(403, "Your password is incorrect.");
  }

  async login(body: unknown, ip: string, oldTokenHash?: string) {
    await this.throttle(ip, "login-ip", 30);
    const input = credentials.safeParse(body);
    if (!input.success)
      throw new HttpError(400, "Enter a valid email and password.");
    // Protect an account across IP addresses as well as each client IP.
    if (
      !(await this.repository.consumeRateLimit(
        digest(`login-email:${input.data.email}`),
        10,
      ))
    ) {
      throw new HttpError(
        429,
        "Too many attempts. Please try again in 15 minutes.",
      );
    }
    const user = await this.repository.findUser(input.data.email);
    const valid = await verifyPassword(
      input.data.password,
      user?.password_hash ?? dummyHash,
    );
    if (!user || !valid || !user.active)
      throw new HttpError(401, "Email or password is incorrect.");
    const token = newToken(),
      csrfToken = newToken();
    const expiresAt = await this.repository.createSession(
      user.id,
      digest(token),
      csrfToken,
      this.config.sessionHours,
      oldTokenHash,
      user.password_hash,
    );
    return { token, csrfToken, expiresAt, user: publicUser(user) };
  }
}
