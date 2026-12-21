import { setTimeout as sleep } from "node:timers/promises";
import type { Pool } from "pg";
import { sha256Hex, type ObjectStore } from "./r2-store.js";
import { fileSources, type FileSource } from "./object-copies.js";

// Cloudflare R2 rollout, step 4: empty the database copy of files that R2 holds.
// A database copy is emptied only after its R2 copy has been downloaded again
// and matched against the recorded sha256; the database trigger from migration
// 328 then checks the database bytes against the same record before allowing
// the change. Reads fall back to R2 (stored-content.ts), so nothing is lost.

/** Tables whose file column may be emptied (migrations 327, 328 and 330). */
const releasable = new Set([
  "operations_board_files",
  "project_workflow_files",
  "notification_email_attachments",
  "inventory_report_files",
  "survey_uploads",
  "inventory_material_evidence",
  "job_closure_evidence",
  "customer_po_documents",
  "ubl_workflow_attachments",
  "ubl_survey_review_packages",
  "ubl_workflow_sources",
  "ubl_source_documents",
  "framework_reference_attachments",
  "mbl_invoice_files",
  "mbl_weekly_summaries",
]);
export const releaseSources: readonly FileSource[] = fileSources.filter((s) => releasable.has(s.table));

// Safety check (added after 18 Dec 2026, when one run emptied every file at once and the
// write-ahead log filled the 1 GB disk, stopping the database). Emptying a file first writes
// about its size to the log; the space only comes back after the log is archived and a vacuum.
const GB = 1024 ** 3;
const mb = (bytes: number) => (bytes / 1048576).toFixed(0) + " MB";
/** Free disk the release always keeps. */
export const minimumFreeBytes = GB;
/** Render database disk unless --disk-gb says otherwise (raised from 1 GB on 18 Dec 2026). */
export const defaultDiskBytes = 5 * GB;

/** Files per run: 200 unless told otherwise, never more than 500. */
export function releaseLimit(text: string | undefined) {
  if (text === undefined) return 200;
  const n = Number(text);
  if (!(Number.isInteger(n) && n > 0)) throw new Error("--limit needs a positive whole number");
  if (n > 500) throw new Error("--limit can be at most 500 files per run: run it again for more");
  return n;
}

export interface DiskRoom {
  database: number;
  /** Write-ahead log size; 0 when the account may not read it (walKnown false). */
  wal: number;
  walKnown: boolean;
  /** The last attempt to archive the log failed and none has worked since. */
  archiveFailing: boolean;
}

/** Reads what the database uses on its disk. Changes nothing. */
export async function diskRoom(pool: Pool): Promise<DiskRoom> {
  const database = Number((await pool.query("SELECT pg_database_size(current_database())::bigint AS bytes")).rows[0].bytes);
  let wal = 0, walKnown = false, archiveFailing = false;
  try {
    wal = Number((await pool.query("SELECT coalesce(sum(size),0)::bigint AS bytes FROM pg_ls_waldir()")).rows[0].bytes);
    walKnown = true;
  } catch {
    // Needs the pg_monitor role; the database size alone is then checked.
  }
  try {
    const a = (await pool.query("SELECT last_failed_time > coalesce(last_archived_time, 'epoch'::timestamptz) AS failing FROM pg_stat_archiver")).rows[0];
    archiveFailing = a?.failing === true;
  } catch {
    // Not readable: sizes alone are checked.
  }
  return { database, wal, walKnown, archiveFailing };
}

/** Why emptying must not go on, or undefined when there is room. */
export function roomProblem(room: Pick<DiskRoom, "database" | "wal" | "archiveFailing">, diskBytes: number, minFree: number) {
  if (room.archiveFailing)
    return "The database cannot archive its write-ahead log right now (Render database Logs will show why). Wait until it works again.";
  const free = diskBytes - room.database - room.wal;
  if (free < minFree)
    return `Not enough free disk: about ${mb(Math.max(free, 0))} left of ${mb(diskBytes)}; at least ${mb(minFree)} must stay free.`;
  return undefined;
}

const candidates = (s: FileSource) =>
  `FROM ${s.table} t JOIN document_object_copies c
     ON c.source_table='${s.table}' AND c.source_column='${s.column}' AND c.source_id=t.${s.key}::text
   WHERE t.${s.column} IS NOT NULL AND c.size=octet_length(t.${s.column})`;

/** What a release would empty, per table (changes nothing). */
export async function releaseSummary(pool: Pool, tables?: string[]) {
  const rows: { table: string; column: string; files: number; bytes: number }[] = [];
  for (const s of releaseSources) {
    if (tables && !tables.includes(s.table)) continue;
    const r = (
      await pool.query(`SELECT count(*)::int AS files, coalesce(sum(octet_length(t.${s.column})),0)::bigint AS bytes ${candidates(s)}`)
    ).rows[0];
    rows.push({ table: s.table, column: s.column, files: r.files, bytes: Number(r.bytes) });
  }
  return rows;
}

export interface ReleaseResult {
  released: number;
  bytes: number;
  failed: { id: string; reason: string }[];
  /** Set when the safety check stopped the run early. */
  stopped?: string;
}

/** Empties up to `limit` verified database copies. Safe to stop and run again. */
export async function releaseVerified(
  pool: Pool,
  store: ObjectStore,
  options: {
    limit: number;
    tables?: string[];
    log?: (line: Record<string, unknown>) => void;
    /** Asked before every file; a returned reason stops the run there. */
    guard?: () => Promise<string | undefined>;
    /** Pause after every group of 25 files, so the log can be archived. */
    pauseMs?: number;
  },
): Promise<ReleaseResult> {
  const result: ReleaseResult = { released: 0, bytes: 0, failed: [] };
  for (const s of releaseSources) {
    if (options.tables && !options.tables.includes(s.table)) continue;
    // Rows that failed in this run are left out, so a run never loops on them.
    const failedIds: string[] = [];
    while (result.released + result.failed.length < options.limit) {
      const batch = (
        await pool.query(
          `SELECT t.${s.key}::text AS id, c.object_key, c.sha256, c.size ${candidates(s)} AND NOT (t.${s.key}::text = ANY($1::text[])) ORDER BY t.${s.key}::text LIMIT 25`,
          [failedIds],
        )
      ).rows;
      if (!batch.length) break;
      for (const row of batch) {
        if (result.released + result.failed.length >= options.limit) break;
        const problem = await options.guard?.();
        if (problem) {
          result.stopped = problem;
          options.log?.({ event: "document_storage.release_stopped", reason: problem });
          return result;
        }
        const ref = `${s.table}:${s.column}:${row.id}`;
        try {
          const back = await store.get(row.object_key);
          if (!back) throw new Error("R2 copy is missing");
          if (sha256Hex(back) !== row.sha256 || back.length !== Number(row.size))
            throw new Error("R2 copy does not match its record");
          const changed = await pool.query(
            `UPDATE ${s.table} SET ${s.column}=NULL WHERE ${s.key}::text=$1 AND ${s.column} IS NOT NULL`,
            [row.id],
          );
          if (changed.rowCount !== 1) throw new Error("Row changed while releasing");
          result.released++;
          result.bytes += Number(row.size);
          options.log?.({ event: "document_storage.released", table: s.table, column: s.column, id: row.id, bytes: Number(row.size) });
        } catch (error) {
          const reason = error instanceof Error ? error.message : "Unknown error";
          result.failed.push({ id: ref, reason });
          failedIds.push(row.id);
          options.log?.({ event: "document_storage.release_failed", table: s.table, column: s.column, id: row.id, reason });
        }
      }
      if (options.pauseMs) await sleep(options.pauseMs);
    }
  }
  return result;
}
