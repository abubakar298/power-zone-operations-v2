import { Decimal } from "decimal.js";
import type { DocumentRow } from "../server/commercial/customer-document.js";
import { departmentFetch } from "./department-view.js";
import { sheetGrid } from "./pages/procurement/rfq-reader.js";

const number = (value: string | undefined) => {
  const plain = (value ?? "").replace(/,/g, "").replace(/^(pkr|rs\.?)\s*/i, "").replace(/\/-$/, "").trim();
  return /^\d+(\.\d+)?(e[+-]?\d+)?$/i.test(plain) ? new Decimal(plain) : undefined;
};
const END = /^(sub ?-?total|total|net total|net payable|grand total|gst|sales tax|solar panel sales tax|special discount|discount|terms|notes?)\b/i;

/** Reads quotation rows from an Excel sheet: a heading row with a description and a quantity or price column. */
export function rowsFromSheet(grid: string[][]): DocumentRow[] {
  const cells = grid.map((line) => Array.from(line, (value) => (value ?? "").trim()));
  const at = (line: string[], pattern: RegExp) => line.findIndex((value) => pattern.test(value));
  const DESCRIPTION = /description|particular|product|service|^items?$|^item name$/i, QTY = /^(qty|quantity)\b/i, PRICE = /amount|price|total|rate/i;
  const start = cells.findIndex((line) => { const text = at(line, DESCRIPTION); return text >= 0 && line.some((value, i) => i !== text && (QTY.test(value) || PRICE.test(value))); });
  if (start < 0) throw new Error("No list was found in the first sheet. It needs a heading row with Description, UOM, Qty and Amount.");
  const head = cells[start];
  const column = { text: at(head, DESCRIPTION), unit: at(head, /^(uom|units?|unit of measure.*)$/i), qty: at(head, QTY), each: at(head, /unit (price|rate|cost)|^(rate|price)\b/i), amount: -1 };
  column.amount = head.findIndex((value, i) => i !== column.each && i !== column.text && /amount|total|price/i.test(value));
  const rows: DocumentRow[] = [];
  for (const line of cells.slice(start + 1)) {
    const text = line[column.text] ?? "";
    if (END.test(line.find(Boolean) ?? "")) { if (rows.length) break; continue; }
    if (!text) continue;
    const qty = number(line[column.qty]) ?? new Decimal(1), each = number(line[column.each]);
    const amount = number(line[column.amount]) ?? (each && each.mul(qty));
    rows.push({
      description: text.slice(0, 1500), unit: (line[column.unit] || "No").slice(0, 20), qty: qty.toDecimalPlaces(4).toString(),
      ...(amount ? { amount: amount.toFixed(2) } : rows.length ? { together: true } : {}),
      taxRate: /solar\s*(pv\s*)?(panel|module)|pv module/i.test(text) && !/structure|cable/i.test(text) ? "10" : "18",
    });
  }
  if (!rows.length) throw new Error("No rows were found under the heading row of the first sheet.");
  if (rows.length > 90) throw new Error("The sheet has more than 90 rows. Shorten the list and try again.");
  return rows;
}
export async function rowsFromExcel(file: File): Promise<DocumentRow[]> {
  let grid: string[][];
  try { grid = sheetGrid(new Uint8Array(await file.arrayBuffer())); }
  catch { throw new Error("This Excel file cannot be read. Save it as .xlsx and try again."); }
  return rowsFromSheet(grid);
}

export type TotalCheck = "found" | "missing" | "no-text";
/** Looks for the typed total in the PDF's own text. A scanned PDF has no text, so it cannot be checked. */
export async function totalInPdf(source: Blob | string, total: string): Promise<TotalCheck> {
  let data: ArrayBuffer;
  if (typeof source === "string") {
    const response = await departmentFetch(source, { credentials: "same-origin", cache: "no-store" });
    if (!response.ok) throw new Error("The quotation file could not be opened.");
    data = await response.arrayBuffer();
  } else data = await source.arrayBuffer();
  const pdf = await import("pdfjs-dist/legacy/build/pdf.mjs");
  pdf.GlobalWorkerOptions.workerSrc = "/api/commercial/pdf-worker.mjs";
  const task = pdf.getDocument({ data });
  try {
    const document = await task.promise;
    let text = "";
    for (let i = 1; i <= document.numPages; i++) text += (await (await document.getPage(i)).getTextContent()).items.map((item: any) => item.str ?? "").join(" ") + "\n";
    if (!/\d/.test(text)) return "no-text";
    const wanted = new Decimal(total), numbers = text.match(/\d[\d,]*(?:\.\d+)?/g) ?? [];
    return numbers.some((value) => { const found = number(value); return found && found.sub(wanted).abs().lt(1); }) ? "found" : "missing";
  } finally { void task.destroy(); }
}
