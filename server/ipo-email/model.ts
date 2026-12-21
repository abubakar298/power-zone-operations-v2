/** Site email thread identity: the exact IPO and programme order, and the subject your team already uses. */
export type EmailIdentity={key:string;ipo:string;order:string;site:string;customer:string;subject:string};
const clean=(s:unknown)=>String(s??'').replace(/[\r\n\0]/g,' ').trim();
/** Programmes whose orders run past their target on purpose (Abu Bakar, CHP-163 · 275/250 and up). Elsewhere an
 * order above its target is treated as a typing mistake, so the email is held instead of guessing a thread. */
const overTargetIpos=new Set(['CHP-163']);
export function ipoIdentity(label:unknown,order:unknown='',site:unknown='',customer:unknown=''):EmailIdentity|null{
 const text=clean(label).toUpperCase(),match=text.match(/\b(?:CHP|CHJ)[ -]?\d+(?:-R\d*)?(?!\d)|\bCPZ-IPO-[A-Z0-9-]+|(?<![-A-Z0-9])IPO-\d+(?:-R\d+)?(?!\d)/);
 if(!match)return null;
 const ipo=match[0].replace(/^(CHP|CHJ)[ -]?(\d+)(-R\d*)?$/,(_,p,n,r)=>p+'-'+String(BigInt(n))+(r??''));
 const found=(clean(order)||text).match(/\b(\d+)\s*\/\s*(\d+)\b/),position=found?String(BigInt(found[1]))+'/'+String(BigInt(found[2])):'';
 if(found&&(BigInt(found[1])<1n||BigInt(found[1])>BigInt(found[2])&&!overTargetIpos.has(ipo.replace(/-R\d*$/,''))))return null;
 return {key:ipo+'|'+position,ipo,order:position,site:clean(site),customer:clean(customer),subject:`IPO: ${ipo}${position?' ('+position+')':''}${clean(customer)?' _ '+clean(customer):''}${clean(site)?' ('+clean(site)+')':''}`};
}
export function operationsEmailIdentity(site:any){
 // Imported programme IDs carry the exact order position even if the visible IPO is shared.
 const order=site.orderNumber??site.order_number??String(site.id??'').match(/(?:registered-|received-)(?:UBL|MBL):UPS:(\d+\/\d+)$/)?.[1]??'';
 return ipoIdentity(site.ipo,order,site.name,site.customer??site.customerName??'');
}
export const rfcMessageIds=(value:unknown)=>[...new Set((clean(value).match(/<[^<>\s\r\n]+@[^<>\s\r\n]+>/g)??[]).filter(x=>x.length<=500))];
export function references(ids:string[],last?:string|null){const all=[...new Set([...ids,...(last?rfcMessageIds(last):[])])];return all.length>20?[all[0],...all.slice(-19)]:all;}
