import assert from "node:assert/strict";
import test from "node:test";
import { rowsFromSheet } from "../web/quotation-document-file.js";

test("an Excel list becomes quotation rows and stops at the totals", () => {
  const rows = rowsFromSheet([
    ["Power Zone quotation"], ["Sr", "Description", "UOM", "Qty", "Unit Price", "Amount"],
    ["1", "Solar Panel 645 W", "No.", "20", "100", "2,000"], ["2", "Inverter 12 kW", "No.", "1", "500.5", ""],
    ["3", "Installation", "Job", "1", "", ""], ["", "Net Total", "", "", "", "2500.5"], ["", "Terms", "", "", "", ""],
  ]);
  assert.deepEqual(rows, [
    { description: "Solar Panel 645 W", unit: "No.", qty: "20", amount: "2000.00", taxRate: "10" },
    { description: "Inverter 12 kW", unit: "No.", qty: "1", amount: "500.50", taxRate: "18" },
    { description: "Installation", unit: "Job", qty: "1", together: true, taxRate: "18" },
  ]);
  assert.throws(() => rowsFromSheet([["hello"]]), /heading row/);
});
