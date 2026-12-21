import type { jsPDF } from "jspdf";
import { autoTable } from "jspdf-autotable";
import { Decimal } from "decimal.js";
import type { CniSnapshot } from "./cni-report.js";
import { cniExtras, cniTotals } from "./cni-additional.js";
import { cniCabinetDetail } from "./cni-offer-table.js";

/** Offer page layout stored on new C&I proposal snapshots (`offerLayout`). Proposals saved without it keep
 * the earlier BOQ-style table (`cni-offer-table.ts`), so issued PDFs never change. */
export const CNI_CONSOLIDATED_OFFER = "CONSOLIDATED-1";
export const cniCabinetName = "CHINT Power BESS Cabinet";

const per = (total: Decimal.Value, qty: number) => new Decimal(total).div(qty).toFixed(2);

/** Amounts of the consolidated offer (user, 21 Dec 2026; Abu Bakar approved). GST-included figures, or before-GST
 * figures throughout when the quotation shows GST separately. The discount rows show only when there is one. */
export function cniConsolidatedAmounts(s: CniSnapshot) {
  const pricing = s.pricing, qty = pricing.quantity;
  const separate = pricing.presentation === "Separate";
  const folded = pricing.includeDiscountInSellingPrice === true;
  const factor = separate ? new Decimal(pricing.taxRate).div(100).plus(1) : new Decimal(1);
  const subtotal = separate ? new Decimal(pricing.beforeTax) : new Decimal(pricing.payable);
  const standard = folded ? subtotal : new Decimal(pricing.standardPayable).div(factor);
  const discount = standard.minus(subtotal);
  const extras = cniExtras(s).map((extra) => {
    const amount = separate ? extra.beforeTax : extra.payable;
    return { description: extra.description, unit: extra.unit, qty: extra.qty, unitPrice: per(amount, Number(extra.qty)), amount };
  });
  const totals = cniTotals(s);
  const taxRates = new Set([pricing.taxRate, ...cniExtras(s).map((extra) => extra.taxRate)]);
  return {
    separate, quantity: qty,
    pricePerCabinet: per(standard, qty),
    discountPerCabinet: discount.gt(0) ? per(discount, qty) : undefined,
    finalPerCabinet: per(subtotal, qty),
    cabinetSubtotal: subtotal.toFixed(2),
    extras,
    beforeTax: totals.beforeTax, tax: totals.tax, gstLabel: taxRates.size === 1 ? `GST ${pricing.taxRate}%` : "GST",
    total: totals.payable,
  };
}

/** Draws the consolidated offer from `top` (points from the page top) and returns the last page number.
 * Cabinet only: the cabinet block and the total. With additional items: also the offer breakdown table. */
export function drawCniConsolidatedOffer(p: jsPDF, s: CniSnapshot, options: {
  top: number; money: (value: string) => string; continuePage: () => void; colours: { blue: string; ink: string; light: string; red: string };
}) {
  const { money, colours } = options, a = cniConsolidatedAmounts(s);
  const W = p.internal.pageSize.getWidth(), H = p.internal.pageSize.getHeight();
  const left = 42, right = W - 42, width = right - left, bottom = H - 72;
  const muted = "#6B6F80", rule = "#DCE0EB";
  const decorated = new Set([p.getNumberOfPages()]);
  const onNewPage = () => { const page = p.getNumberOfPages(); if (!decorated.has(page)) { decorated.add(page); options.continuePage(); } };
  const room = (y: number, height: number) => { if (y + height <= bottom) return y; p.addPage(); onNewPage(); return options.top; };
  const write = (value: string, x: number, y: number, size: number, colour: string, bold = false, align: "left" | "right" = "left") => {
    p.setFont("helvetica", bold ? "bold" : "normal"); p.setFontSize(size); p.setTextColor(colour);
    p.text(value, x, y, { align, baseline: "middle" });
  };
  const pkr = (value: string) => `PKR ${money(value)}`;

  // Cabinet block: blue header, price rows, then the cabinet subtotal band.
  const rows: Array<[string, string, boolean]> = [];
  if (a.discountPerCabinet) rows.push(["Price per cabinet", pkr(a.pricePerCabinet), false], ["Special discount per cabinet", pkr(a.discountPerCabinet), false], ["Final price per cabinet", pkr(a.finalPerCabinet), true]);
  else rows.push(["Price per cabinet", pkr(a.finalPerCabinet), true]);
  rows.push(["Quantity", `${a.quantity} ${a.quantity === 1 ? "cabinet" : "cabinets"}`, false]);
  let y = room(options.top, 36 + rows.length * 27 + 44);
  p.setFillColor(colours.blue); p.roundedRect(left, y, width, 34, 5, 5, "F");
  write(cniCabinetName, left + 14, y + 17, 13, "#FFFFFF", true);
  write(cniCabinetDetail, right - 14, y + 17, 10, "#DFE3FF", false, "right");
  y += 34;
  p.setDrawColor(rule); p.setLineWidth(0.6);
  for (const [label, value, bold] of rows) {
    write(label, left + 14, y + 13.5, 10.5, colours.ink, bold);
    write(value, right - 14, y + 13.5, 10.5, colours.blue, bold, "right");
    y += 27; p.line(left + 6, y, right - 6, y);
  }
  y += 8;
  p.setFillColor(colours.light); p.roundedRect(left, y, width, 34, 5, 5, "F");
  write("Cabinet subtotal", left + 14, y + 17, 11, colours.blue, true);
  write(pkr(a.cabinetSubtotal), right - 14, y + 17, 13, colours.blue, true, "right");
  y += 34;

  // Offer breakdown: only when the quotation has additional items.
  if (a.extras.length) {
    y = room(y + 24, 70);
    write("OFFER BREAKDOWN", left, y + 8, 13, colours.blue, true);
    const amountCell = (value: string) => ({ content: money(value), styles: { halign: "right" as const } });
    const ascii = (value: string) => value.replace(/[^\x20-\x7e]/g, "");
    const body: any[] = [["1", `${cniCabinetName}\n${cniCabinetDetail}`, "No.", String(a.quantity), amountCell(a.finalPerCabinet), amountCell(a.cabinetSubtotal)]];
    a.extras.forEach((extra, index) => body.push([String(index + 2), ascii(extra.description), ascii(extra.unit), extra.qty, amountCell(extra.unitPrice), amountCell(extra.amount)]));
    autoTable(p, {
      startY: y + 20, theme: "plain", head: [["No.", "Description", "UOM", "Qty", "Net unit price (PKR)", "Amount (PKR)"]], body,
      margin: { left, right: 42, top: options.top, bottom: 72 }, rowPageBreak: "avoid",
      styles: { font: "helvetica", fontSize: 9.5, cellPadding: 6, valign: "middle", textColor: colours.ink },
      headStyles: { fillColor: colours.blue, textColor: "#FFFFFF", fontStyle: "bold", halign: "center" },
      bodyStyles: { lineColor: rule, lineWidth: { bottom: 0.6 } },
      columnStyles: { 0: { cellWidth: 32, halign: "center" }, 1: { cellWidth: "auto", fontStyle: "bold" }, 2: { cellWidth: 48, halign: "center" }, 3: { cellWidth: 40, halign: "center" }, 4: { cellWidth: 92 }, 5: { cellWidth: 98 } },
      // "Description" heads its column on the left, as in the design.
      didParseCell: (data) => { if (data.section === "head" && data.column.index === 1) data.cell.styles.halign = "left"; },
      willDrawPage: onNewPage,
      // The cabinet description is drawn by hand: name in bold, then the detail line in smaller grey text.
      willDrawCell: (data) => { if (data.section === "body" && data.row.index === 0 && data.column.index === 1) data.cell.text = []; },
      didDrawCell: (data) => {
        if (data.section !== "body" || data.row.index !== 0 || data.column.index !== 1) return;
        const cell = data.cell, x = cell.x + cell.padding("left"), middle = cell.y + cell.height / 2;
        write(cniCabinetName, x, middle - 5, 9.5, colours.ink, true);
        write(cniCabinetDetail, x, middle + 6, 8, muted);
      },
    });
    y = (p as any).lastAutoTable.finalY;
  }

  // Total offer value; before it, the GST split when the quotation shows GST separately.
  if (a.separate) {
    y = room(y + 10, 2 * 24);
    for (const [label, value] of [["Total before GST", a.beforeTax], [a.gstLabel, a.tax]] as const) {
      write(label, left + 14, y + 12, 10.5, colours.ink);
      write(pkr(value), right - 14, y + 12, 10.5, colours.blue, false, "right");
      y += 24; p.line(left + 6, y, right - 6, y);
    }
  }
  y = room(y + 18, 56);
  p.setFillColor(colours.light); p.roundedRect(left, y, width, 56, 6, 6, "F");
  write("TOTAL OFFER VALUE", left + 18, y + 28, 15, colours.blue, true);
  write(pkr(a.total), right - 18, y + 28, 20, colours.blue, true, "right");
  y += 56;

  autoTable(p, {
    startY: y + 18, theme: "plain",
    head: [["NOTES"]], body: [["1. Installation, commissioning, and delivery are excluded and will be charged as per actual."]],
    margin: { left, right: 42, top: options.top, bottom: 72 }, rowPageBreak: "avoid",
    styles: { font: "helvetica", fontSize: 9, cellPadding: { top: 2, bottom: 2, left: 0, right: 0 }, textColor: colours.ink },
    headStyles: { fontStyle: "bold", textColor: colours.blue },
    willDrawPage: onNewPage,
  });
  return p.getNumberOfPages();
}
