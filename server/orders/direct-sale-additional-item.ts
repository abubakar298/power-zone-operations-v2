import type { Pool, PoolClient } from "pg";
import { HttpError } from "../http/errors.js";
import { quotationPriceUnapproved } from "../../shared/quotation-item-price.js";
import { additionalItemKey, additionalItemsOf } from "../boq/additional-item.js";

/**
 * Direct Product Sale: an IPO is built only when every item added in the document matches the Items database
 * (owner request, 15 December 2026). A quotation may carry Item IDs kept in that document only, so it can reach the
 * customer quickly; before Confirm Sale each Item ID must be in the Items database with a rate approved by
 * Management, and the quotation must use it, so Inventory DOs and the Peachtree split find the item. This covers
 * the additional items and rows added in the document. Other BOQ types are unaffected.
 */
export async function requireDatabaseAdditionalItem(c: Pool | PoolClient, boq: any) {
  if (boq?.survey?.family !== "direct-product") return;
  const revise = "Then revise the quotation so the item matches the Items database before Confirm Sale.";
  const added: { id: string; name: string; line: any }[] = [];
  additionalItemsOf(boq.survey).forEach((extra, index) =>
    added.push({
      id: String(extra.itemId ?? "").trim(),
      name: extra.description || "The additional item",
      line: (boq.lines ?? []).find((l: any) => l.key === additionalItemKey(index)),
    }),
  );
  (boq.survey.directProducts ?? []).forEach((row: any, index: number) => {
    if (row.kind === "custom")
      added.push({
        id: String(row.key ?? "").trim(),
        name: row.description || "An added row",
        line: (boq.lines ?? []).find((l: any) => l.key === `Document item ${index + 1}`),
      });
  });
  for (const { id, name, line } of added) {
    if (!id)
      throw new HttpError(422, `${name} has no Item ID. Add the item to the Items database and get its rate approved by Management. ${revise}`);
    const stock = (await c.query("SELECT item_id,rate_key FROM inventory_catalogue_final_current WHERE item_id=$1", [id])).rows[0];
    if (!stock)
      throw new HttpError(422, `Item ID ${id} (${name}) is not in the Items database. Add it to the Items database and get its rate approved by Management. ${revise}`);
    const rate = stock.rate_key
      ? (await c.query("SELECT r.rate,r.status,i.pricing_basis,i.default_category FROM rate_versions r JOIN item_master i ON i.key=r.key WHERE r.key=$1 ORDER BY r.version DESC LIMIT 1", [stock.rate_key])).rows[0]
      : undefined;
    if (!rate || rate.rate === null || rate.status === "Inactive" || quotationPriceUnapproved(rate))
      throw new HttpError(422, `Item ID ${id} (${name}) has no rate approved by Management yet. Get its rate approved first. ${revise}`);
    if (line?.itemId !== id)
      throw new HttpError(422, `Item ID ${id} was added to the Items database after this quotation was prepared. ${revise}`);
  }
}
