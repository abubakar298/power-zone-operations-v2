import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { testDatabase } from "./database.js";
import type { ObjectStore } from "../server/documents/r2-store.js";
import { useDocumentStore } from "../server/documents/stored-content.js";
import { OrdersRepository } from "../server/orders/repository.js";

class FakeStore implements ObjectStore {
  objects = new Map<string, Buffer>();
  fail = false;
  async put(key: string, body: Buffer) {
    if (this.fail) throw new Error("R2 upload failed with status 503");
    if (this.objects.has(key)) return "exists" as const;
    this.objects.set(key, Buffer.from(body));
    return "created" as const;
  }
  async get(key: string) {
    return this.objects.get(key);
  }
}
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

test("R2-only uploads: the row keeps no bytes, the verified copy is recorded, and the file still opens", async () => {
  const db = await testDatabase();
  const store = new FakeStore();
  try {
    const user = randomUUID();
    await db.pool.query("INSERT INTO users(id,email,display_name,role,password_hash) VALUES($1,'r2only@example.test','R2 Only','Admin','x')", [user]);
    const orders = new OrdersRepository(db.pool);
    const po = Buffer.from("%PDF-1.7 customer purchase order");

    // Switch off (today): saved in the database exactly as before, nothing sent to R2.
    useDocumentStore(store);
    const before = await orders.upload(user, "PO.pdf", "application/pdf", po);
    assert.deepEqual((await db.pool.query("SELECT content FROM customer_po_documents WHERE id=$1", [before.id])).rows[0].content, po);
    assert.equal(store.objects.size, 0);

    // Switch on: stored only in R2, the row's column is empty, the copy is recorded.
    useDocumentStore(store, { r2OnlyUploads: true });
    const saved = await orders.upload(user, "PO.pdf", "application/pdf", po);
    assert.equal((await db.pool.query("SELECT content FROM customer_po_documents WHERE id=$1", [saved.id])).rows[0].content, null);
    const copy = (await db.pool.query("SELECT object_key,sha256,size FROM document_object_copies WHERE source_table='customer_po_documents' AND source_id=$1", [saved.id])).rows[0];
    assert.equal(copy.sha256, sha(po));
    assert.equal(Number(copy.size), po.length);
    assert.deepEqual(store.objects.get(copy.object_key), po);
    // Opening it reads the R2 copy (step 2).
    assert.deepEqual((await orders.document(user, saved.id)).content, po);

    // R2 down: the upload still works, saved in the database as before.
    store.fail = true;
    const fallback = await orders.upload(user, "PO.pdf", "application/pdf", po);
    assert.deepEqual((await db.pool.query("SELECT content FROM customer_po_documents WHERE id=$1", [fallback.id])).rows[0].content, po);
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM document_object_copies WHERE source_id=$1", [fallback.id])).rows[0].n, 0);
  } finally {
    useDocumentStore(undefined);
    await db.close();
  }
});
