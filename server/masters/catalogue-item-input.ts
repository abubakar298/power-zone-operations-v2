import {z} from 'zod';
const label=z.string().trim().min(1).max(120);
/** A price per unit before sales tax: up to 4 decimals, as the rate master stores it. */
export const priceText=z.string().trim().regex(/^\d{1,14}(\.\d{1,4})?$/,'Use a non-negative price with up to 4 decimals.');
export const catalogueItemInput=z.object({
 itemId:z.string().trim().min(1).max(200).regex(/^[^\r\n\t]+$/,'Enter one item ID.'),
 commercialDescription:z.string().trim().min(1).max(1500),
 technicalDescription:z.string().trim().max(2000).default(''),
 itemGroup:label,unit:z.string().trim().min(1).max(40),
 brandCategory:z.string().trim().max(120).default(''),
 itemType:z.enum(['Stock item','Service']).default('Stock item'),
 // Quotation use: the item also enters the rate master with its buying cost (owner request, 14 December 2026;
 // replaces the selling price of 10 December), or with no cost yet ("price pending"), so the BOQ product
 // picker and quotation can use it now. Quotations add the normal markup to the cost.
 useInQuotations:z.boolean().default(false),
 costPrice:priceText.nullable().default(null),
}).strict().refine(v=>v.useInQuotations||v.costPrice===null,{message:'A buying price is only recorded for an item used in quotations.'});
