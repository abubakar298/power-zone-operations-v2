import { test } from "node:test";
import assert from "node:assert/strict";
import { allocateApprovedDiscount, DISCOUNT_POLICY, type DiscountStrategy } from "../server/commercial/discount-strategy.js";
import { allocateBeforeTaxDiscount, allocateDiscount } from "../server/orders/allocation.js";
import { ipoLineDiscountsFollowPolicy } from "../server/accounts/ipo-line-discounts.js";

const strategy: DiscountStrategy = { version: DISCOUNT_POLICY, items: [
  { key: "panel", group: "solar", category: "solar", cost: "100000", beforeTax: "115000", taxRate: "10", approvedAllowance: "5000" },
  { key: "structure", group: "structure", category: "structure", cost: "100000", beforeTax: "115000", taxRate: "18", approvedAllowance: "5000" },
  { key: "inverter", group: "bess", category: "bess", cost: "100000", beforeTax: "135000", taxRate: "18", approvedAllowance: "5000" },
  { key: "epc", group: "balance", category: "other", cost: "100000", beforeTax: "130000", taxRate: "18", approvedAllowance: "5000" },
] };
// What the quotation saves (engine.ts) and what the IPO carries (orders/repository.ts): cost fields removed.
const strip = (a: ReturnType<typeof allocateApprovedDiscount>) =>
  ({ ...a, lines: a.lines.map(({ cost, approvedAllowance, category, ...line }) => line) });

test("approved-allowance discount on solar verifies when the IPO matches the quotation's saved split", () => {
  for (const discount of ["15000", "45000"]) {
    const quoted = strip(allocateApprovedDiscount(strategy, discount));
    const ipo = { ...quoted, lines: quoted.lines.map((l) => ({ ...l, description: l.key, phase: "EPC" })) };
    assert.ok(Number(ipo.lines[0].allocatedDiscount) > 0, "solar carries its approved allowance");
    assert.equal(ipoLineDiscountsFollowPolicy(ipo, { discountAllocation: quoted }), true);
  }
});

test("approved-allowance IPO fails when it differs from the quotation or the special discount reaches protected lines", () => {
  const quoted = strip(allocateApprovedDiscount(strategy, "45000"));
  assert.equal(ipoLineDiscountsFollowPolicy(quoted, undefined), false, "no saved quotation split");
  const moved = structuredClone(quoted);
  moved.lines[0].allocatedDiscount = "6000.00"; moved.lines[0].approvedDiscount = "6000.00";
  moved.lines[2].allocatedDiscount = String(Number(moved.lines[2].allocatedDiscount) - 1000);
  moved.lines[2].approvedDiscount = String(Number(moved.lines[2].approvedDiscount) - 1000);
  assert.equal(ipoLineDiscountsFollowPolicy(moved, { discountAllocation: quoted }), false, "discount moved between lines");
  const special = structuredClone(quoted);
  special.lines[0].managementSpecialDiscount = "100.00"; special.lines[0].allocatedDiscount = "5100.00";
  assert.equal(ipoLineDiscountsFollowPolicy(special, { discountAllocation: special }), false, "special discount on solar");
});

const lines = [
  { description: "Panels", qty: "1", unit: "LS", group: "solar", beforeTax: "1000.00", taxRate: "10" },
  { description: "Installation", qty: "1", unit: "JOB", group: "balance", beforeTax: "2000.00", taxRate: "18" },
];

test("before-GST proportional discount verifies when every line carries its proportional share", () => {
  const a = allocateBeforeTaxDiscount(lines, "3000.00", "100.00", "360.00", "300.00", "3114.00", "90.00", "324.00");
  assert.equal(a.lines[0].allocatedDiscount, "100.00");
  assert.equal(ipoLineDiscountsFollowPolicy(a), true);
  const skewed = structuredClone(a);
  skewed.lines[0].allocatedDiscount = "50.00"; skewed.lines[1].allocatedDiscount = "250.00";
  assert.equal(ipoLineDiscountsFollowPolicy(skewed), false);
});

test("older discount methods still require no discount on 10% GST lines", () => {
  const a = allocateDiscount(lines, "3000.00", "100.00", "360.00", "118.00", "3342.00");
  assert.equal(ipoLineDiscountsFollowPolicy(a), true);
  const solar = structuredClone(a);
  solar.lines[0].allocatedDiscount = "10.00";
  assert.equal(ipoLineDiscountsFollowPolicy(solar), false);
});
