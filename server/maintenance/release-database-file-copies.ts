// Empty the database copy of stored files that Cloudflare R2 already holds (R2 rollout step 4).
// Run in Render -> web service -> Shell. Reads DATABASE_URL and the R2_* settings from the
// environment; never prints keys.
//
//   node dist/server/maintenance/release-database-file-copies.js                  dry run: what would be emptied (changes nothing)
//   node dist/server/maintenance/release-database-file-copies.js --apply [--limit 200] [--table operations_board_files] [--disk-gb 5]
//   node dist/server/maintenance/release-database-file-copies.js --vacuum         let PostgreSQL reuse the freed space
//
// --apply downloads each file's R2 copy again and checks its sha256 before emptying the
// database copy; the database (migration 328) checks the bytes against the same record and
// refuses anything else. Rows keep every other value. Safe to stop and run again.
// Safety check: --apply empties at most 200 files (--limit up to 500), pauses after every
// 25, and checks the disk before every file. It refuses to start, or stops, when the database
// and its write-ahead log would leave less than 1 GB free on the disk (--disk-gb, default 5)
// or when the log cannot be archived. Run --vacuum between runs.
// Emptied space is reused by PostgreSQL for new data after --vacuum; the disk figure only
// shrinks after a table rewrite (VACUUM FULL), which needs free disk and locks the table.
import { readConfig, readR2Config } from "../config.js";
import { createPool } from "../db/pool.js";
import { R2Store } from "../documents/r2-store.js";
import {
  defaultDiskBytes,
  diskRoom,
  minimumFreeBytes,
  releaseLimit,
  releaseSources,
  releaseSummary,
  releaseVerified,
  roomProblem,
} from "../documents/release-copies.js";

const args = process.argv.slice(2);
const value = (name: string) => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};
const limit = releaseLimit(value("--limit"));
const diskGb = value("--disk-gb") === undefined ? defaultDiskBytes / 1024 ** 3 : Number(value("--disk-gb"));
if (!(diskGb > 0)) throw new Error("--disk-gb needs the database disk size in GB, for example --disk-gb 5");
const diskBytes = diskGb * 1024 ** 3;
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
  const room = async () => {
    const r = await diskRoom(pool);
    console.log(
      "Disk:", megabytes(r.database), "database +", r.walKnown ? megabytes(r.wal) : "unknown", "write-ahead log, of",
      megabytes(diskBytes), r.archiveFailing ? "- log archiving is FAILING" : "",
    );
    return roomProblem(r, diskBytes, minimumFreeBytes);
  };
  if (args.includes("--vacuum")) {
    for (const name of new Set(releaseSources.map((s) => s.table))) {
      if (tables && !tables.includes(name)) continue;
      await pool.query(`VACUUM (ANALYZE) ${name}`);
      console.log("Vacuumed", name);
    }
    await sizes("After:");
  } else {
    await print("Database copies that R2 holds (would be emptied):");
    const problem = await room();
    if (!args.includes("--apply")) {
      console.log(problem ? `Not safe to empty now: ${problem}` : "Room to empty a run of up to 200 files.");
      console.log("Dry run only. Nothing was changed. Add --apply to empty a first run of 200 files.");
    } else if (problem) {
      console.log(`Refused, nothing was changed: ${problem}`);
      process.exitCode = 1;
    } else {
      const result = await releaseVerified(pool, new R2Store(readR2Config(process.env)), {
        limit,
        tables,
        log: (line) => console.log(JSON.stringify(line)),
        guard: async () => roomProblem(await diskRoom(pool), diskBytes, minimumFreeBytes),
        pauseMs: 2000,
      });
      console.log(`Emptied ${result.released} database copies (${megabytes(result.bytes)}). Failed: ${result.failed.length}.`);
      for (const f of result.failed) console.log("  failed:", f.id, "-", f.reason);
      if (result.stopped)
        console.log(`Stopped early: ${result.stopped} Files already emptied open from R2; the rest stay in the database.`);
      await room();
      await print("Still in the database with an R2 copy:");
      if (result.failed.length || result.stopped) process.exitCode = 1;
    }
  }
} finally {
  await pool.end();
}
