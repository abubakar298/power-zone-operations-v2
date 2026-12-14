/** Items added for quotations from the Items database: buying-price items (migration 324) and the earlier
 * selling-price items (migration 323). Their prices are entered by Coordination and approved by Management
 * (owner request, 14 December 2026; migration 325). */
type RateLike={key?:string;status?:string;pricing_basis?:string|null;default_category?:string|null}|undefined|null;
export const isQuotationItem=(rate:RateLike)=>!!rate&&(rate.pricing_basis==='selling'||!!rate.default_category);
/** No price has been approved yet: the item cannot be used in a BOQ. */
export const quotationPriceUnapproved=(rate:RateLike)=>isQuotationItem(rate)&&rate!.status==='Needs Rate';
