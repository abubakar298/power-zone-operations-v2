/**
 * The customer document Accounts sees next to each IPO (owner request, 29 November 2026). View only.
 * Owner request, 30 November 2026: show all three kinds Atif can upload when confirming a sale:
 * Customer PO, Email approval and WhatsApp approval.
 */
export const approvalTypes = ['Email approval', 'WhatsApp approval'] as const;
export type ApprovalType = typeof approvalTypes[number];
export type CustomerDocumentType = 'Customer PO' | ApprovalType;

export type AccountsCustomerPo = {
  documentType: CustomerDocumentType;
  /** PO number, or the approval reference. */
  reference: string | null;
  date: string | null;
  filename: string | null;
  available: boolean;
  url: string | null;
};

const day = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v)
  ? new Intl.DateTimeFormat('en-GB', {day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC'}).format(new Date(v + 'T00:00:00Z'))
  : v;

/** The main item's label: the kind of document. */
export const customerDocumentLabel = (po: AccountsCustomerPo | null | undefined) => po?.documentType ?? 'Customer PO';

/** The line under the label: reference and date, or a clear "not uploaded" note. */
export function customerPoDescription(po: AccountsCustomerPo | null | undefined) {
  if (!po) return 'PO not uploaded';
  const isPo = po.documentType === 'Customer PO';
  const reference = po.reference ? (isPo ? `PO ${po.reference}` : `Ref ${po.reference}`) : '';
  if (!po.available) return [isPo ? 'PO not uploaded' : `${po.documentType} not uploaded`, reference].filter(Boolean).join(' · ');
  return [reference || (isPo ? 'PO number not entered' : 'Reference not entered'), po.date ? day(po.date) : '', isPo ? '' : 'customer PO to follow']
    .filter(Boolean).join(' · ');
}
