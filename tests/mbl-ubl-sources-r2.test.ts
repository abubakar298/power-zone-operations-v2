import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { testDatabase } from "./database.js";
import type { ObjectStore } from "../server/documents/r2-store.js";
import { useDocumentStore } from "../server/documents/stored-content.js";
import { copyPending } from "../server/documents/object-copies.js";
import { releaseVerified } from "../server/documents/release-copies.js";
import { MblInvoicesRepository } from "../server/mbl-invoices/repository.js";
import { UblRepository } from "../server/ubl/repository.js";
import { UblWorkflowRepository } from "../server/ubl/workflow-repository.js";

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
const scan = Buffer.from("%PDF-1.4 stamped MBL scan");
const stamped = (name: string) => ({ filename: name + " stamped.pdf", mediaType: "application/pdf" as const, base64: scan.toString("base64") });

test("MBL invoice files, weekly summaries and UBL source files move to R2 like the other documents", async () => {
  const db = await testDatabase();
  const store = new FakeStore();
  try {
    const admin = randomUUID();
    await db.pool.query("INSERT INTO users(id,email,display_name,role,password_hash) VALUES($1,'mbl-r2@example.test','MBL R2','Admin','x')", [admin]);
    const repo = new MblInvoicesRepository(db.pool, {
      secretKey: "isolated-mbl-test-secret-" + "x".repeat(20),
      transport: async () => "250 ok",
      now: () => new Date(Date.parse("2026-12-18T12:00:00+05:00")),
      billing: async () => ({ rows: [] }),
    } as any);
    const submit = async (number: string) => {
      const { id } = await repo.create(admin, { invoiceNumber: number, poReference: "1219999001", branch: "Branch " + number, description: "", amount: "660000", issueDate: null, invoicePending: false } as any);
      const d = await repo.detail(admin, id);
      await repo.recordSubmission(admin, id, { version: d.item.version, submittedOn: "2026-12-17", submittedBy: "", method: "By hand", stamped: stamped(number) } as any);
      return (await repo.detail(admin, id)).files[0];
    };

    // R2-only uploads on (the live setting): the stamped scan and the weekly PDF are kept only in R2.
    useDocumentStore(store, { r2OnlyUploads: true });
    const file = await submit("27-30001");
    assert.equal((await db.pool.query("SELECT content FROM mbl_invoice_files WHERE id=$1", [file.id])).rows[0].content, null);
    const copy = (await db.pool.query("SELECT sha256,size FROM document_object_copies WHERE source_table='mbl_invoice_files' AND source_id=$1", [file.id])).rows[0];
    assert.equal(copy.sha256, sha(scan));
    assert.equal(file.size, scan.length, "the page still shows the file size");
    assert.deepEqual((await repo.file(admin, file.id)).content, scan, "the scan opens from R2");

    const summary = await repo.makeNow(admin);
    assert.equal((await db.pool.query("SELECT pdf FROM mbl_weekly_summaries WHERE id=$1", [summary.id])).rows[0].pdf, null);
    const pdf = (await repo.summaryPdf(admin, summary.id)).pdf;
    assert.ok(pdf.subarray(0, 5).equals(Buffer.from("%PDF-")), "the weekly PDF opens from R2");
    assert.equal((await repo.summaries(admin)).rows[0].size, pdf.length);

    // Switch off: saved in the database as before; step 4 then empties it once R2 holds it.
    useDocumentStore(store);
    const older = await submit("27-30002");
    assert.ok((await db.pool.query("SELECT content FROM mbl_invoice_files WHERE id=$1", [older.id])).rows[0].content);
    await copyPending(db.pool, store, { limit: 100 });
    const tables = ["mbl_invoice_files", "mbl_weekly_summaries", "ubl_workflow_sources", "ubl_source_documents"];
    const sources = (await db.pool.query("SELECT configuration_id,content FROM ubl_source_documents ORDER BY configuration_id LIMIT 1")).rows[0];
    const workbook = (await db.pool.query("SELECT sha256,content FROM ubl_workflow_sources LIMIT 1")).rows[0];
    const result = await releaseVerified(db.pool, store, { limit: 100, tables });
    assert.equal(result.failed.length, 0);
    assert.ok(result.released >= 3);
    assert.equal((await db.pool.query("SELECT content FROM mbl_invoice_files WHERE id=$1", [older.id])).rows[0].content, null);
    assert.deepEqual((await repo.file(admin, older.id)).content, scan);

    // The seeded UBL proposal and workbook are emptied too and still open from R2.
    assert.ok(sources?.content && workbook?.content, "the UBL proposal and workbook are seeded");
    {
      assert.equal((await db.pool.query("SELECT content FROM ubl_source_documents WHERE configuration_id=$1", [sources.configuration_id])).rows[0].content, null);
      assert.deepEqual((await new UblRepository(db.pool).source(admin, sources.configuration_id)).content, sources.content);
    }
    {
      assert.equal((await db.pool.query("SELECT content FROM ubl_workflow_sources WHERE sha256=$1", [workbook.sha256])).rows[0].content, null);
      assert.deepEqual((await new UblWorkflowRepository(db.pool).sourceFile(admin, workbook.sha256)).content, workbook.content);
    }

    // Deleting and any other change stay refused.
    await assert.rejects(db.pool.query("DELETE FROM mbl_invoice_files WHERE id=$1", [older.id]), /immutable/);
    await assert.rejects(db.pool.query("UPDATE mbl_weekly_summaries SET automatic=NOT automatic WHERE id=$1", [summary.id]), /immutable/);
  } finally {
    useDocumentStore(undefined);
    await db.close();
  }
});
