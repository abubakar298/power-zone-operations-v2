import { test } from "node:test";
import assert from "node:assert/strict";
import { documentDiscount } from "../server/documents/document-discount.js";
import { priceCni } from "../server/commercial/cni-policy.js";

const row = (label: string, amount: string) => ({ label, amount });
test("The saved discount and its percentage are read from each kind of document", () => {
  // Discount taken off the total.
  const offTotal = { footer: [row("Total", "1000000.00"), row("Special Discount", "50000.00"), row("Net Total", "950000.00")] };
  assert.deepEqual(documentDiscount(offTotal), { discountAmount: "50000.00", discountPercent: "5" });
  // Allocated by item, GST shown separately: the percentage is of the price before GST, as typed on the pricing screen.
  const offSelling = { discountAllocation: { discount: "30000.00" }, footer: [row("Subtotal Before Tax", "1000000.00"), row("SALES TAX ON OTHER ITEMS @18%", "174600.00"), row("Special Discount", "30000.00"), row("Net Total", "1144600.00")] };
  assert.deepEqual(documentDiscount(offSelling), { discountAmount: "30000.00", discountPercent: "3" });
  // "Add discount to selling price": no row on the PDF, still known.
  const included = { discountPresentation: "included-in-selling-prices", discountAllocation: { discount: "100.00", lines: [{ sellingReductionIncludingTax: "118.00" }] }, footer: [row("Total", "1062.00")] };
  assert.deepEqual(documentDiscount(included), { discountAmount: "118.00", discountPercent: "10" });
  // C&I: off the standard cabinet price.
  const pricing = priceCni({ quantity: 2, discount: "1000000", taxRate: "18", presentation: "Separate" });
  assert.deepEqual(documentDiscount({ pricing }), { discountAmount: "1000000.00", discountPercent: "3.03" });
  // No discount is zero; an unreadable document gives nothing.
  assert.deepEqual(documentDiscount({ footer: [row("Total", "10.00"), row("Special Discount", "0.00"), row("Net Total", "10.00")] }), { discountAmount: "0.00", discountPercent: "0" });
  for (const unknown of [undefined, {}, { pricing: { payable: "1.00" } }, { netTotal: "1.00" }]) assert.equal(documentDiscount(unknown), undefined);
});
test("An IPO shows the discount of the quotation it was made from, else its own saved allocation", () => {
  const quotation = { footer: [row("Total", "1000000.00"), row("Special Discount", "50000.00"), row("Net Total", "950000.00")] };
  const ipo = { allocation: { policy: "accepted-before-tax-discount-v2", originalSubtotal: "850000.00", originalDiscount: "42500.00", total: "950000.00" } };
  assert.deepEqual(documentDiscount(ipo, quotation), { discountAmount: "50000.00", discountPercent: "5" });
  assert.deepEqual(documentDiscount(ipo), { discountAmount: "42500.00", discountPercent: "5" });
  // A quotation with a different payable is not this IPO's price.
  assert.equal(documentDiscount({ allocation: { ...ipo.allocation, total: "900000.00" } }, quotation)?.discountAmount, "42500.00");
});
