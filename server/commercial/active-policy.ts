import { Decimal } from "decimal.js";
import { z } from "zod";
import type { BoqSnapshot } from "../boq/engine.js";
import type { PricingInput } from "./schema.js";
import { HttpError } from "../http/errors.js";
import { additionalItemsTaxRate, isAdditionalItemKey } from "../boq/additional-item.js";
export const policyCategories = ["solar", "structure", "earthing", "bess", "other"] as const;
export type PolicyCategory = typeof policyCategories[number];
const percent = z.string().regex(/^\d{1,3}(\.\d{1,4})?$/);
export const commercialPolicySchema = z.object({
  markups: z.object({solar:percent, structure:percent, earthing:percent, bess:percent, other:percent}).strict(),
  costUpliftPercent: percent.optional(),
  preapprovedCostDiscountPercent: percent.optional(),
  itemCategories: z.record(z.string().min(1), z.enum(policyCategories)),
}).strict();
export type CommercialPolicy = z.infer<typeof commercialPolicySchema> & {version:number};
const Exact = Decimal.clone({precision:50});
export function standardItemPrices(boq:BoqSnapshot, input:PricingInput, policy:CommercialPolicy) {
  commercialPolicySchema.parse({markups:policy.markups,itemCategories:policy.itemCategories,costUpliftPercent:policy.costUpliftPercent,preapprovedCostDiscountPercent:policy.preapprovedCostDiscountPercent});
  if(new Set(boq.lines.map(l=>l.key)).size!==boq.lines.length) throw new HttpError(422,"Duplicate BOQ item identities require review.");
  const total=boq.lines.reduce((s,l)=>s.add(l.total),new Exact(0));
  if(!total.eq(boq.total)) throw new HttpError(422,"BOQ item costs do not reconcile with the approved total.");
  return boq.lines.map(line=>{
    // A selling-price item (migration 323) is quoted at its entered price: no markup or uplift. It needs no
    // Management classification; it sits with "other" for discount eligibility unless Management classified it.
    // An item added for quotations with a buying cost (migration 324) uses its default category's markup until
    // Management classifies it.
    const sellingPrice=line.sellingPrice===true;
    // Direct Product Sale document edits (owner request, 15 December 2026): a selling price set in the document is
    // quoted as entered while the cost stays visible to Management. Rows added in the document use the Item ID's
    // Management classification when it has one, otherwise "other".
    const override=line.sellingPriceOverride!==undefined;
    const fallback=sellingPrice||line.documentItem?"other":policyCategories.find(c=>c===line.defaultCategory);
    const category=isAdditionalItemKey(line.key)?input.additionalCategory:policy.itemCategories[line.key]??(line.documentItem&&line.rateKey?policy.itemCategories[line.rateKey]:undefined)??fallback;
    if(!category) throw new HttpError(422,`Commercial classification required for ${line.description || line.key}. Select an explicit additional scope category or ask Management to classify this item.`);
    const cost=new Exact(line.total);
    if(!cost.isFinite()||cost.lt(0)) throw new HttpError(422,`Invalid pre-tax cost for ${line.key}.`);
    const selling=override?new Exact(line.qty).mul(line.sellingPriceOverride!):sellingPrice?cost:cost.mul(new Exact(policy.markups[category]).add(policy.costUpliftPercent??0).div(100).add(1));
    const markup=override?(cost.gt(0)?selling.div(cost).sub(1).mul(100).toFixed(6):"0"):sellingPrice?"0":policy.markups[category];
    // Retain existing tax buckets and quotation group mapping, independently of markup classification.
    const group=isAdditionalItemKey(line.key)?"additional":line.phase==="Solar Panels"?"solar":line.phase==="Structure"?"structure":line.phase==="BESS"?"bess":line.epc==="Earthing Cost"?"earthing":"balance";
    const taxRate=group==="additional"?(input.additionalTaxRate??additionalItemsTaxRate(boq.survey)??"18"):group==="solar"?"10":"18";
    return {key:line.key,description:line.description,category,group,cost:cost.toString(),markup,beforeTax:selling.toString(),taxRate,tax:selling.mul(taxRate).div(100).toString(),...(sellingPrice&&!override?{sellingPrice:true as const}:{}),...(override||line.documentItem?{priceOverride:true as const}:{})};
  });
}
