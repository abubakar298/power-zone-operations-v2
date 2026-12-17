import { Decimal } from "decimal.js";
import type { Survey } from "./schema.js";
import type { CostLine, Masters } from "./engine.js";
import { HttpError } from "../http/errors.js";

/** The BOQ line of the (first) additional costing item (Solar Hybrid, BESS Only and Direct Product Sale). */
const ADDITIONAL_ITEM_KEY = "Additional Item";

type AdditionalItem = NonNullable<Survey["additionalItem"]>;

/**
 * The additional items of a BOQ: one (`additionalItem`, BOQs saved up to 17 December 2026) or several
 * (`additionalItems`, owner request, 17 December 2026). Accepts any saved survey, so it never fails on old data.
 */
export function additionalItemsOf(s: Pick<Survey, "additionalItem" | "additionalItems"> | undefined | null): AdditionalItem[] {
  if (!s) return [];
  if (Array.isArray(s.additionalItems) && s.additionalItems.length) return s.additionalItems;
  return s.additionalItem ? [s.additionalItem] : [];
}

/** The BOQ line key of additional item `index` (0-based): the first keeps "Additional Item", as on older BOQs. */
export function additionalItemKey(index: number) {
  return index === 0 ? ADDITIONAL_ITEM_KEY : `${ADDITIONAL_ITEM_KEY} ${index + 1}`;
}

export function isAdditionalItemKey(key: string) {
  return key === ADDITIONAL_ITEM_KEY || /^Additional Item \d+$/.test(key);
}

/** For each additional item: true when it is shown with the additional item above it as one price. */
export function additionalItemsCombined(s: Pick<Survey, "additionalItem" | "additionalItems"> | undefined | null) {
  return additionalItemsOf(s).map((item, index) => index > 0 && item.withPrevious === true);
}

/** The sales tax rate of the additional items: they are priced as one quotation group, so they share one rate. */
export function additionalItemsTaxRate(s: Pick<Survey, "additionalItem" | "additionalItems"> | undefined | null) {
  return additionalItemsOf(s)[0]?.taxRate;
}

/**
 * Several additional items are priced as one quotation group ("Additional item"), so they must share one sales tax
 * rate and one price basis. A BOQ keeps either the single or the list form.
 */
function checkAdditionalItems(s: Survey) {
  if (s.additionalItem && s.additionalItems?.length)
    throw new HttpError(400, "Send the additional items as one list.");
  const items = additionalItemsOf(s);
  if (new Set(items.map((i) => i.taxRate)).size > 1)
    throw new HttpError(400, "All additional items in one BOQ must use the same tax category.");
  if (new Set(items.map((i) => i.priceBasis ?? "cost")).size > 1)
    throw new HttpError(400, "All additional items in one BOQ must be priced the same way (selling price or unit cost).");
}

/**
 * Builds the additional items' lines from what the coordinator entered. Every value comes from the
 * document itself: an Item ID taken from the Items database only fills the form, and edits made here never
 * change the database or its prices (owner request, 15 December 2026). A selling price is quoted without markup.
 */
export function additionalItemLines(s: Survey): CostLine[] {
  checkAdditionalItems(s);
  return additionalItemsOf(s).map((a, index) => ({
    key: additionalItemKey(index),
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
  }));
}

/**
 * Records the stock identity of each additional item whose Item ID is in the Items database. An Item ID that is
 * not there yet stays in this document only, with a warning.
 */
export function linkAdditionalItems(m: Pick<Masters, "catalogue">, lines: CostLine[], s: Survey, warnings: string[]) {
  const several = additionalItemsOf(s).length > 1;
  additionalItemsOf(s).forEach((item, index) => {
    const id = item.itemId?.trim();
    const line = lines.find((l) => l.key === additionalItemKey(index));
    if (!id || !line) return;
    const stock = m.catalogue?.find((i) => i.item_id === id);
    if (!stock) {
      warnings.push(`Additional item${several ? ` ${index + 1}` : ""}: Item ID ${id} is not in the Items database. It is kept in this document only.`);
      return;
    }
    line.itemId = stock.item_id;
    line.itemVersion = stock.version;
    line.stockBrand = stock.payload.brandCategory;
    line.costingCategory = stock.payload.category;
    if (stock.rate_key) line.rateKey = stock.rate_key;
  });
}
