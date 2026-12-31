type Reversal={receipt_id:string;status:'Awaiting Management'|'Approved'|'Returned';decided_by:string|null;notes:string|null};
/** The latest reversal request of one recorded payment (the server lists them newest first). */
export const reversalFor=(data:{reversals?:Reversal[]},receiptId:string)=>data.reversals?.find(r=>r.receipt_id===receiptId);
/** One short line for the lists: waiting, returned or reversed. */
export function reversalNote(data:{reversals?:Reversal[]},receiptId:string){
 const r=reversalFor(data,receiptId);if(!r)return '';
 return r.status==='Awaiting Management'?'Reversal waiting for Management':r.status==='Approved'?`Reversed · approved by ${r.decided_by}`:`Reversal returned by ${r.decided_by}: ${r.notes}`;
}
