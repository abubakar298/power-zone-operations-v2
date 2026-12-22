import {cashDeal,retainedGst,CASH_PROFIT_NOTE} from "./deal.js";
import { Decimal } from "decimal.js";
import { z } from "zod";

/** Cabinet prices are final customer amounts (GST included), independent of presentation.
 * CNI-3 (Management, 15 Dec 2026): standard 16,500,000 per cabinet (was 17,250,000 in CNI-1/CNI-2).
 * CNI-4 (user, approved by Abu Bakar, 17 Dec 2026): the PDF shows the 16,500,000 standard price itself
 * (no 5% "Management-approved discount" gross-up), an optional 600,000 per cabinet Management-approved
 * discount is added into the special discount, and the quotation chooses No Breakup or Full Breakup. */
export const cniPolicy = Object.freeze({
  version: "CNI-4-STANDARD-16.5M", taxRate: "18", standardUnitPayable: "16500000.00",
  minimumUnitPayable: "15500000.00", managementDiscountPerUnit: "600000.00",
});
/** Saved proposals priced before CNI-4 (CNI-1, CNI-2-STANDARD-DISCOUNT, CNI-3-STANDARD-16.5M) keep
 * the 5% gross-up and their old commercial page. */
export const isGrossUpPolicy = (version: string) => !(Number(/^CNI-(\d+)/.exec(version)?.[1]) >= 4);
export const cniBreakups = ["No Breakup", "Full Breakup"] as const;
/** A lower price can be saved and sent, but only Management can approve it, in the portal (owner request, 22 December 2026).
 * Until then such a price was refused. The saved pricing carries `belowMinimumPrice`. */
export const CNI_BELOW_MINIMUM_MESSAGE = "Below the minimum price of PKR 15,500,000 per cabinet. Only Management can approve this quotation, in the portal.";
/** The price a saved proposal was made at. Re-pricing it (Management discount) keeps that price;
 * only a new proposal or a Coordination revision uses the current standard price. */
export type CniSavedPrice = { unitPayable: string; policyVersion: string };
export function savedCniPrice(pricing: { unitPayable?: string; standardPayable: string; quantity: number; policyVersion: string }): CniSavedPrice {
  return {
    unitPayable: pricing.unitPayable ?? new Decimal(pricing.standardPayable).div(pricing.quantity).toFixed(2),
    policyVersion: pricing.policyVersion,
  };
}
const input = z.object({
  saleType:z.enum(["Tax Deal","Cash Deal"]).optional(),
  cashGstTreatment:z.enum(["Included in selling price","No GST added"]).optional(),
  quantity: z.number().int().min(1).max(1000),
  discount: z.string().regex(/^\d{1,14}(\.\d{1,2})?$/).default("0"),
  taxRate: z.string().regex(/^\d{1,2}(\.\d{1,4})?$/),
  presentation: z.enum(["Inclusive", "Separate"]),
  /** Show the cabinet at its discounted price, with no discount lines (owner approval, 16 December 2026). */
  includeDiscountInSellingPrice: z.boolean().optional(),
  /** Add the 600,000 per cabinet Management-approved discount to the special discount (CNI-4). */
  addManagementDiscount: z.boolean().optional(),
  /** No Breakup: one cabinet row. Full Breakup: the cabinet's parts with one shared price (CNI-4). */
  breakup: z.enum(cniBreakups).optional(),
}).strict();
export type CniPriceInput = z.input<typeof input>;
/** Old policies keep the 5% gross-up (standardDiscount); CNI-4 has the special discount fields instead. */
type CniShownDiscounts = {
  displayedOffer: string; totalDiscount: string; standardDiscount?: string;
  managementDiscount?: string; specialDiscount?: string; breakup?: (typeof cniBreakups)[number]; addManagementDiscount?: true;
};
export function priceCni(raw: unknown, saved?: CniSavedPrice) {
  const value = input.parse(raw);
  const rate = new Decimal(value.taxRate);
  if (rate.greaterThan(100)) throw new Error("Invalid GST rate.");
  const unitPayable = new Decimal(saved?.unitPayable ?? cniPolicy.standardUnitPayable).toFixed(2);
  const policyVersion = saved?.policyVersion ?? cniPolicy.version;
  const grossUp = isGrossUpPolicy(policyVersion);
  const standard = new Decimal(unitPayable).mul(value.quantity);
  const standardDiscount = standard.mul("0.05").toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const discount = new Decimal(value.discount);
  const managementDiscount = !grossUp && value.addManagementDiscount ? new Decimal(cniPolicy.managementDiscountPerUnit).mul(value.quantity) : new Decimal(0);
  const payable = standard.minus(discount).minus(managementDiscount);
  const floor = new Decimal(cniPolicy.minimumUnitPayable).mul(value.quantity);
  if (!payable.greaterThan(0)) throw new Error("The discount must be less than the cabinet price.");
  const belowMinimum = payable.lessThan(floor);
  const beforeTax = cashDeal(value)?payable:payable.div(rate.div(100).plus(1)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const tax = payable.minus(beforeTax);
  // CNI-4: no gross-up. The special discount is the typed discount plus the optional Management-approved one.
  const special = discount.add(managementDiscount);
  const shown: CniShownDiscounts = grossUp
    ? { standardDiscount: standardDiscount.toFixed(2), displayedOffer: standard.add(standardDiscount).toFixed(2), totalDiscount: standardDiscount.add(discount).toFixed(2) }
    : { displayedOffer: standard.toFixed(2), totalDiscount: special.toFixed(2), managementDiscount: managementDiscount.toFixed(2), specialDiscount: special.toFixed(2),
        breakup: value.breakup ?? "No Breakup", ...(value.addManagementDiscount ? { addManagementDiscount: true as const } : {}) };
  return Object.freeze({
    policyVersion, quantity: value.quantity,
    unitPayable, standardPayable: standard.toFixed(2),
    ...shown,
    discount: discount.toFixed(2), payable: payable.toFixed(2),
    beforeTax: beforeTax.toFixed(2), tax: tax.toFixed(2), taxRate: rate.toString(),
    saleType:value.saleType,cashGstTreatment:value.cashGstTreatment,profitNote:retainedGst(value)?CASH_PROFIT_NOTE:undefined,
    presentation: cashDeal(value)?"Inclusive":value.presentation, requiresDiscountApproval: discount.greaterThan(0) || belowMinimum,
    ...(belowMinimum ? { belowMinimumPrice: true as const } : {}),
    ...(value.includeDiscountInSellingPrice ? { includeDiscountInSellingPrice: true as const } : {}),
  });
}
/** Do not serialize hidden tax lines in the inclusive customer document. */
export function cniCustomerAmounts(price: ReturnType<typeof priceCni>) {
  return price.presentation === "Separate"
    ? { beforeTax: price.beforeTax, gst: price.tax, payable: price.payable }
    : { payable: price.payable };
}
