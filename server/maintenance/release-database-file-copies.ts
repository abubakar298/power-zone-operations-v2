// Empty the database copy of stored files that Cloudflare R2 already holds (R2 rollout step 4).
// Run in Render -> web service -> Shell. Reads DATABASE_URL and the R2_* settings from the
// environment; never prints keys.
//
//   node dist/server/maintenance/release-database-file-copies.js                  dry run: what would be emptied (changes nothing)
//   node dist/server/maintenance/release-database-file-copies.js --apply --limit 50 [--table operations_board_files]
//   node dist/server/maintenance/release-database-file-copies.js --vacuum         let PostgreSQL reuse the freed space
//
// --apply downloads each file's R2 copy again and checks its sha256 before emptying the
// database copy; the database (migration 328) checks the bytes against the same record and
// refuses anything else. Rows keep every other value. Safe to stop and run again.
// Emptied space is reused by PostgreSQL for new data after --vacuum; the disk figure only
// shrinks after a table rewrite (VACUUM FULL), which needs free disk and locks the table.
import { readConfig, readR2Config } from "../config.js";
import { createPool } from "../db/pool.js";
import { R2Store } from "../documents/r2-store.js";
import { releaseSources, releaseSummary, releaseVerified } from "../documents/release-copies.js";

const args = process.argv.slice(2);
const value = (name: string) => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};
const limit = value("--limit") === undefined ? Infinity : Number(value("--limit"));
if (!(limit > 0)) throw new Error("--limit needs a positive number");
const table = value("--table");
if (table && !releaseSources.some((s) => s.table === table)) throw new Error(`--table must be one of: ${[...new Set(releaseSources.map((s) => s.table))].join(", ")}`);
const tables = table ? [table] : undefined;
const megabytes = (bytes: number) => (bytes / 1048576).toFixed(1) + " MB";

const pool = createPool(readConfig());
try {
  const sizes = async (title: string) => {
    const db = (await pool.query("SELECT pg_database_size(current_database())::bigint AS bytes")).rows[0];
    console.log(title, "database size on disk:", megabytes(Number(db.bytes)));
  };
  const print = async (title: string) => {
    const rows = await releaseSummary(pool, tables);
    console.log(title);
    for (const r of rows)
      if (r.files)
        console.log(" ", `${r.table}.${r.column}`.padEnd(45), String(r.files).padStart(6), "files", megabytes(r.bytes).padStart(10));
    console.log("  Total:", rows.reduce((n, r) => n + r.files, 0), "files,", megabytes(rows.reduce((n, r) => n + r.bytes, 0)));
  };
  await sizes("Before:");
  if (args.includes("--vacuum")) {
    for (const name of new Set(releaseSources.map((s) => s.table))) {
      if (tables && !tables.includes(name)) continue;
      await pool.query(`VACUUM (ANALYZE) ${name}`);
      console.log("Vacuumed", name);
    }
    await sizes("After:");
  } else {
    await print("Database copies that R2 holds (would be emptied):");
    if (!args.includes("--apply")) {
      console.log("Dry run only. Nothing was changed. Add --apply --limit 50 to empty a first batch.");
    } else {
      const result = await releaseVerified(pool, new R2Store(readR2Config(process.env)), {
        limit,
        tables,
        log: (line) => console.log(JSON.stringify(line)),
      });
      console.log(`Emptied ${result.released} database copies (${megabytes(result.bytes)}). Failed: ${result.failed.length}.`);
      for (const f of result.failed) console.log("  failed:", f.id, "-", f.reason);
      await print("Still in the database with an R2 copy:");
      if (result.failed.length) process.exitCode = 1;
    }
  }
} finally {
  await pool.end();
}
