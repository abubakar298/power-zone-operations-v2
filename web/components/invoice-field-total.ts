import {unallocatedInvoiceValue} from '../../server/accounts/billing-model.js';
/** Sum of one field over rows. missing: rows whose value is not recorded (left out of the total, never guessed). */
export function invoiceFieldTotal(rows:Record<string,any>[],field:'amount'|'pending'){
 const known=rows.filter(r=>r[field]!=null&&r[field]!==''),missing=rows.length-known.length;
 const total=known.reduce((n,r)=>n.plus(r[field]),unallocatedInvoiceValue(rows,field));
 return {total,missing,hasValue:known.length>0||!total.isZero()||rows.length===0};
}
