import { z } from "zod";
import { defaultApiRequestsPerMinute } from "./http/api-rate-limit.js";

const schema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  APP_ORIGIN: z.url(),
  DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//),
  ADMIN_SETUP_TOKEN: z.string().min(32).max(256),
  DATABASE_SSL: z.enum(["true", "false"]).default("false"),
  DATABASE_CA_FILE: z.string().optional(),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(3).default(0),
  // Database pool tuning. Values are passed to PostgreSQL as connection
  // startup options, so work_mem only accepts a plain size such as 8MB.
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  DATABASE_WORK_MEM: z.string().regex(/^[1-9][0-9]{0,6}(kB|MB|GB)$/).default("4MB"),
  DATABASE_MAX_PARALLEL_WORKERS_PER_GATHER: z.coerce.number().int().min(0).max(8).default(0),
  // General API limit: requests per minute per signed-in session (or per
  // computer without one). 0 switches it off. Default 600, off in tests.
  API_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(0).max(100000).optional(),
  EMAIL_DELIVERY_ENABLED: z.enum(["true", "false"]).default("true"),
  RESEND_WEBHOOK_SECRET: z.string().regex(/^whsec_[A-Za-z0-9+/=]+$/).optional(),
  RESEND_API_KEY: z.string().min(10).optional(),
  EMAIL_FROM: z.email().optional(),
  EMAIL_REPLY_TO: z.email().optional(),
  EMAIL_FROM_NAME: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(/^[^\r\n"<>]+$/)
    .optional(),
  // Automatic site email (owner, 18 Dec 2026): off until launch, then preview, then live.
  // Addresses and customers are settings, never code (AGENTS.md).
  SITE_EMAIL_MODE: z.enum(["off", "preview", "live"]).default("off"),
  SITE_EMAIL_TO: z.email().optional(),
  SITE_EMAIL_CC: z.string().optional(),
  SITE_EMAIL_FROM: z.email().optional(),
  SITE_EMAIL_FROM_NAME: z.string().trim().min(1).max(100).regex(/^[^\r\n"<>]+$/).optional(),
  SITE_EMAIL_CUSTOMERS: z.string().optional(),
  EMAIL_TOKEN_ENCRYPTION_KEY: z
    .string()
    .regex(/^[a-fA-F0-9]{64}$/)
    .optional(),
  // Seals the MBL invoice tracking mailbox app password (any long random value, e.g. Render's "Generate").
  // Empty means the module cannot store a password, so it cannot send.
  MBL_EMAIL_SECRET_KEY: z.string().min(32).max(512).optional(),
  // Cloudflare R2 copies of stored files. "database" (default) = unchanged.
  // "r2" = new uploads are also copied to R2 shortly after they are saved.
  // Kept as free text so a typo can never stop the site from starting.
  DOCUMENT_STORAGE: z.string().optional(),
  DOCUMENT_R2_ONLY_UPLOADS: z.string().optional(),
  R2_ACCOUNT_ID: z.string().optional(),
  R2_BUCKET: z.string().optional(),
  R2_ACCESS_KEY_ID: z.string().optional(),
  R2_SECRET_ACCESS_KEY: z.string().optional(),
});

export interface Config {
  production: boolean;
  port: number;
  origin: string;
  databaseUrl: string;
  setupToken: string;
  databaseSsl: boolean;
  databaseCaFile?: string;
  trustProxyHops: number;
  databasePoolMax: number;
  databaseWorkMem: string;
  databaseParallelWorkersPerGather: number;
  /** General API requests per minute per session (or per computer without one); 0 = off. */
  apiRateLimitPerMinute?: number;
  sessionHours: number;
  emailDeliveryEnabled?: boolean;
  emailWebhookSecret?: string;
  emailApiKey?: string;
  emailFrom?: string;
  emailReplyTo?: string;
  emailFromName?: string;
  emailEncryptionKey?: string;
  mblEmailSecretKey?: string;
  documentStorage?: "database" | "r2";
  r2?: R2Config;
  /** R2 step 3: new uploads are stored only in R2 (DOCUMENT_R2_ONLY_UPLOADS=true, and only while R2 is on). */
  documentR2OnlyUploads?: boolean;
  /** Set when DOCUMENT_STORAGE=r2 but the R2 settings are invalid: the site still starts, without R2. */
  documentStorageProblem?: string;
  siteEmail?: SiteEmailConfig;
}

/** Automatic site email: one email per site once all its documents are saved. */
export interface SiteEmailConfig {
  mode: "off" | "preview" | "live";
  to?: string;
  cc: string[];
  from?: string;
  fromName?: string;
  /** Customer names or short codes switched on; empty = every customer. */
  customers: string[];
  /** Set when a setting is invalid: nothing is prepared or sent. Names the setting, never its value. */
  problem?: string;
}

/** Reads the SITE_EMAIL_* settings without stopping the site when one is wrong. */
export function readSiteEmailConfig(e: {
  SITE_EMAIL_MODE: "off" | "preview" | "live";
  SITE_EMAIL_TO?: string;
  SITE_EMAIL_CC?: string;
  SITE_EMAIL_FROM?: string;
  SITE_EMAIL_FROM_NAME?: string;
  SITE_EMAIL_CUSTOMERS?: string;
}): SiteEmailConfig {
  const list = (value?: string) => (value ?? "").split(",").map((v) => v.trim()).filter(Boolean);
  const cc = list(e.SITE_EMAIL_CC);
  const badCc = cc.some((address) => !z.email().safeParse(address).success);
  const problem =
    e.SITE_EMAIL_MODE === "off" ? undefined
      : !e.SITE_EMAIL_TO ? "SITE_EMAIL_TO is not set"
      : badCc ? "SITE_EMAIL_CC has an invalid address"
      : undefined;
  return {
    mode: e.SITE_EMAIL_MODE,
    to: e.SITE_EMAIL_TO,
    cc: badCc ? [] : [...new Set(cc.map((a) => a.toLowerCase()))].filter((a) => a !== e.SITE_EMAIL_TO?.toLowerCase()),
    from: e.SITE_EMAIL_FROM,
    fromName: e.SITE_EMAIL_FROM_NAME,
    customers: list(e.SITE_EMAIL_CUSTOMERS),
    ...(problem ? { problem } : {}),
  };
}

export interface R2Config {
  accountId: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

/** R2 settings, checked only when DOCUMENT_STORAGE=r2. Reports names, never values. */
export function readR2Config(env: NodeJS.ProcessEnv): R2Config {
  const value = (name: string) => (env[name] ?? "").trim();
  const r2 = {
    accountId: value("R2_ACCOUNT_ID"),
    bucket: value("R2_BUCKET"),
    accessKeyId: value("R2_ACCESS_KEY_ID"),
    secretAccessKey: value("R2_SECRET_ACCESS_KEY"),
  };
  const bad = [
    !/^[a-f0-9]{32}$/i.test(r2.accountId) && "R2_ACCOUNT_ID",
    !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(r2.bucket) && "R2_BUCKET",
    !/^[A-Za-z0-9]{16,128}$/.test(r2.accessKeyId) && "R2_ACCESS_KEY_ID",
    !/^[A-Za-z0-9/+=]{16,256}$/.test(r2.secretAccessKey) && "R2_SECRET_ACCESS_KEY",
  ].filter(Boolean);
  if (bad.length)
    throw new Error(`DOCUMENT_STORAGE=r2 needs valid ${bad.join(", ")}`);
  return r2;
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = schema.safeParse(env);
  if (!result.success) {
    // Report field names, never values (URLs and setup tokens are secrets).
    throw new Error(
      `Invalid environment: ${result.error.issues.map((i) => i.path.join(".")).join(", ")}`,
    );
  }
  const e = result.data;
  let r2: R2Config | undefined, documentStorageProblem: string | undefined;
  const storage = (e.DOCUMENT_STORAGE ?? "").trim().toLowerCase();
  if (storage && storage !== "database" && storage !== "r2")
    documentStorageProblem = 'DOCUMENT_STORAGE must be "database" or "r2"';
  if (storage === "r2") {
    try {
      r2 = readR2Config(env);
    } catch (error) {
      documentStorageProblem = (error as Error).message;
    }
  }
  const url = new URL(e.APP_ORIGIN);
  if (url.origin !== e.APP_ORIGIN || url.username || url.password)
    throw new Error(
      "APP_ORIGIN must be an origin without a path or trailing slash",
    );
  if (e.NODE_ENV === "production" && url.protocol !== "https:")
    throw new Error("Production requires HTTPS APP_ORIGIN");
  if (!["http:", "https:"].includes(url.protocol))
    throw new Error("APP_ORIGIN must use HTTP or HTTPS");
  return {
    production: e.NODE_ENV === "production",
    port: e.PORT,
    origin: url.origin,
    databaseUrl: e.DATABASE_URL,
    setupToken: e.ADMIN_SETUP_TOKEN,
    databaseSsl: e.DATABASE_SSL === "true",
    databaseCaFile: e.DATABASE_CA_FILE,
    trustProxyHops: e.TRUST_PROXY_HOPS,
    databasePoolMax: e.DATABASE_POOL_MAX,
    databaseWorkMem: e.DATABASE_WORK_MEM,
    databaseParallelWorkersPerGather: e.DATABASE_MAX_PARALLEL_WORKERS_PER_GATHER,
    // Test suites fire many requests from one session, so the limit is off there unless set.
    apiRateLimitPerMinute:
      e.API_RATE_LIMIT_PER_MINUTE ?? (e.NODE_ENV === "test" ? 0 : defaultApiRequestsPerMinute),
    sessionHours: 12,
    emailDeliveryEnabled: e.EMAIL_DELIVERY_ENABLED === "true",
    emailWebhookSecret: e.RESEND_WEBHOOK_SECRET,
    emailApiKey: e.RESEND_API_KEY,
    emailFrom: e.EMAIL_FROM,
    emailReplyTo: e.EMAIL_REPLY_TO,
    emailFromName: e.EMAIL_FROM_NAME,
    emailEncryptionKey: e.EMAIL_TOKEN_ENCRYPTION_KEY,
    mblEmailSecretKey: e.MBL_EMAIL_SECRET_KEY,
    documentStorage: r2 ? "r2" : "database",
    r2,
    documentR2OnlyUploads: !!r2 && (e.DOCUMENT_R2_ONLY_UPLOADS ?? "").trim().toLowerCase() === "true",
    documentStorageProblem,
    siteEmail: readSiteEmailConfig(e),
  };
}
