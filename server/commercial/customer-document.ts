import { Decimal } from "decimal.js";
import { z } from "zod";
import { quotationPayable } from "../../shared/quotation-payable.js";
import { orderCustomerScopeLines } from "./customer-scope.js";
import type { QuotationSnapshot, QuoteLine } from "./engine.js";
import { quotationDisplayRows } from "./quotation-rows.js";

/**
 * The customer's own version of a quotation (owner request, 31 December 2026): either the portal's rows edited like a
 * spreadsheet, or a PDF made on the Coordinator's PC. It is only the paper. The BOQ, stock, IPO and Peachtree split
 * keep using the portal's own rows, and the pricing is made to follow this paper's total (`price()`, `priceCni()`).
 * Pure functions only: the screen and the server must work out the same totals.
 */
const amount = z.string().regex(/^\d{1,12}(\.\d{1,2})?$/, "Enter an amount with up to two decimals.");
const rowSchema = z.object({
  /** The Item ID this row was filled from (1 January 2027). For the Coordinator's screen only: never printed. */
  itemId: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().min(1, "Enter a description for every row.").max(1500),
  unit: z.string().trim().max(20),
  qty: z.string().regex(/^\d{1,8}(\.\d{1,4})?$/, "Enter a quantity for every row."),
  /** The row's price: before GST when the quotation shows GST separately, otherwise including it. */
  amount: amount.optional(),
  /** Shares the price of the row above (one price cell for the whole group). */
  together: z.boolean().optional(),
  taxRate: z.enum(["0", "10", "18"]).default("18"),
});
const editedSchema = z.object({
  kind: z.literal("edited"),
  /** Print a price for each row. Without it the paper shows the totals only. */
  showPrices: z.boolean(),
  rows: z.array(rowSchema).min(1, "Add at least one row.").max(90),
  discount: amount.optional(),
  /** The part of the discount that comes off rows taxed at 10%, so an unchanged edit keeps the portal's GST. */
  discountSolarShare: z.string().regex(/^(0|1)(\.\d{1,20})?$/).optional(),
  /** A typed final total, at most one rupee from the calculated one (rounding only). */
  finalTotal: amount.optional(),
});
const attachedSchema = z.object({
  kind: z.literal("attached"),
  uploadId: z.uuid(),
  filename: z.string().min(1).max(200),
  /** The total payable written in the file, including GST. */
  total: amount,
  /** The GST written in the file, when it shows one. */
  gst: amount.optional(),
});
export const customerDocumentSchema = z.discriminatedUnion("kind", [editedSchema, attachedSchema]);
export type CustomerDocumentInput = z.infer<typeof customerDocumentSchema>;
export type EditedDocument = z.infer<typeof editedSchema>;
export type DocumentRow = z.infer<typeof rowSchema>;
export type DocumentTotals = { total: string; gst?: string; footer: { label: string; amount: string }[] };
/** What a saved quotation keeps: the paper, its totals, and the portal's own price before any discount. */
export type SavedCustomerDocument = CustomerDocumentInput & DocumentTotals & { standardTotal: string; sha256?: string };

const D = (value: Decimal.Value) => new Decimal(value);
const money = (value: Decimal) => value.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);

/** The first problem in the rows, in words for the Coordinator. */
export function documentProblem(document: CustomerDocumentInput): string | undefined {
  if (document.kind === "attached") return D(document.total || "0").gt(0) ? undefined : "Enter the total payable written in the file.";
  if (document.rows[0]?.together) return "The first row needs its own price.";
  const index = document.rows.findIndex((row) => !row.together && row.amount === undefined);
  if (index >= 0) return `Enter a price for row ${index + 1}, or show it with one price with the row above.`;
  return undefined;
}

/** Totals exactly as printed. `separate`: the quotation shows GST on its own lines. */
export function documentTotals(document: CustomerDocumentInput, separate: boolean): DocumentTotals {
  if (document.kind === "attached") {
    const total = money(D(document.total)), gst = document.gst && D(document.gst).gt(0) ? money(D(document.gst)) : undefined;
    return { total, gst, footer: [...(gst ? [{ label: "Subtotal Before Tax", amount: money(D(total).sub(gst)) }, { label: "GST", amount: gst }] : []), { label: "Net Total", amount: total }] };
  }
  const priced = document.rows.filter((row) => !row.together);
  const sum = (rate?: string) => priced.filter((row) => !rate || row.taxRate === rate).reduce((total, row) => total.add(row.amount ?? 0), D(0));
  const discount = D(document.discount || "0"), rows = sum();
  if (discount.gt(rows)) throw new Error("The discount is more than the price of the rows.");
  const settle = (calculated: Decimal) => {
    if (document.finalTotal === undefined) return money(calculated);
    if (D(document.finalTotal).sub(calculated).abs().gt(1)) throw new Error("The final total does not match the rows. Change a price or the discount.");
    return money(D(document.finalTotal));
  };
  const discountRow = discount.gt(0) ? [{ label: "Special Discount", amount: money(discount) }] : [];
  if (!separate) {
    const total = settle(rows.sub(discount));
    return { total, footer: discount.gt(0) || total !== money(rows)
      ? [{ label: "Total", amount: money(rows) }, ...discountRow, { label: "Net Total", amount: total }]
      : [{ label: "Total", amount: total }] };
  }
  const solar = sum("10"), other = sum("18"), free = sum("0");
  // A discount comes off the rows taxed at 18% first, unless the portal's own split was kept.
  let offSolar = Decimal.min(solar, discount.mul(document.discountSolarShare ?? "0"));
  let offOther = Decimal.min(other, discount.sub(offSolar));
  offSolar = Decimal.min(solar, discount.sub(offOther));
  offOther = Decimal.min(other, discount.sub(offSolar));
  if (discount.sub(offSolar).sub(offOther).gt(free)) throw new Error("The discount is more than the price of the rows.");
  const tax10 = D(money(solar.sub(offSolar).mul("0.10"))), tax18 = D(money(other.sub(offOther).mul("0.18")));
  const total = settle(rows.sub(discount).add(tax10).add(tax18));
  return {
    total, gst: money(tax10.add(tax18)),
    footer: [
      { label: "Subtotal Before Tax", amount: money(rows) },
      ...(solar.gt(0) ? [{ label: "SOLAR PANEL SALES TAX @10%", amount: money(tax10) }] : []),
      ...(other.gt(0) ? [{ label: solar.gt(0) ? "SALES TAX ON OTHER ITEMS @18%" : "SALES TAX @18%", amount: money(tax18) }] : []),
      ...discountRow,
      { label: "Net Total", amount: total },
    ],
  };
}

/** The discount that brings the rows to a typed final total. */
export function discountForTotal(document: EditedDocument, separate: boolean, target: string): string {
  const before = D(documentTotals({ ...document, discount: undefined, finalTotal: undefined }, separate).total);
  if (D(target).gt(before)) throw new Error("The final total is more than the rows. Raise the price of a row first.");
  let low = 0, high = Number(money(document.rows.filter((row) => !row.together).reduce((sum, row) => sum.add(row.amount ?? 0), D(0))).replace(".", ""));
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (D(documentTotals({ ...document, finalTotal: undefined, discount: D(middle).div(100).toFixed(2) }, separate).total).gt(target)) low = middle + 1;
    else high = middle;
  }
  return D(low).div(100).toFixed(2);
}

/** Turns printed quotation rows into rows that can be edited. */
export function editableRows(lines: QuoteLine[], taxRateOf: (group: string) => string): DocumentRow[] {
  let shared = 0;
  return lines.map((line) => {
    const together = shared > 0;
    if (together) shared--;
    if (line.amount !== undefined) shared = (line.span ?? 1) - 1;
    const taxRate = taxRateOf(line.group);
    return {
      description: line.description, unit: line.unit, qty: String(line.qty),
      ...(together ? { together: true } : line.amount !== undefined ? { amount: money(D(line.amount)) } : {}),
      taxRate: (["0", "10", "18"].includes(taxRate) ? taxRate : "18") as DocumentRow["taxRate"],
    };
  });
}

/** The portal's quotation as a list to edit, with the same total, GST and discount. */
export function documentFromQuotation(snapshot: QuotationSnapshot, options: { separate: boolean; showPrices: boolean; taxRateOf: (group: string) => string | undefined }): EditedDocument {
  const { separate } = options, footer = (label: RegExp) => snapshot.footer.find((row) => label.test(row.label))?.amount;
  const lines = (snapshot as any).customerScopeVersion === 1 ? orderCustomerScopeLines(snapshot.lines, snapshot.presentation) : snapshot.lines;
  const rows = editableRows(quotationDisplayRows(lines), (group) => options.taxRateOf(group) ?? "18");
  const document: EditedDocument = { kind: "edited", showPrices: options.showPrices, rows };
  const discount = D(footer(/^Special Discount$/) ?? 0);
  if (discount.gt(0)) {
    document.discount = money(discount);
    const solar = rows.filter((row) => row.taxRate === "10").reduce((sum, row) => sum.add(row.amount ?? 0), D(0)), tax = footer(/@10%/);
    if (separate && tax && solar.gt(0)) document.discountSolarShare = Decimal.max(0, Decimal.min(1, solar.sub(D(tax).div("0.10")).div(discount))).toFixed(18);
  }
  // Only a rounding difference is carried over.
  const payable = quotationPayable(snapshot), total = documentTotals(document, separate).total;
  if (payable && total !== payable && D(payable).sub(total).abs().lte(1)) document.finalTotal = payable;
  return document;
}

/** The printer only has Latin letters; the usual typed symbols are written in a form it can print. */
const printable = (value: string) => value.replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2022\u25cf]/g, "-").replace(/\u2026/g, "...").replace(/\u20a8/g, "Rs");
// The locked printer rewrites the unit of rows that start with these words. An invisible first character, which it
// removes when printing, keeps the unit and quantity the Coordinator typed.
const keepsOwnUnit = (value: string) => /^(Installation, Testing|UPS installation|Single-phase installation|Project delivery)/i.test(value) ? `\u200b${value}` : value;

/** The quotation as the customer reads it. Unchanged for a portal quotation; never saved or used for an IPO. */
export function customerView<T extends { customerDocument?: SavedCustomerDocument }>(snapshot: T): T {
  const document = snapshot.customerDocument;
  if (document?.kind !== "edited") return snapshot;
  const { customerScopeVersion, standardDiscountStrategy, discountAuthorization, displayDiscountBreakdown, ...rest } = snapshot as any;
  const lines = document.rows.map((row, index) => {
    let span = 1;
    while (document.rows[index + span]?.together) span++;
    return {
      group: "document", description: keepsOwnUnit(printable(row.description)), descriptionOverride: true, unit: row.unit, qty: row.qty,
      ...(document.showPrices && !row.together && row.amount !== undefined ? { amount: row.amount, span } : {}),
    };
  });
  return { ...rest, presentation: document.showPrices ? "Full Breakup" : "No Breakup", lines, footer: document.footer };
}
