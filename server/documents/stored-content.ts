import { HttpError } from "../http/errors.js";
import { sha256Hex, type ObjectStore } from "./r2-store.js";
import { fileSources, fileType, objectKey } from "./object-copies.js";

// Cloudflare R2 rollout, step 2: reading stored files.
// The database copy is used whenever it is there (today: every file), so
// nothing changes while the database still holds the files. Only when a
// database copy is empty is the file read from R2, using the copy recorded
// in document_object_copies, and checked against its recorded sha256. This
// lets later steps stop saving, and then empty, the database copies without
// breaking downloads, emails, closures or packages.

interface Db {
  query(text: string, values?: unknown[]): Promise<{ rows: any[] }>;
}

let store: ObjectStore | undefined;
let r2OnlyUploads = false;

/**
 * Set at server start when DOCUMENT_STORAGE=r2 (and in tests). Undefined turns R2 reads off.
 * r2OnlyUploads (step 3, DOCUMENT_R2_ONLY_UPLOADS=true) stores new uploads only in R2.
 */
export function useDocumentStore(next: ObjectStore | undefined, options: { r2OnlyUploads?: boolean } = {}) {
  store = next;
  r2OnlyUploads = !!next && !!options.r2OnlyUploads;
}

const present = (value: unknown): value is Buffer => Buffer.isBuffer(value) && value.length > 0;

async function recordedCopy(db: Db, table: string, column: string, id: unknown) {
  if (!store || id === undefined || id === null) return undefined;
  // Copies are recorded by key::text, and PostgreSQL writes a uuid in lower case.
  const key = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(id)) ? String(id).toLowerCase() : String(id);
  return (
    await db.query(
      "SELECT object_key,sha256,size FROM document_object_copies WHERE source_table=$1 AND source_column=$2 AND source_id=$3",
      [table, column, key],
    )
  ).rows[0] as { object_key: string; sha256: string; size: string | number } | undefined;
}

/**
 * File bytes: the database copy when present, otherwise the verified R2 copy.
 * Returns the database value unchanged (null/undefined) when there is no R2 copy.
 */
export async function storedContent(
  db: Db,
  table: string,
  column: string,
  id: unknown,
  inDatabase: Buffer | null | undefined,
): Promise<Buffer | null | undefined> {
  if (present(inDatabase)) return inDatabase;
  const copy = await recordedCopy(db, table, column, id);
  if (!copy) return inDatabase;
  let bytes: Buffer | undefined;
  try {
    bytes = await store!.get(copy.object_key);
  } catch {
    throw new HttpError(503, "This file could not be loaded from file storage. Please try again.");
  }
  if (!bytes || sha256Hex(bytes) !== copy.sha256)
    throw new HttpError(503, "This file is unavailable in file storage or failed its integrity check.");
  return bytes;
}

/** Fills row[field] from R2 when its database copy is empty; returns the same row. */
export async function withStoredContent<T extends Record<string, any> | undefined>(
  db: Db,
  table: string,
  row: T,
  options: { id: unknown; column?: string; field?: string },
): Promise<T> {
  if (!row) return row;
  const column = options.column ?? "content";
  const field = options.field ?? column;
  const value = row[field];
  if (present(value)) return row;
  const bytes = await storedContent(db, table, column, options.id, value);
  if (bytes !== value) (row as Record<string, any>)[field] = bytes;
  return row;
}

/** The first bytes of a file (as `substring(content from 1 for N)` gives), for file-type checks. */
export async function storedHeader(
  db: Db,
  table: string,
  id: unknown,
  inDatabase: Buffer | null | undefined,
  length = 4096,
) {
  if (present(inDatabase)) return inDatabase;
  if (store?.getStart) {
    // Only the first bytes are fetched (used for file-type checks); a download
    // still reads the whole file and checks its sha256.
    const copy = await recordedCopy(db, table, "content", id);
    if (!copy) return inDatabase;
    let part: Buffer | undefined;
    try {
      part = await store.getStart(copy.object_key, length);
    } catch {
      throw new HttpError(503, "This file could not be loaded from file storage. Please try again.");
    }
    if (!part?.length) throw new HttpError(503, "This file is unavailable in file storage.");
    return part;
  }
  const bytes = await storedContent(db, table, "content", id, inDatabase);
  return present(bytes) ? bytes.subarray(0, length) : bytes;
}

/** File size in bytes (as `octet_length(content)` gives), from the recorded R2 copy when the database copy is empty. */
export async function storedSize(
  db: Db,
  table: string,
  id: unknown,
  inDatabase: number | string | null | undefined,
) {
  if (inDatabase !== null && inDatabase !== undefined && Number(inDatabase) > 0) return inDatabase;
  const copy = await recordedCopy(db, table, "content", id);
  return copy ? Number(copy.size) : inDatabase;
}

// Step 3: saving new uploads.
// The size limits the database checks today (CHECK octet_length(content) <= ...),
// applied here too because an R2-only row leaves the column empty.
const sizeLimits: Record<string, number> = {
  operations_board_files: 26214400,
  project_workflow_files: 8388608,
  customer_po_documents: 8388608,
  inventory_material_evidence: 15728640,
  mbl_invoice_files: 15728640,
};

export interface StoredUpload {
  /** The value for the bytea column: the bytes, or null when the file is in R2 only. */
  content: Buffer | null;
  /** Call in the same transaction, only after the row was really inserted. */
  record(db: Db): Promise<void>;
}

/**
 * Prepares a new file for saving. With R2-only uploads on, the file is put in R2,
 * read back and checked; the row then stores NULL and record() registers the copy.
 * Otherwise, or if anything about R2 fails, the bytes go into the database exactly
 * as before (the step 1 copier moves them to R2 later), so R2 never blocks an upload.
 */
export async function storeUpload(
  table: string,
  column: string,
  id: string,
  bytes: Buffer,
  info: { media?: string | null; name?: string | null; log?: (line: Record<string, unknown>) => void } = {},
): Promise<StoredUpload> {
  const inDatabase: StoredUpload = { content: bytes, record: async () => undefined };
  const source = fileSources.find((s) => s.table === table && s.column === column);
  const limit = sizeLimits[table];
  if (!store || !r2OnlyUploads || !source || !bytes.length || (limit !== undefined && bytes.length > limit))
    return inDatabase;
  const { ext, type } = fileType(source, info.media, info.name);
  const key = objectKey(source, id, new Date(), ext);
  const hash = sha256Hex(bytes);
  try {
    await store.put(key, bytes, type);
    const back = await store.get(key);
    if (!back || sha256Hex(back) !== hash) throw new Error("R2 copy does not match the uploaded file");
  } catch (error) {
    (info.log ?? ((line) => console.error(JSON.stringify(line))))({
      event: "document_storage.r2_upload_fallback",
      table,
      column,
      id,
      reason: error instanceof Error ? error.message : "Unknown error",
    });
    return inDatabase;
  }
  return {
    content: null,
    record: async (db) => {
      await db.query(
        `INSERT INTO document_object_copies(source_table,source_column,source_id,object_key,sha256,size)
         VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
        [table, column, id, key, hash, bytes.length],
      );
    },
  };
}
