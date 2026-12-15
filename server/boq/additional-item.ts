import { Decimal } from "decimal.js";
import type { Survey } from "./schema.js";
import type { CostLine, Masters } from "./engine.js";

/** The BOQ line of the additional costing item (Solar Hybrid, BESS Only and Direct Product Sale). */
export const ADDITIONAL_ITEM_KEY = "Additional Item";

/**
 * Builds the additional item's line from what the coordinator entered. Every value comes from the
 * document itself: an Item ID taken from the Items database only fills the form, and edits made here never
 * change the database or its prices (owner request, 15 December 2026). A selling price is quoted without markup.
 */
export function additionalItemLine(s: Survey): CostLine | undefined {
  const a = s.additionalItem;
  if (!a) return undefined;
  return {
    key: ADDITIONAL_ITEM_KEY,
    description: a.description,
    specification: a.specification || null,
    specVersion: null,
    brand: "",
    brandAlternatives: [],
    qty: a.qty,
    unit: a.unit,
    rate: a.unitCost,
    rateVersion: 0,
    rateStatus: "Active",
    ...(a.priceBasis === "selling" ? { sellingPrice: true as const } : {}),
    total: new Decimal(a.qty).mul(a.unitCost).toString(),
    phase: "EPC",
    epc: "Installation Cost",
  };
}

/**
 * Records the stock identity of an additional item whose Item ID is in the Items database. An Item ID that is
 * not there yet stays in this document only, with a warning.
 */
export function linkAdditionalItem(m: Pick<Masters, "catalogue">, lines: CostLine[], s: Survey, warnings: string[]) {
  const id = s.additionalItem?.itemId?.trim();
  const line = lines.find((l) => l.key === ADDITIONAL_ITEM_KEY);
  if (!id || !line) return;
  const stock = m.catalogue?.find((i) => i.item_id === id);
  if (!stock) {
    warnings.push(`Additional item: Item ID ${id} is not in the Items database. It is kept in this document only.`);
    return;
  }
  line.itemId = stock.item_id;
  line.itemVersion = stock.version;
  line.stockBrand = stock.payload.brandCategory;
  line.costingCategory = stock.payload.category;
  if (stock.rate_key) line.rateKey = stock.rate_key;
}
