import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { testDatabase } from "./database.js";
import type { ObjectStore } from "../server/documents/r2-store.js";
import { storeUpload, useDocumentStore } from "../server/documents/stored-content.js";
import { copyPending } from "../server/documents/object-copies.js";
import { releaseVerified } from "../server/documents/release-copies.js";
import { transaction } from "../server/db/transaction.js";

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

const insert = "INSERT INTO ubl_survey_review_packages(id,request_key,created_by,status,snapshot,xlsx,report_pdf) VALUES($1,$2,$3,$4,'{}',$5,$6)";

test("Submitted UBL survey packages may keep their Excel and PDF in R2, never with no file at all", async () => {
  const db = await testDatabase();
  const store = new FakeStore();
  try {
    const user = randomUUID();
    await db.pool.query("INSERT INTO users(id,email,display_name,role,password_hash) VALUES($1,'ubl-r2@example.test','UBL R2','Coordinator','x')", [user]);
    const xlsx = Buffer.from("PK xlsx bytes"), pdf = Buffer.from("%PDF-1.7 summary");

    // No bytes and no R2 copy: still refused.
    await assert.rejects(
      db.pool.query(insert, [randomUUID(), randomUUID(), user, "Submitted for Management", null, null]),
      /needs its saved report and Excel file/,
    );
    // Saved for combining has no files yet, as before.
    await db.pool.query(insert, [randomUUID(), randomUUID(), user, "Saved for combining", null, null]);
    // Files in the database, as before.
    const inDatabase = randomUUID();
    await db.pool.query(insert, [inDatabase, randomUUID(), user, "Submitted for Management", xlsx, pdf]);

    // R2-only uploads on (the live setting): the submission is saved, files only in R2.
    useDocumentStore(store, { r2OnlyUploads: true });
    const inR2 = randomUUID();
    await transaction(db.pool, async (c: any) => {
      const storedXlsx = await storeUpload("ubl_survey_review_packages", "xlsx", inR2, xlsx);
      const storedPdf = await storeUpload("ubl_survey_review_packages", "report_pdf", inR2, pdf);
      assert.equal(storedXlsx.content, null);
      await c.query(insert, [inR2, randomUUID(), user, "Submitted for Management", storedXlsx.content, storedPdf.content]);
      await storedXlsx.record(c);
      await storedPdf.record(c);
    });
    const saved = (await db.pool.query("SELECT xlsx,report_pdf FROM ubl_survey_review_packages WHERE id=$1", [inR2])).rows[0];
    assert.equal(saved.xlsx, null);
    assert.equal(saved.report_pdf, null);
    const copies = (await db.pool.query("SELECT count(*)::int AS n FROM document_object_copies WHERE source_id=$1", [inR2])).rows[0].n;
    assert.equal(copies, 2);

    // Step 4: an older submitted package's files can now be emptied once R2 holds them.
    useDocumentStore(store);
    await copyPending(db.pool, store, { limit: 10 });
    const result = await releaseVerified(db.pool, store, { limit: 10, tables: ["ubl_survey_review_packages"] });
    assert.equal(result.failed.length, 0);
    assert.equal(result.released, 2);
    const emptied = (await db.pool.query("SELECT xlsx,report_pdf FROM ubl_survey_review_packages WHERE id=$1", [inDatabase])).rows[0];
    assert.equal(emptied.xlsx, null);
    assert.equal(emptied.report_pdf, null);
  } finally {
    useDocumentStore(undefined);
    await db.close();
  }
});
