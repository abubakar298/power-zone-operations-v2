/** Replacements register: a device that failed at a finished site (user request, 24 December 2026).
 * Warranty = free, sent by Inventory. Paid = a new job through Coordination. The finished site never changes. */
export const replacementStages={
 check:'To be checked',send:'Warranty · to send',return:'Warranty · to finish',
 job:'Paid · new job needed',progress:'Paid · job in progress',finished:'Finished',cancelled:'Cancelled',
} as const;
export type ReplacementStage=keyof typeof replacementStages;
export type ReplacementKind='warranty'|'paid';
export const replacementReference=(number:number|string)=>`REP-${number}`;
export type ReplacementFile={id:string;name:string;mediaType:string};
export type ReplacementEvent={version:number;action:string;data:Record<string,any>;by:string;at:string};
export type ReplacementRequest={
 id:string;reference:string;version:number;stage:ReplacementStage;kind:ReplacementKind|null;
 site:{id:string;name:string;ipo:string;customer:string;completedOn:string|null};
 device:string;quantity:number;fault:string;reportedOn:string;reportedBy:string;createdAt:string;
 cause:string;serial:string;photos:ReplacementFile[];
 warranty:{caseId:string;documents:string[];sent:boolean;customerSigned:boolean;oldReturned:boolean;notReturnedReason:string|null}|null;
 job:{siteId:string;name:string;ipo:string;cancelled:boolean}|null;
};
export type ReplacementAccess={create:boolean;decide:boolean;linkJob:boolean;closeReturn:boolean};
export type ReplacementLabel={siteId:string;ipoId:string|null;text:string};

export type ReplacementFacts={cancelled:boolean;kind:ReplacementKind|null;
 warranty:{sent:boolean;customerSigned:boolean;oldReturned:boolean;notReturned:boolean}|null;job:{completed:boolean;cancelled:boolean}|null};
/** The stage always follows the real records, so nobody has to close a request by hand and it cannot be closed early. */
export function replacementStage(f:ReplacementFacts):ReplacementStage{
 if(f.cancelled)return 'cancelled';
 if(!f.kind)return 'check';
 if(f.kind==='warranty'){
  if(!f.warranty?.sent)return 'send';
  return f.warranty.customerSigned&&(f.warranty.oldReturned||f.warranty.notReturned)?'finished':'return';
 }
 if(!f.job||f.job.cancelled)return 'job';
 return f.job.completed?'finished':'progress';
}
/** "2 years 3 months" between two dates (YYYY-MM-DD), to compare with the warranty period. */
export function timeBetween(from:string,to:string){
 const [y1,m1,d1]=from.split('-').map(Number),[y2,m2,d2]=to.split('-').map(Number);
 const months=(y2-y1)*12+m2-m1-(d2<d1?1:0);if(months<0)return '';
 const years=Math.floor(months/12),rest=months%12,unit=(n:number,word:string)=>`${n} ${word}${n===1?'':'s'}`;
 return months<1?'less than 1 month':[years?unit(years,'year'):'',rest?unit(rest,'month'):''].filter(Boolean).join(' ');
}
