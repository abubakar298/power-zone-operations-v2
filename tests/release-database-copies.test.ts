import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { testDatabase } from "./database.js";
import type { ObjectStore } from "../server/documents/r2-store.js";
import { copyPending } from "../server/documents/object-copies.js";
import { diskRoom, releaseSources, releaseSummary, releaseVerified } from "../server/documents/release-copies.js";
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

test("no table the command empties still has a lock that refuses every change", async () => {
  // 21 Dec 2026: migration 328 missed project_workflow_files (its lock is made in a loop in
  // migration 059), so the database refused every file of that table.
  const db = await testDatabase();
  try {
    const locked = (
      await db.pool.query(
        `SELECT DISTINCT c.relname FROM pg_trigger t
           JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_proc p ON p.oid=t.tgfoid
          WHERE NOT t.tgisinternal AND p.proname='prevent_master_version_mutation'
            AND (t.tgtype & 16) <> 0 AND c.relname = ANY($1::text[])
          ORDER BY 1`,
        [releaseSources.map((s) => s.table)],
      )
    ).rows.map((r) => r.relname);
    assert.deepEqual(locked, []);
    // Project workflow files: deletes still refused, emptying goes through the checked function.
    const triggers = (
      await db.pool.query(
        `SELECT p.proname, (t.tgtype & 8) <> 0 AS on_delete, (t.tgtype & 16) <> 0 AS on_update
           FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_proc p ON p.oid=t.tgfoid
          WHERE NOT t.tgisinternal AND c.relname='project_workflow_files' ORDER BY 1`,
      )
    ).rows;
    assert.deepEqual(triggers, [
      { proname: "prevent_master_version_mutation", on_delete: true, on_update: false },
      { proname: "release_verified_file_copy", on_delete: false, on_update: true },
    ]);
  } finally {
    await db.close();
  }
});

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

    // The disk reading works on a real database (sizes are numbers, logbook state is known).
    const room = await diskRoom(db.pool);
    assert.ok(room.database > 0);
    assert.ok(room.wal >= 0);
    assert.equal(typeof room.archiveFailing, "boolean");

    // The safety check runs before every file: once it reports a problem the run stops there.
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    for (const [n, id] of ids.entries()) {
      const bytes = Buffer.from(`%PDF-1.7 guarded ${n}`);
      await db.pool.query("INSERT INTO customer_po_documents(id,owner_id,filename,mime,sha256,content) VALUES($1,$2,'G.pdf','application/pdf',$3,$4)", [id, user, sha(bytes), bytes]);
    }
    await copyPending(db.pool, store, { limit: 1000 });
    // (The file with the wrong record above is tried again and fails; it does not count.)
    let emptied = 0;
    const guarded = await releaseVerified(db.pool, store, {
      limit: 100,
      tables: ["customer_po_documents"],
      log: (line) => void (line.event === "document_storage.released" && emptied++),
      guard: async () => (emptied ? "Not enough free disk" : undefined),
    });
    assert.equal(guarded.released, 1);
    assert.equal(guarded.stopped, "Not enough free disk");
    // Late.pdf now has a copy too, so any one of these four may be the one emptied.
    const left = (await db.pool.query("SELECT count(*)::int AS n FROM customer_po_documents WHERE id = ANY($1::uuid[]) AND content IS NOT NULL", [[...ids, notCopiedId]])).rows[0].n;
    assert.equal(left, 3);
  } finally {
    useDocumentStore(undefined);
    await db.close();
  }
});
