import {z} from 'zod';
const label=z.string().trim().min(1).max(120);
/** Selling price per unit before sales tax: up to 4 decimals, as the rate master stores it. */
export const sellingPriceText=z.string().trim().regex(/^\d{1,14}(\.\d{1,4})?$/,'Use a non-negative price with up to 4 decimals.');
export const catalogueItemInput=z.object({
 itemId:z.string().trim().min(1).max(200).regex(/^[^\r\n\t]+$/,'Enter one item ID.'),
 commercialDescription:z.string().trim().min(1).max(1500),
 technicalDescription:z.string().trim().max(2000).default(''),
 itemGroup:label,unit:z.string().trim().min(1).max(40),
 brandCategory:z.string().trim().max(120).default(''),
 itemType:z.enum(['Stock item','Service']).default('Stock item'),
 // Quotation use (owner request, 10 December 2026): the item also enters the rate master with a selling
 // price, or with no price yet ("price pending"), so the BOQ product picker and quotation can use it now.
 useInQuotations:z.boolean().default(false),
 sellingPrice:sellingPriceText.nullable().default(null),
}).strict().refine(v=>v.useInQuotations||v.sellingPrice===null,{message:'A selling price is only recorded for an item used in quotations.'});
