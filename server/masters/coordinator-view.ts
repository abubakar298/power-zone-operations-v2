import {Decimal} from 'decimal.js';
import type {BoqSnapshot, CostLine} from '../boq/engine.js';
import {isSolarPanelProduct} from '../boq/solar-product.js';
import {commercialPolicySchema, standardItemPrices, type CommercialPolicy} from '../commercial/active-policy.js';
import type {PricingInput} from '../commercial/schema.js';
import {isQuotationItem} from '../../shared/quotation-item-price.js';

/** What Coordination sees in the Item Descriptions price column: the price a new quotation starts from, per unit and
 * before any discount, or a short reason why no price can be given. Never the cost or the markup behind it. */
export type ItemSellingPrice =
  | {beforeTax: string; taxRate: string; afterTax: string; per: string | null}
  | {reason: string};

const units: Record<string, string> = {nos: 'No.', 'no.': 'No.', no: 'No.', each: 'No.', piece: 'No.', mtrs: 'metre', m: 'metre', metre: 'metre', w: 'watt', watt: 'watt', ls: 'lump sum'};
function perUnit(unit: unknown): string | null {
  const text = String(unit ?? '').trim();
  if (!text || /confirm/i.test(text)) return null;
  return units[text.toLowerCase()] ?? text;
}

/** Uses the quotation pricing itself (standardItemPrices) on one unit, so this list and a quotation cannot disagree. */
export function itemSellingPrice(item: any, rate: any, policy: CommercialPolicy | null): ItemSellingPrice {
  if (!item.rate_key) return {reason: item.payload.itemGroup === 'PT / Services' ? 'Depends on the project' : 'Not in quotations'};
  if (item.payload.rateLinkPending) return {reason: 'Price link not confirmed yet'};
  if (/C&I BESS/.test(rate?.item_group ?? item.payload.itemGroup ?? '')) return {reason: 'Priced in C&I proposals'};
  if (!rate || rate.status === 'Inactive') return {reason: 'No rate in use for this item'};
  if (rate.status === 'Needs Rate') return {reason: isQuotationItem(rate) ? 'No approved price yet' : 'Rate not approved yet'};
  if (rate.rate === null || !new Decimal(rate.rate).gt(0)) return {reason: 'No rate entered'};
  if (!policy || !(rate.pricing_basis === 'selling' || policy.itemCategories[rate.key] || rate.default_category)) return {reason: 'Markup not set by Management'};
  const solar = isSolarPanelProduct({key: rate.key, item_group: item.payload.itemGroup, costingCategory: item.payload.category});
  const line = {key: rate.key, description: rate.key, qty: '1', unit: rate.unit, rate: String(rate.rate), total: String(rate.rate), phase: solar ? 'Solar Panels' : 'EPC', epc: '',
    ...(rate.pricing_basis === 'selling' ? {sellingPrice: true} : {}), ...(rate.default_category ? {defaultCategory: rate.default_category} : {})} as CostLine;
  const [priced] = standardItemPrices({lines: [line], total: line.total, survey: {}} as unknown as BoqSnapshot, {} as PricingInput, policy);
  return {beforeTax: new Decimal(priced.beforeTax).toFixed(2), taxRate: priced.taxRate, afterTax: new Decimal(priced.beforeTax).add(priced.tax).toFixed(2), per: perUnit(rate.unit)};
}

/** GET /api/masters for a Coordinator: selling prices added; buying rates, supplier and rate notes, costing rules and
 * job budgets left out of the answer itself, not only hidden on screen (owner request, 23 December 2026). */
export function coordinatorMasters(masters: any, savedPolicy?: {version: number; policy: unknown}) {
  const policy = savedPolicy ? {...commercialPolicySchema.parse(savedPolicy.policy), version: savedPolicy.version} : null;
  const rates = new Map<string, any>(masters.rates.map((r: any) => [r.key, r]));
  return {
    ...masters,
    rates: masters.rates.map(({key, version, status, unit, item_group, pricing_basis, default_category}: any) => ({key, version, status, unit, item_group, pricing_basis, default_category})),
    rules: [],
    engineeringProfiles: [],
    items: masters.items.map(({notes: _notes, ...item}: any) => item),
    priceRequests: masters.priceRequests.map(({price: _price, ...request}: any) => request),
    catalogue: masters.catalogue.map((item: any) => {
      const {reviewNotes: _notes, ...payload} = item.payload;
      return {...item, payload, sellingPrice: itemSellingPrice(item, rates.get(item.rate_key), policy)};
    }),
  };
}
