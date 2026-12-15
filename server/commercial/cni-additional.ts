import { Decimal } from "decimal.js";
import { z } from "zod";
import { cashDeal, sellingFactor } from "./deal.js";

/**
 * C&I BESS additional costing item (owner request, 15 December 2026; Abu Bakar approved). The cabinet keeps its
 * fixed price, discount and minimum; the additional item is added on top at the selling price the coordinator
 * enters per unit before tax. Its Item ID (existing or new) stays in this document only: the Items database never
 * changes. Unlike Direct Product Sale, Confirm Sale does not require the Item ID to be in the database.
 */
export const cniAdditionalSchema = z
  .object({
    itemId: z.string().trim().max(100).optional(),
    description: z.string().trim().min(1).max(1500),
    specification: z.string().trim().max(1500).default(""),
    qty: z.string().regex(/^\d{1,8}(\.\d{1,4})?$/, "Enter the additional item quantity.").refine((v) => Number(v) > 0, "Enter the additional item quantity."),
    unit: z.string().trim().min(1).max(20),
    unitPrice: z.string().regex(/^\d{1,12}(\.\d{1,4})?$/, "Enter the additional item selling price."),
    taxRate: z.enum(["0", "10", "18"]),
  })
  .strict();
export type CniAdditionalInput = z.input<typeof cniAdditionalSchema>;
export type CniAdditionalItem = z.output<typeof cniAdditionalSchema> & { beforeTax: string; tax: string; payable: string };

/** Prices the additional item for this proposal's deal: a cash deal adds no GST line; with GST included in the
 * selling price the GST-equivalent is kept in the price, as for BOQ quotations. */
export function priceCniAdditional(raw: unknown, deal: { saleType?: string; cashGstTreatment?: string }): CniAdditionalItem {
  const item = cniAdditionalSchema.parse(raw);
  const taxRate = cashDeal(deal) ? "0" : item.taxRate;
  const beforeTax = new Decimal(item.qty).mul(item.unitPrice).mul(sellingFactor(deal, item.taxRate)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const tax = beforeTax.mul(taxRate).div(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  return { ...item, itemId: item.itemId || undefined, taxRate, beforeTax: beforeTax.toFixed(2), tax: tax.toFixed(2), payable: beforeTax.add(tax).toFixed(2) };
}

/** The proposal's totals: the cabinet plus the additional item when there is one. */
export function cniTotals(s: { pricing: { beforeTax: string; tax: string; payable: string }; additionalItem?: { beforeTax: string; tax: string; payable: string } }) {
  const extra = s.additionalItem;
  if (!extra) return { beforeTax: s.pricing.beforeTax, tax: s.pricing.tax, payable: s.pricing.payable };
  const add = (a: string, b: string) => new Decimal(a).add(b).toFixed(2);
  return { beforeTax: add(s.pricing.beforeTax, extra.beforeTax), tax: add(s.pricing.tax, extra.tax), payable: add(s.pricing.payable, extra.payable) };
}
