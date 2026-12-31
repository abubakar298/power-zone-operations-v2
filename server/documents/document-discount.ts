import {Decimal} from 'decimal.js';
import {quotationPayable} from '../../shared/quotation-payable.js';

/** The discount already saved on a document: rupees, and its share of the price before that discount. */
export type DocumentDiscount={discountAmount:string;discountPercent:string};
const DISCOUNT_ROWS=['Special Discount','Approved Discount','Management Special Discount'];
const amountOf=(value:unknown)=>typeof value==='string'&&/^\d+(?:\.\d+)?$/.test(value)?new Decimal(value):undefined;
const result=(discount:Decimal,base:Decimal):DocumentDiscount=>({
 discountAmount:discount.toFixed(2),
 discountPercent:base.gt(0)?discount.div(base).mul(100).toDecimalPlaces(2,Decimal.ROUND_HALF_UP).toString():'0',
});

/** C&I: the discount off the cabinet's standard price. The old 5% gross-up shown on proposals before CNI-4 is
 * presentation only (added to the price, then taken off), so it is not counted. */
function cabinetDiscount(pricing:any):DocumentDiscount|undefined{
 const discount=amountOf(pricing?.specialDiscount??pricing?.discount),standard=amountOf(pricing?.standardPayable);
 return discount&&standard?result(discount,standard):undefined;
}

function quotationDiscount(snapshot:any):DocumentDiscount|undefined{
 const footer:any[]=Array.isArray(snapshot?.footer)?snapshot.footer:[];
 const payable=amountOf(quotationPayable(snapshot));
 if(!footer.length||!payable)return undefined;
 const subtotal=amountOf(footer.find(r=>r?.label==='Subtotal Before Tax')?.amount);
 const allocation=snapshot.discountAllocation;
 // "Add discount to selling price": the PDF has no discount row, but the reduction is saved with the quotation.
 if(snapshot.discountPresentation==='included-in-selling-prices'){
  if(subtotal){const before=amountOf(allocation?.discount);return before?result(before,subtotal.add(before)):undefined;}
  const lines:any[]=allocation?.lines??[];
  if(!lines.length||lines.some(l=>!amountOf(l.sellingReductionIncludingTax)))return undefined;
  const discount=lines.reduce((sum,l)=>sum.add(l.sellingReductionIncludingTax),new Decimal(0));
  return result(discount,payable.add(discount));
 }
 const rows=footer.filter(r=>DISCOUNT_ROWS.includes(r?.label));
 if(rows.some(r=>!amountOf(r.amount)))return undefined;
 const discount=rows.reduce((sum,r)=>sum.add(r.amount),new Decimal(0));
 // A discount allocated by item comes off the price before GST; otherwise it comes off the total.
 return result(discount,allocation&&subtotal?subtotal:payable.add(discount));
}

/** An IPO's own allocation, used when its source quotation is not available. */
function allocationDiscount(allocation:any):DocumentDiscount|undefined{
 const discount=amountOf(allocation?.originalDiscount),total=amountOf(allocation?.total);
 if(!discount||!total)return undefined;
 const offTotal=allocation.policy==='solar-unchanged-18-percent-proportional-v1';
 const subtotal=offTotal?undefined:amountOf(allocation.originalSubtotal??allocation.standardSubtotal);
 return result(discount,subtotal??total.add(discount));
}

/** Read-only: reads the saved snapshot, never re-prices. `source` is the quotation an IPO was made from; it is used
 * only while its payable is the IPO's own. Undefined when the document saved no discount figure. */
export function documentDiscount(snapshot:any,source?:any):DocumentDiscount|undefined{
 if(!snapshot)return undefined;
 // An edited or attached quotation: what it takes off the portal's own price, GST included.
 const paper=(snapshot.allocation?source:snapshot)?.customerDocument,paid=amountOf(paper?.total),standard=amountOf(paper?.standardTotal);
 if(paid&&standard&&(!snapshot.allocation||amountOf(snapshot.allocation.total)?.eq(paid)))return result(Decimal.max(0,standard.sub(paid)),standard);
 if(snapshot.allocation){
  const payable=amountOf(quotationPayable(source)),total=amountOf(snapshot.allocation.total);
  if(source?.pricing)return cabinetDiscount(source.pricing)??allocationDiscount(snapshot.allocation);
  if(payable&&total&&payable.eq(total))return quotationDiscount(source)??allocationDiscount(snapshot.allocation);
  return allocationDiscount(snapshot.allocation);
 }
 if(Array.isArray(snapshot.footer))return quotationDiscount(snapshot);
 if(snapshot.pricing)return cabinetDiscount(snapshot.pricing);
 // Saved pricing, before a quotation exists: its discount comes off the price before GST.
 const discount=amountOf(snapshot.discount),subtotal=amountOf(snapshot.subtotal);
 return discount&&subtotal?result(discount,subtotal):undefined;
}
