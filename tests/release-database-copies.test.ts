import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { testDatabase } from "./database.js";
import type { ObjectStore } from "../server/documents/r2-store.js";
import { copyPending } from "../server/documents/object-copies.js";
import { releaseSummary, releaseVerified } from "../server/documents/release-copies.js";
import { useDocumentStore } from "../server/documents/stored-content.js";
import { OrdersRepository } from "../server/orders/repository.js";

class FakeStore implements ObjectStore {
  objects = new Map<string, Buffer>();
  async put(key: string, body: Buffer) {
    if (this.objects.has(key)) return "exists" as const;
    this.objects.set(key, Buffer.from(body));
    return "created" as const;
  }
  async get(key: string) {
    return this.objects.get(key);
  }
}
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const immutable = /immutable/;

test("step 4: a database copy is emptied only after its R2 copy is checked, and the lock refuses everything else", async () => {
  const db = await testDatabase();
  const store = new FakeStore();
  try {
    const user = randomUUID();
    await db.pool.query("INSERT INTO users(id,email,display_name,role,password_hash) VALUES($1,'release@example.test','Release Test','Admin','x')", [user]);
    const po = Buffer.from("%PDF-1.7 customer PO"), other = Buffer.from("%PDF-1.7 second PO"), notCopied = Buffer.from("%PDF-1.7 not copied");
    const poId = randomUUID(), otherId = randomUUID(), notCopiedId = randomUUID();
    for (const [id, bytes] of [[poId, po], [otherId, other]] as const)
      await db.pool.query("INSERT INTO customer_po_documents(id,owner_id,filename,mime,sha256,content) VALUES($1,$2,'PO.pdf','application/pdf',$3,$4)", [id, user, sha(bytes), bytes]);
    await copyPending(db.pool, store, { limit: 1000 });
    // Added after the copy run: it has no R2 copy.
    await db.pool.query("INSERT INTO customer_po_documents(id,owner_id,filename,mime,sha256,content) VALUES($1,$2,'Late.pdf','application/pdf',$3,$4)", [notCopiedId, user, sha(notCopied), notCopied]);

    // The lock still refuses deletes, other changes, and emptying without a matching R2 copy.
    await assert.rejects(db.pool.query("DELETE FROM customer_po_documents WHERE id=$1", [poId]), immutable);
    await assert.rejects(db.pool.query("UPDATE customer_po_documents SET filename='Renamed.pdf' WHERE id=$1", [poId]), immutable);
    await assert.rejects(db.pool.query("UPDATE customer_po_documents SET content=NULL, filename='Renamed.pdf' WHERE id=$1", [poId]), immutable);
    await assert.rejects(db.pool.query("UPDATE customer_po_documents SET content=$2 WHERE id=$1", [poId, Buffer.from("%PDF swapped")]), immutable);
    await assert.rejects(db.pool.query("UPDATE customer_po_documents SET content=NULL WHERE id=$1", [notCopiedId]), immutable);
    // A record whose sha256 does not match the database bytes is not enough either.
    await db.pool.query("UPDATE document_object_copies SET sha256=$2 WHERE source_table='customer_po_documents' AND source_id=$1", [otherId, sha(Buffer.from("x"))]);
    await assert.rejects(db.pool.query("UPDATE customer_po_documents SET content=NULL WHERE id=$1", [otherId]), immutable);

    // Dry run counts only files with a recorded copy of the same size.
    const summary = (await releaseSummary(db.pool, ["customer_po_documents"]))[0]!;
    assert.equal(summary.files, 2);

    // A changed R2 object stops the release of that file; the other one goes through.
    const poKey = (await db.pool.query("SELECT object_key FROM document_object_copies WHERE source_table='customer_po_documents' AND source_id=$1", [poId])).rows[0].object_key;
    const result = await releaseVerified(db.pool, store, { limit: 100, tables: ["customer_po_documents"] });
    assert.equal(result.released, 1);
    assert.deepEqual(result.failed.map((f) => f.id), [`customer_po_documents:content:${otherId}`]);
    const rows = Object.fromEntries((await db.pool.query("SELECT id::text, content, filename, sha256 FROM customer_po_documents WHERE owner_id=$1", [user])).rows.map((r) => [r.id, r]));
    assert.equal(rows[poId].content, null);
    assert.equal(rows[poId].filename, "PO.pdf");
    assert.equal(rows[poId].sha256, sha(po));
    assert.deepEqual(rows[otherId].content, other);
    assert.deepEqual(rows[notCopiedId].content, notCopied);
    assert.deepEqual(store.objects.get(poKey), po);

    // An emptied row still cannot be deleted or changed, and the file still opens from R2.
    await assert.rejects(db.pool.query("DELETE FROM customer_po_documents WHERE id=$1", [poId]), immutable);
    await assert.rejects(db.pool.query("UPDATE customer_po_documents SET content=$2 WHERE id=$1", [poId, po]), immutable);
    useDocumentStore(store);
    assert.deepEqual((await new OrdersRepository(db.pool).document(user, poId)).content, po);

    // Running again changes nothing more for files already emptied.
    const again = await releaseVerified(db.pool, store, { limit: 100, tables: ["customer_po_documents"] });
    assert.equal(again.released, 0);
  } finally {
    useDocumentStore(undefined);
    await db.close();
  }
});
