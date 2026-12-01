import { Decimal } from "decimal.js";
import { DISCOUNT_POLICY, distributeCents } from "../commercial/discount-strategy.js";

const D = (v: Decimal.Value) => new Decimal(v ?? "0");
const same = (a: unknown, b: unknown) => D(a as Decimal.Value).eq(D(b as Decimal.Value));
/** Groups the Management Special Discount must never reduce (see allocateApprovedDiscount). */
const SPECIAL_DISCOUNT_PROTECTED = ["solar", "structure", "earthing"];

/**
 * Checks that the discount on each IPO selling line follows the discount method the
 * accepted quotation used. Each method decides which lines may carry discount:
 *
 * - approved-uplift-special-bess-epc-v1: every line, solar included, may carry its share of
 *   the approved allowance; the Management Special Discount stays off solar, structure and
 *   earthing. The IPO lines must match the split saved on the quotation.
 * - accepted-before-tax-discount-v2: the discount is shared over every line in proportion to
 *   its selling before GST. The IPO's shares must be exactly that proportion.
 * - any other (older) method: solar and other 10% GST lines carry no discount.
 */
export function ipoLineDiscountsFollowPolicy(allocation: any, quotationSnapshot?: any): boolean {
  const lines: any[] = allocation?.lines ?? [];
  if (allocation?.policy === DISCOUNT_POLICY) {
    const saved: any[] | undefined =
      quotationSnapshot?.discountAllocation?.policy === DISCOUNT_POLICY
        ? quotationSnapshot.discountAllocation.lines
        : undefined;
    if (!saved || saved.length !== lines.length) return false;
    return lines.every((line, n) => {
      const quoted = saved[n];
      return (
        (line.key === undefined || line.key === quoted.key) &&
        ["taxRate", "approvedDiscount", "managementSpecialDiscount", "allocatedDiscount", "beforeTax", "tax", "total"]
          .every((field) => same(line[field], quoted[field])) &&
        D(line.approvedDiscount).add(D(line.managementSpecialDiscount)).eq(D(line.allocatedDiscount)) &&
        (!SPECIAL_DISCOUNT_PROTECTED.includes(line.group) || D(line.managementSpecialDiscount).isZero())
      );
    });
  }
  if (allocation?.policy === "accepted-before-tax-discount-v2") {
    const discount = D(allocation.originalDiscount).mul(100);
    const weights = lines.map((line) => D(line.originalBeforeTax).mul(100));
    if (!discount.isInteger() || discount.isNegative() || weights.some((w) => !w.isInteger() || w.isNegative()))
      return false;
    if (weights.every((w) => w.isZero())) return discount.isZero();
    const shares = distributeCents(discount, weights);
    return lines.every((line, n) => D(line.allocatedDiscount).mul(100).eq(shares[n]));
  }
  return lines
    .filter((line) => line.taxRate === "10")
    .every((line) => D(line.allocatedDiscount).isZero());
}
