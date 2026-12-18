import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { ObjectStore } from "../server/documents/r2-store.js";
import {
  storedContent,
  storedHeader,
  storedSize,
  storeUpload,
  useDocumentStore,
  withStoredContent,
} from "../server/documents/stored-content.js";

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

class FakeStore implements ObjectStore {
  objects = new Map<string, Buffer>();
  gets = 0;
  fail = false;
  async put(key: string, body: Buffer) {
    if (this.fail) throw new Error("R2 upload failed with status 503");
    // Like R2Store: never overwrites an existing key.
    if (this.objects.has(key)) return "exists" as const;
    this.objects.set(key, body);
    return "created" as const;
  }
  async get(key: string) {
    this.gets++;
    if (this.fail) throw new Error("R2 download failed with status 500");
    return this.objects.get(key);
  }
}

/** A database with only the R2 copy register, answering the helper's one lookup. */
function fakeDb(copies: { table: string; column: string; id: string; key: string; sha256: string; size: number }[]) {
  const queries: unknown[][] = [];
  return {
    queries,
    async query(_text: string, values: unknown[] = []) {
      queries.push(values);
      const [table, column, id] = values;
      const found = copies.find((c) => c.table === table && c.column === column && c.id === id);
      return { rows: found ? [{ object_key: found.key, sha256: found.sha256, size: String(found.size) }] : [] };
    },
  };
}

test("a database copy is always used as it is: no R2 lookup, nothing changes", async () => {
  const store = new FakeStore();
  useDocumentStore(store);
  try {
    const db = fakeDb([]);
    const file = Buffer.from("%PDF signed DO");
    assert.equal(await storedContent(db, "operations_board_files", "content", "a", file), file);
    const row = { filename: "DO.pdf", content: file };
    assert.equal(await withStoredContent(db, "operations_board_files", row, { id: "a" }), row);
    assert.equal(row.content, file);
    const head = file.subarray(0, 4);
    assert.equal(await storedHeader(db, "operations_board_files", "a", head), head);
    assert.equal(await storedSize(db, "customer_po_documents", "a", 12), 12);
    assert.equal(db.queries.length, 0);
    assert.equal(store.gets, 0);
  } finally {
    useDocumentStore(undefined);
  }
});

test("without R2 switched on, an empty database copy stays empty (today's behaviour)", async () => {
  useDocumentStore(undefined);
  const db = fakeDb([{ table: "survey_uploads", column: "content", id: "a", key: "survey-uploads/a.pdf", sha256: "0".repeat(64), size: 3 }]);
  assert.equal(await storedContent(db, "survey_uploads", "content", "a", null), null);
  const row = { content: null };
  await withStoredContent(db, "survey_uploads", row, { id: "a" });
  assert.equal(row.content, null);
  assert.equal(await storedSize(db, "survey_uploads", "a", null), null);
  assert.equal(db.queries.length, 0);
});

test("an emptied database copy is read from R2 and checked against its recorded sha256", async () => {
  const store = new FakeStore();
  useDocumentStore(store);
  try {
    const photo = Buffer.from("\xff\xd8\xff site photo bytes", "latin1");
    const xlsx = Buffer.from("PK workbook");
    store.objects.set("qc-evidence/2026/11/a.jpg", photo);
    store.objects.set("ubl/survey-packages/p-xlsx.xlsx", xlsx);
    const db = fakeDb([
      { table: "operations_board_files", column: "content", id: "a", key: "qc-evidence/2026/11/a.jpg", sha256: sha(photo), size: photo.length },
      { table: "ubl_survey_review_packages", column: "xlsx", id: "p", key: "ubl/survey-packages/p-xlsx.xlsx", sha256: sha(xlsx), size: xlsx.length },
    ]);
    assert.deepEqual(await storedContent(db, "operations_board_files", "content", "a", null), photo);
    const row = { filename: "Photo.jpg", content: null as Buffer | null };
    await withStoredContent(db, "operations_board_files", row, { id: "a" });
    assert.deepEqual(row.content, photo);
    const pkg = { id: "p", xlsx: null as Buffer | null };
    await withStoredContent(db, "ubl_survey_review_packages", pkg, { id: "p", column: "xlsx" });
    assert.deepEqual(pkg.xlsx, xlsx);
    assert.deepEqual(await storedHeader(db, "operations_board_files", "a", null, 3), photo.subarray(0, 3));
    assert.equal(await storedSize(db, "operations_board_files", "a", null), photo.length);
    // A file with no recorded R2 copy keeps its empty database value.
    assert.equal(await storedContent(db, "operations_board_files", "content", "missing", null), null);
  } finally {
    useDocumentStore(undefined);
  }
});

test("a changed, missing or unreachable R2 copy is refused, never served", async () => {
  const store = new FakeStore();
  useDocumentStore(store);
  try {
    const db = fakeDb([
      { table: "customer_po_documents", column: "content", id: "bad", key: "customer-po/bad.pdf", sha256: sha(Buffer.from("original")), size: 8 },
      { table: "customer_po_documents", column: "content", id: "gone", key: "customer-po/gone.pdf", sha256: sha(Buffer.from("x")), size: 1 },
    ]);
    store.objects.set("customer-po/bad.pdf", Buffer.from("tampered"));
    await assert.rejects(storedContent(db, "customer_po_documents", "content", "bad", null), { status: 503 });
    await assert.rejects(storedContent(db, "customer_po_documents", "content", "gone", null), { status: 503 });
    store.fail = true;
    await assert.rejects(storedContent(db, "customer_po_documents", "content", "bad", null), { status: 503 });
  } finally {
    useDocumentStore(undefined);
  }
});

test("uploads go to the database while R2-only uploads are off (today's behaviour)", async () => {
  const store = new FakeStore();
  const file = Buffer.from("%PDF upload");
  for (const setup of [() => useDocumentStore(undefined), () => useDocumentStore(store), () => useDocumentStore(undefined, { r2OnlyUploads: true })]) {
    setup();
    const db = fakeDb([]);
    const stored = await storeUpload("customer_po_documents", "content", "11111111-1111-4111-8111-111111111111", file, { media: "application/pdf" });
    assert.equal(stored.content, file);
    await stored.record(db);
    assert.equal(db.queries.length, 0);
  }
  assert.equal(store.objects.size, 0);
  useDocumentStore(undefined);
});

test("with R2-only uploads on, a file is put in R2, checked, and recorded only when asked", async () => {
  const store = new FakeStore();
  useDocumentStore(store, { r2OnlyUploads: true });
  try {
    const id = "22222222-2222-4222-8222-222222222222";
    const photo = Buffer.from([0xff, 0xd8, 0xff, 1, 2, 3]);
    const stored = await storeUpload("operations_board_files", "content", id, photo, { media: "image/jpeg", name: "Site.JPG" });
    assert.equal(stored.content, null);
    const [key] = [...store.objects.keys()];
    assert.match(key!, new RegExp(`^qc-evidence/\\d{4}/\\d{2}/${id}\\.jpg$`));
    assert.deepEqual(store.objects.get(key!), photo);
    const db = fakeDb([]);
    await stored.record(db);
    assert.deepEqual(db.queries, [["operations_board_files", "content", id, key, sha(photo), photo.length]]);
  } finally {
    useDocumentStore(undefined);
  }
});

test("R2-only uploads fall back to the database when R2 fails, the copy differs, or the file is over the database's size limit", async () => {
  const store = new FakeStore();
  const logs: Record<string, unknown>[] = [];
  useDocumentStore(store, { r2OnlyUploads: true });
  try {
    const file = Buffer.from("%PDF evidence");
    store.fail = true;
    const down = await storeUpload("project_workflow_files", "content", "33333333-3333-4333-8333-333333333333", file, { media: "application/pdf", log: (l) => logs.push(l) });
    assert.equal(down.content, file);
    assert.equal(logs[0]?.event, "document_storage.r2_upload_fallback");
    store.fail = false;
    // A key already holding other bytes is never trusted.
    const now = new Date();
    store.objects.set(`customer-po/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, "0")}/x.pdf`, Buffer.from("other"));
    const differs = await storeUpload("customer_po_documents", "content", "x", file, { media: "application/pdf", log: (l) => logs.push(l) });
    assert.equal(differs.content, file);
    // Over 8 MB: the database refuses it exactly as today.
    const big = Buffer.alloc(8388609, 1);
    const tooBig = await storeUpload("customer_po_documents", "content", "44444444-4444-4444-8444-444444444444", big, { media: "application/pdf" });
    assert.equal(tooBig.content, big);
    assert.equal(store.objects.size, 1);
    // A table R2 does not know keeps its bytes.
    const unknown = await storeUpload("accounts_source_registers", "content", "y", file);
    assert.equal(unknown.content, file);
  } finally {
    useDocumentStore(undefined);
  }
});

test("the photo check reads only the first bytes of an R2-only file", async () => {
  const store = new FakeStore();
  const starts: [string, number][] = [];
  const ranged: ObjectStore = {
    put: (k, b) => store.put(k, b),
    get: async () => { throw new Error("whole file must not be downloaded"); },
    getStart: async (key, length) => { starts.push([key, length]); return store.objects.get(key)?.subarray(0, length); },
  };
  useDocumentStore(ranged);
  try {
    const photo = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(10000, 7)]);
    store.objects.set("qc-evidence/2026/12/p.jpg", photo);
    const db = fakeDb([{ table: "operations_board_files", column: "content", id: "p", key: "qc-evidence/2026/12/p.jpg", sha256: sha(photo), size: photo.length }]);
    assert.deepEqual(await storedHeader(db, "operations_board_files", "p", null), photo.subarray(0, 4096));
    assert.deepEqual(starts, [["qc-evidence/2026/12/p.jpg", 4096]]);
    assert.equal(await storedHeader(db, "operations_board_files", "none", null), null);
  } finally {
    useDocumentStore(undefined);
  }
});
