import {invoiceCategories,invoiceCategory} from './accounts-invoice-display.js';
type Row=Record<string,any>;

/** Category "UPS + Extra Cable" / "Solar + Extra Cable" on Payments to Record (Salaas, via the owner, 1 Dec 2026):
 * every UPS (or Solar) invoice in the list, plus the extra-cable invoices of those same sites, so Accounts can check
 * one customer's total against Peachtree. Sites without extra cable are still listed. */
export const siteCableCategories=[['ups+cable','UPS + Extra Cable'],['solar+cable','Solar + Extra Cable']] as const;
export type SiteCableCategory=typeof siteCableCategories[number][0];
export const isSiteCableCategory=(value:unknown):value is SiteCableCategory=>siteCableCategories.some(([id])=>id===value);
/** "UPS only" / "Solar only" (user decision, 1 Dec 2026): the invoices of UPS (Solar) sites that have no extra-cable
 * invoice at all, paid or unpaid. Sites with extra cable are under "+ Extra Cable" instead. */
export const siteOnlyCategories=[['ups-only','UPS only'],['solar-only','Solar only']] as const;
export type SiteOnlyCategory=typeof siteOnlyCategories[number][0];
export const isSiteOnlyCategory=(value:unknown):value is SiteOnlyCategory=>siteOnlyCategories.some(([id])=>id===value);
export const siteOnlyMain=(category:SiteOnlyCategory)=>category==='ups-only'?'ups':'solar';
/** Category options on Payments to Record, in this order. */
export const paymentCategoryOptions:readonly (readonly [string,string])[]=[['ups-only','UPS only'],['ups+cable','UPS + Extra Cable'],['solar-only','Solar only'],['solar+cable','Solar + Extra Cable'],...invoiceCategories.filter(([id])=>id!=='ups'&&id!=='solar')];
export const siteCableMain=(category:SiteCableCategory)=>category==='ups+cable'?'ups':'solar';

const ipoKey=(value:unknown)=>String(value??'').split(' · ')[0].trim().toUpperCase().replace(/\s+/g,'');
/** A site is exact customer + IPO number, never a similar-looking site name. An extra-cable invoice names the IPO of
 * every site it covers ("CHP-1 / CHP-2" on older invoices that cover several sites). */
export function siteKeys(row:Row):string[]{
 const ipos=invoiceCategory(row)==='extra-cable'?String(row.ipo??'').split(' / '):[String(row.ipo??'')];
 return [...new Set(ipos.map(ipoKey).filter(Boolean).map(ipo=>`${row.customer??''}|${ipo}`))];
}
function sitesWith(rows:Row[],category:string){
 return new Set(rows.filter(r=>invoiceCategory(r)===category).flatMap(siteKeys));
}

/**
 * rows: the list after the other filters, in display order. universe: every invoice (paid ones too), so an unpaid
 * cable invoice still finds its site when the site's own invoice is already paid.
 * Returns the UPS/Solar invoices with each site's extra-cable invoice placed right after that site's last listed
 * invoice (or in its own place when the site's invoice is not in this list), and the extra-cable invoices that match
 * no UPS or Solar site at all. Those are kept out of the list and its totals and shown separately for checking.
 */
export function withSiteCable(rows:Row[],category:SiteCableCategory,universe:Row[]=rows){
 const main=siteCableMain(category),all=[...universe,...rows];
 const mainSites=sitesWith(all,main),anySite=new Set([...sitesWith(all,'ups'),...sitesWith(all,'solar')]);
 const cables=rows.filter(r=>invoiceCategory(r)==='extra-cable');
 const unmatched=cables.filter(r=>!siteKeys(r).some(k=>anySite.has(k)));
 const mains=rows.filter(r=>invoiceCategory(r)===main),lastListed=new Map<string,Row>();
 for(const r of mains)for(const k of siteKeys(r))lastListed.set(k,r);
 const after=new Map<Row,Row[]>(),inPlace=new Set<Row>();
 for(const r of cables){
  const key=siteKeys(r).find(k=>mainSites.has(k));if(!key)continue;
  const anchor=lastListed.get(key);
  if(anchor)after.set(anchor,[...(after.get(anchor)??[]),r]);else inPlace.add(r);
 }
 const ordered:Row[]=[];
 for(const r of rows){
  if(invoiceCategory(r)===main)ordered.push(r,...(after.get(r)??[]));
  else if(inPlace.has(r))ordered.push(r);
 }
 return {rows:ordered,unmatched};
}

/** UPS only / Solar only: rows of that category whose site (customer + IPO) has no extra-cable invoice in universe
 * (every invoice, paid ones too). */
export function withoutSiteCable(rows:Row[],category:SiteOnlyCategory,universe:Row[]=rows){
 const main=siteOnlyMain(category),cableSites=sitesWith([...universe,...rows],'extra-cable');
 return rows.filter(r=>invoiceCategory(r)===main&&!siteKeys(r).some(k=>cableSites.has(k)));
}
