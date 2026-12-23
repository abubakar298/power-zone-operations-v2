import {money} from '../numbers.js';
/** Saved payable, solution family and discount given, shared by each Coordinator document bucket. */
export function DocumentListDetails({record}:{record:any}){
 return <div className="pz-caption"><span>{record.solutionType??'Not recorded'}</span><span> · {record.documentAmount!=null?`PKR ${money(record.documentAmount)}`:'Amount not available'}</span>
  {record.discountAmount!=null&&<div>{Number(record.discountAmount)>0?`Discount PKR ${money(record.discountAmount)} (${record.discountPercent}%)`:'No discount'}</div>}
  {record.belowMinimumPrice&&<div><span className="pz-status pz-status--warning">Below minimum price</span></div>}
 </div>;
}
/** The site's IPO number once issued, otherwise its latest quotation number, on its own line under the site. */
export function TaskDocumentNumber({record}:{record:any}){
 const number=record.data?.ipoNumber||record.quotation?.number;
 if(!number)return null;
 return <><br/>{number}{record.data?.ipoRevisionPending?' · IPO revision with Management':''}</>;
}
