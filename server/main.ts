import {SiteEmailWorker} from './ipo-email/worker.js';
import {AccountsSourceRegisters} from './accounts/source-registers.js';
import {MblInvoicesRepository} from './mbl-invoices/repository.js';
import {NotificationsRepository} from "./notifications/repository.js";
import {notificationWorker} from "./notifications/worker.js";
import { archiveConfirmedTestWorkflow } from "./maintenance/archive-test-workflow.js";
import { AccountsRepository } from "./onboarding/repository.js";
import { ResendDelivery } from "./email/delivery.js";
import { resolve } from "node:path";
import { readConfig } from "./config.js";
import { createPool } from "./db/pool.js";
import { createApp } from "./app.js";
import { AuthRepository } from "./auth/repository.js";
import { runRequestedDashboardSamples } from "./coordinator/samples.js";
import { R2Store } from "./documents/r2-store.js";
import { newUploadCopier } from "./documents/object-copies.js";
import { useDocumentStore } from "./documents/stored-content.js";

const config = readConfig();
const pool = createPool(config);
pool.on("error", () => console.error("Database connection interrupted."));
// Only an explicit operator setting enables the owner-requested training batch.
// Normal deployments never create sample records. Batch retries are idempotent.
if (!config.production && process.env.PZ_DASHBOARD_SAMPLE_BATCH === "atif-training-20-v1") {
  await runRequestedDashboardSamples(
    pool,
    process.env.PZ_DASHBOARD_SAMPLE_BATCH,
  );
  console.log("Atif dashboard training batch ready: 20 sample proposals.");
}
const archivedTests = !config.production && await archiveConfirmedTestWorkflow(
  pool,
  process.env.PZ_ARCHIVE_TEST_WORKFLOW,
);
if (archivedTests)
  console.log(
    "Owner-confirmed test workflow archived:",
    JSON.stringify(archivedTests),
  );
const app = createApp(pool, config, resolve("dist/web"));
const server = app.listen(config.port, "0.0.0.0", () =>
  console.log(`Power Zone V2 listening on port ${config.port}`),
);
const repository = new AuthRepository(pool);
const cleanup = setInterval(
  () => {
    void repository
      .cleanup()
      .catch(() => console.error("Session cleanup failed."));
  },
  15 * 60 * 1000,
);
cleanup.unref();
const accounts = new AccountsRepository(pool),
  delivery = new ResendDelivery(config);
const notifications=new NotificationsRepository(pool);
const processNotifications=notificationWorker(async()=>{
 await notifications.sync();await notifications.deliverOne(delivery,config.origin);
},(error,retryMs)=>console.error(JSON.stringify({event:'notification.processing.interrupted',code:(error as {code?:string})?.code??'UNAVAILABLE',retryMs})));
const notificationTimer=setInterval(()=>{void processNotifications();},30000);
notificationTimer.unref();
// Automatic site email: one email per site once its documents are saved (SITE_EMAIL_MODE, off by default).
if(config.siteEmail?.problem)console.error(JSON.stringify({event:'site_email.config.invalid',problem:config.siteEmail.problem}));
const siteEmails=new SiteEmailWorker(pool,config.siteEmail!);
const processIpoEmails=notificationWorker(()=>siteEmails.runOnce(delivery),()=>console.error('Site email processing interrupted.'));
const ipoEmailTimer=setInterval(()=>{void processIpoEmails();},30000);
ipoEmailTimer.unref();
// MBL invoice tracking: weekly summary (with catch-up), due follow-ups and, only in Auto mode, sending.
// The weekly summary reads payments from Accounts → Billing, so the background worker reads Billing too.
const mblInvoices=new MblInvoicesRepository(pool,{secretKey:config.mblEmailSecretKey,billingRows:async()=>(await new AccountsSourceRegisters(pool).billingForSystem())?.rows??null});
const processMblInvoices=notificationWorker(()=>mblInvoices.sweep(),()=>console.error(JSON.stringify({event:'mbl_invoices.sweep.interrupted'})));
const mblTimer=setInterval(()=>{void processMblInvoices();},60000);
mblTimer.unref();
// Cloudflare R2, step 1 (off unless DOCUMENT_STORAGE=r2): uploads still save to
// the database as before; this copies new ones to R2 shortly after, read back
// and checked. Nothing in the database is changed or removed.
if (config.documentStorageProblem)
  console.error(JSON.stringify({event:'document_storage.disabled',reason:config.documentStorageProblem}));
let documentCopyTimer: NodeJS.Timeout | undefined;
if (config.r2) {
  const documentStore = new R2Store(config.r2);
  // Step 2: a file whose database copy is empty is read from its verified R2 copy.
  useDocumentStore(documentStore, { r2OnlyUploads: config.documentR2OnlyUploads });
  const copyNewUploads = newUploadCopier(pool, documentStore, (line) =>
    (line.event === 'document_storage.copied' ? console.log : console.error)(JSON.stringify(line)));
  documentCopyTimer = setInterval(() => { void copyNewUploads(); }, 30000);
  documentCopyTimer.unref();
  console.log(JSON.stringify({event:'document_storage.r2_copy_enabled',r2OnlyUploads:!!config.documentR2OnlyUploads}));
}
// Owner paused stock-shortage alerts; retain the stock-watch page and saved history.
let delivering = false;
const emails = setInterval(() => {
  if (delivering || !delivery.configured) return;
  delivering = true;
  void accounts
    .cleanup()
    .then(() => accounts.deliverOne(delivery, config.emailEncryptionKey!))
    .catch(() => console.error("Email processing interrupted."))
    .finally(() => {
      delivering = false;
    });
}, 5000);
emails.unref();
let closing = false;
function shutdown() {
  if (closing) return;
  closing = true;
  clearInterval(cleanup);
  clearInterval(emails);
  clearInterval(notificationTimer);
  clearInterval(ipoEmailTimer);
  clearInterval(mblTimer);
  if (documentCopyTimer) clearInterval(documentCopyTimer);
  const timeout = setTimeout(() => {
    console.error("Shutdown timed out.");
    process.exit(1);
  }, 10000).unref();
  server.close(() => {
    void pool.end().finally(() => {
      clearTimeout(timeout);
    });
  });
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
