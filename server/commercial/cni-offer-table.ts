import type { jsPDF } from "jspdf";
import { autoTable } from "jspdf-autotable";
import { Decimal } from "decimal.js";
import type { CniSnapshot } from "./cni-report.js";
import { cniExtras, cniTotals } from "./cni-additional.js";

/** The cabinet's parts, listed one per row under Full Breakup with one shared price (CNI-4, 17 Dec 2026). */
export const cniCabinetParts: ReadonlyArray<readonly [string, string]> = [
  ["PCS unit - rated power 125 kW, output AC 400 V / 50 Hz", "No."],
  ["Battery system - 832 V / 314 Ah / 261 kWh, 0.5C at 25 degrees C", "No."],
  ["Battery management - BMU, control box and communication cables", "Set"],
  ["Fire suppression - aerosol chamber, detectors and alarms, explosion-proof vent", "Set"],
  ["Liquid cooling - 3 kW liquid cooling machine with pipes and cables", "Set"],
  ["Auxiliary system - breakers, UPS and dehumidifier", "Set"],
  ["Cabinet enclosure - 1000 x 1400 x 2400 mm, IP55 with accessories", "No."],
  ["BAU - BAU-CPS ES-125kW/261kWh", "No."],
  ["EMS - local operation monitoring system for Microgrid", "Set"],
];

/** Amounts of the commercial-offer table, in the BOQ quotation style (template approved 17 Dec 2026):
 * items, then Subtotal Before Tax, sales tax per rate, Special Discount and Net Total. */
export function cniOfferAmounts(s: CniSnapshot) {
  const pricing = s.pricing as CniSnapshot["pricing"] & { specialDiscount?: string };
  const separate = pricing.presentation === "Separate", cash = pricing.saleType === "Cash Deal";
  const folded = pricing.includeDiscountInSellingPrice === true;
  const gross = new Decimal(folded ? pricing.payable : pricing.standardPayable);
  const net = cash ? gross : gross.div(new Decimal(pricing.taxRate).div(100).plus(1)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const extras = cniExtras(s);
  const taxes = new Map<string, Decimal>();
  const addTax = (rate: string, amount: Decimal.Value) => { if (!new Decimal(amount).isZero()) taxes.set(rate, (taxes.get(rate) ?? new Decimal(0)).add(amount)); };
  addTax(pricing.taxRate, gross.minus(net));
  for (const extra of extras) addTax(extra.taxRate, extra.tax);
  const discount = folded ? new Decimal(0) : new Decimal(pricing.specialDiscount ?? pricing.discount);
  return {
    separate, cash,
    cabinet: (separate ? net : gross).toFixed(2),
    extras: extras.map((extra) => ({ ...extra, amount: separate ? extra.beforeTax : extra.payable })),
    subtotal: extras.reduce((sum, extra) => sum.add(separate ? extra.beforeTax : extra.payable), separate ? net : gross).toFixed(2),
    taxes: [...taxes].sort(([a], [b]) => Number(a) - Number(b)).map(([rate, amount]) => ({ rate, amount: amount.toFixed(2) })),
    discount: discount.toFixed(2),
    netTotal: cniTotals(s).payable,
  };
}

/** Draws the commercial-offer table from `top` (points from the page top) and returns the last page number. */
export function drawCniOfferTable(p: jsPDF, s: CniSnapshot, options: {
  top: number; money: (value: string) => string; continuePage: () => void; colours: { blue: string; ink: string; light: string; red: string };
}) {
  const { money, colours } = options, qty = s.pricing.quantity;
  const amounts = cniOfferAmounts(s);
  const pricing = s.pricing as CniSnapshot["pricing"] & { breakup?: string };
  const decorated = new Set([p.getNumberOfPages()]);
  const onNewPage = () => { const page = p.getNumberOfPages(); if (!decorated.has(page)) { decorated.add(page); options.continuePage(); } };
  const cabinetRows: Array<[string, string]> = pricing.breakup === "Full Breakup"
    ? cniCabinetParts.map(([description, unit]) => [description, unit])
    : [[s.commercialItem?.description || "CPS ES-125kW/261kWh integrated cabinet system", "No."]];
  const amountCell = (value: string, rowSpan = 1) => ({ content: money(value), rowSpan, styles: { halign: "right" as const, valign: "middle" as const } });
  const body: any[] = cabinetRows.map(([description, unit], index) => [
    String(index + 1), description.replace(/[^\x20-\x7e]/g, ""), unit, String(qty),
    ...(index === 0 ? [amountCell(amounts.cabinet, cabinetRows.length)] : []),
  ]);
  amounts.extras.forEach((extra, index) => body.push([
    String(cabinetRows.length + index + 1), extra.description.replace(/[^\x20-\x7e]/g, ""), extra.unit, extra.qty, amountCell(extra.amount),
  ]));
  const grid = { lineColor: "#C9CDE0", lineWidth: 0.5, textColor: colours.ink };
  autoTable(p, {
    startY: options.top, theme: "grid", head: [["No.", "Product / Service Description", "UOM", "Qty", "Amount (PKR)"]], body,
    margin: { left: 42, right: 42, top: 230, bottom: 72 }, rowPageBreak: "avoid",
    styles: { font: "helvetica", fontSize: 9, cellPadding: 5, valign: "middle", ...grid },
    headStyles: { fillColor: colours.blue, textColor: "#FFFFFF", fontStyle: "bold" },
    columnStyles: { 0: { cellWidth: 30, halign: "center" }, 1: { cellWidth: "auto" }, 2: { cellWidth: 55, halign: "center" }, 3: { cellWidth: 45, halign: "center" }, 4: { cellWidth: 115, halign: "right" } },
    willDrawPage: onNewPage,
  });
  const footer: Array<[string, string]> = amounts.separate
    ? [["Subtotal Before Tax", amounts.subtotal], ...amounts.taxes.map(({ rate, amount }) => [`Sales Tax @${rate}%`, amount] as [string, string])]
    : [["Total", amounts.subtotal]];
  if (new Decimal(amounts.discount).gt(0)) footer.push(["Special Discount", amounts.discount]);
  footer.push(["Net Total", amounts.netTotal]);
  autoTable(p, {
    startY: (p as any).lastAutoTable.finalY + 12, theme: "grid",
    body: footer.map(([label, value], index) => {
      const last = index === footer.length - 1, fill = last ? colours.light : "#FFFFFF";
      return [{ content: label, styles: { fontStyle: "bold" as const, fillColor: fill } }, { content: money(value), styles: { halign: "right" as const, fontStyle: "bold" as const, fillColor: fill } }];
    }),
    margin: { left: 553 - 300, right: 42, top: 230, bottom: 72 }, rowPageBreak: "avoid",
    styles: { font: "helvetica", fontSize: 10, cellPadding: 5, ...grid },
    columnStyles: { 0: { cellWidth: "auto" }, 1: { cellWidth: 115 } },
    willDrawPage: onNewPage,
  });
  autoTable(p, {
    startY: (p as any).lastAutoTable.finalY + 18, theme: "plain",
    head: [["NOTES"]], body: [["1. Installation, commissioning, and delivery are excluded and will be charged as per actual."]],
    margin: { left: 42, right: 42, top: 230, bottom: 72 }, rowPageBreak: "avoid",
    styles: { font: "helvetica", fontSize: 9, cellPadding: { top: 2, bottom: 2, left: 0, right: 0 }, textColor: colours.ink },
    headStyles: { fontStyle: "bold", textColor: colours.blue },
    willDrawPage: onNewPage,
  });
  return p.getNumberOfPages();
}
