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
/** Branch name for matching: the part before the first comma, without a leading "UBL", case and punctuation ignored
 * ("UBL Pangrio Branch, Badin" and "Pangrio Branch" are the same branch). */
export const branchName=(value:unknown)=>String(value??'').split(',')[0].toLowerCase().replace(/^\s*ubl\s+/,'').replace(/[^a-z0-9]+/g,' ').trim();
const invoiceNo=(value:unknown)=>String(value??'').trim().match(/^(\d{2}-\d{4,})(?!\d)/)?.[1]??null;
const isMain=(row:Row)=>['ups','solar'].includes(invoiceCategory(row));
const isCable=(row:Row)=>invoiceCategory(row)==='extra-cable';
/** Historical UBL extra-cable invoices that match no UPS or Solar site in the portal (Bank on Wheels 2 and 3, no IPO;
 * Landi No.2 Industrial area, CHP-247). Accounts (Salaas), with the owner's approval (21 Dec 2026): count them under
 * UPS + Extra Cable. A fixed list: add an invoice only on the owner's approval. */
const historicalUpsCableInvoices=new Set(['27-10071','27-10181','27-10182']);
const isHistoricalUpsCable=(row:Row)=>isCable(row)&&row.customer==='United Bank Limited'&&historicalUpsCableInvoices.has(invoiceNo(row.invoice)??'');

/** The sites an extra-cable invoice names: its own list when the register gives one, else its IPO and site text. */
function cableSitesOf(row:Row):{site:string;ipo:string}[]{
 if(Array.isArray(row.cableSites)&&row.cableSites.length)return row.cableSites;
 const ipos=String(row.ipo??'').split(' / '),names=String(row.site??'').split(' / ');
 return ipos.map((ipo,i)=>({ipo,site:names.length===ipos.length?names[i]:''}));
}

/**
 * Which UPS/Solar site each invoice belongs to (user decision, 2 Dec 2026). Several UBL UPS 250 branches share one
 * IPO (CHP-163), so customer + IPO alone is not a site. A site is:
 * - customer + IPO, when only one branch uses that IPO;
 * - customer + IPO + branch name, when several branches share the IPO.
 * An extra-cable invoice is linked to a site by, in order of exactness (any that applies):
 * 1. the same Billing site (both recorded in Billing for one site);
 * 2. its invoice number (or an invoice it replaced) listed against that branch in the register;
 * 3. the IPO it names, when only one branch uses that IPO;
 * 4. the IPO and branch name it names, when the IPO is shared and exactly one branch has that name.
 * A cable invoice that none of these link to a site is "not matched" and never counts for every branch of an IPO.
 */
export function siteLinks(universe:Row[]){
 const mains=universe.filter(isMain),names=new Map<string,Set<string>>(),records=new Map<string,Set<string>>();
 // The register or Billing record a row comes from (a Solar site's advance and balance rows are one record).
 const record=(r:Row)=>String(r.sourceKey??String(r.id??'').replace(/:(advance|completion)$/,''));
 for(const r of mains){
  const k=`${r.customer??''}|${ipoKey(r.ipo)}`;if(!ipoKey(r.ipo))continue;
  names.set(k,(names.get(k)??new Set()).add(branchName(r.site)));records.set(k,(records.get(k)??new Set()).add(record(r)));
 }
 // Shared: different records with different branch names under one IPO. The same site written two ways in one
 // record is not split.
 const shared=(k:string)=>(names.get(k)?.size??0)>1&&(records.get(k)?.size??0)>1;
 const siteOf=(r:Row)=>{
  const ipo=ipoKey(r.ipo),k=`${r.customer??''}|${ipo}`;
  return ipo?(shared(k)?k+'|'+branchName(r.site):k):`${r.customer??''}||${branchName(r.site)||r.sourceKey||r.id}`;
 };
 const sites=new Set(mains.map(siteOf));
 const cableLinks=(c:Row):Set<string>=>{
  const found=new Set<string>(),customer=c.customer??'';
  for(const m of mains){
   if(m.customer!==customer)continue;
   if(c.sourceKey&&m.sourceKey&&c.sourceKey===m.sourceKey)found.add(siteOf(m));
   const own=new Set<string>(m.registerInvoices??[]),numbers=[invoiceNo(c.invoice),...(c.replacesInvoices??[])].filter(Boolean) as string[];
   if(own.size&&numbers.some(n=>own.has(n)))found.add(siteOf(m));
  }
  for(const s of cableSitesOf(c)){
   const ipo=ipoKey(s.ipo);if(!ipo)continue;
   const k=`${customer}|${ipo}`;
   if(!names.has(k))continue;
   if(!shared(k)){found.add(k);continue;}
   const name=branchName(s.site);
   if(name&&names.get(k)!.has(name))found.add(k+'|'+name);
  }
  return found;
 };
 return {siteOf,sites,cableLinks};
}

/** Kept for callers that need only the IPO-based keys of a row. */
export function siteKeys(row:Row):string[]{
 const ipos=isCable(row)?cableSitesOf(row).map(s=>s.ipo):[String(row.ipo??'')];
 return [...new Set(ipos.map(ipoKey).filter(Boolean).map(ipo=>`${row.customer??''}|${ipo}`))];
}

/**
 * rows: the list after the other filters, in display order. universe: every invoice (paid ones too), so an unpaid
 * cable invoice still finds its site when the site's own invoice is already paid.
 * Returns the UPS/Solar invoices with each site's extra-cable invoice placed right after that site's last listed
 * invoice (or in its own place when the site's invoice is not in this list), and the extra-cable invoices that match
 * no UPS or Solar site at all. Those are kept out of the list and its totals and shown separately for checking.
 */
export function withSiteCable(rows:Row[],category:SiteCableCategory,universe:Row[]=rows){
 const main=siteCableMain(category),{siteOf,cableLinks}=siteLinks([...universe,...rows]);
 const mainSites=new Set([...universe,...rows].filter(r=>invoiceCategory(r)===main).map(siteOf));
 const cables=rows.filter(isCable),links=new Map(cables.map(r=>[r,[...cableLinks(r)]] as const));
 // The historical UPS list above is listed and counted in its own place under UPS, and never reported as unmatched.
 const unmatched=cables.filter(r=>!links.get(r)!.length&&!isHistoricalUpsCable(r));
 const lastListed=new Map<string,Row>();
 for(const r of rows)if(invoiceCategory(r)===main)lastListed.set(siteOf(r),r);
 const after=new Map<Row,Row[]>(),inPlace=new Set<Row>();
 for(const r of cables){
  if(!links.get(r)!.length&&isHistoricalUpsCable(r)){if(main==='ups')inPlace.add(r);continue;}
  const keys=links.get(r)!.filter(k=>mainSites.has(k));if(!keys.length)continue;
  const anchor=keys.map(k=>lastListed.get(k)).find(Boolean);
  if(anchor)after.set(anchor,[...(after.get(anchor)??[]),r]);else inPlace.add(r);
 }
 const ordered:Row[]=[];
 for(const r of rows){
  if(invoiceCategory(r)===main)ordered.push(r,...(after.get(r)??[]));
  else if(inPlace.has(r))ordered.push(r);
 }
 return {rows:ordered,unmatched};
}

/** UPS only / Solar only: rows of that category whose site has no extra-cable invoice in universe (every invoice,
 * paid ones too). */
export function withoutSiteCable(rows:Row[],category:SiteOnlyCategory,universe:Row[]=rows){
 const main=siteOnlyMain(category),all=[...universe,...rows],{siteOf,cableLinks}=siteLinks(all);
 const withCable=new Set(all.filter(isCable).flatMap(r=>[...cableLinks(r)]));
 return rows.filter(r=>invoiceCategory(r)===main&&!withCable.has(siteOf(r)));
}
