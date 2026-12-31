import { useEffect, useState } from "react";
import { Decimal } from "decimal.js";
import type { SavedCustomerDocument } from "../../server/commercial/customer-document.js";
import { money } from "../numbers.js";
import { totalInPdf, type TotalCheck } from "../quotation-document-file.js";
import { TotalCheckNote } from "./QuotationDocumentEditor.js";

/** For Management: the customer's own paper against the portal's price (31 December 2026). Nothing for portal quotations. */
export function CustomerDocumentReview({ document, pdfUrl }: { document?: SavedCustomerDocument; pdfUrl: string }) {
  const [check, setCheck] = useState<TotalCheck>();
  const attached = document?.kind === "attached", total = document?.total;
  useEffect(() => {
    if (!attached || !total) return;
    let active = true;
    totalInPdf(pdfUrl, total).then((result) => { if (active) setCheck(result); }).catch(() => undefined);
    return () => { active = false; };
  }, [attached, total, pdfUrl]);
  if (!document) return null;
  const difference = new Decimal(document.total).sub(document.standardTotal);
  const percent = new Decimal(document.standardTotal).gt(0) ? difference.div(document.standardTotal).mul(100).toDecimalPlaces(2).abs().toString() : "0";
  return (
    <section className="pz-panel" aria-label="Customer's quotation check">
      <h2>{attached ? "Attached Quotation" : "Edited Quotation"}</h2>
      <p>{attached ? `File: ${document.filename}` : "The customer's list was edited by Coordination."}</p>
      <div className="pz-table-scroll"><table className="master-table">
        <thead><tr><th>Including GST</th><th className="numeric">Amount (PKR)</th></tr></thead>
        <tbody>
          <tr><td>Portal price before discount</td><td className="numeric">{money(document.standardTotal)}</td></tr>
          <tr><td>Customer's quotation total</td><td className="numeric"><strong>{money(document.total)}</strong></td></tr>
          {document.gst && <tr><td>GST in the customer's quotation</td><td className="numeric">{money(document.gst)}</td></tr>}
          <tr><td>{difference.isZero() ? "Difference" : difference.lt(0) ? `Below the portal price (${percent}%)` : `Above the portal price (${percent}%)`}</td><td className="numeric">{money(difference.abs().toFixed(2))}</td></tr>
        </tbody>
      </table></div>
      <TotalCheckNote check={check} />
    </section>
  );
}
