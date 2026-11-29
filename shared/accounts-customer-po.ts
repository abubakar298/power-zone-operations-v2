/** The customer PO document Accounts sees next to each IPO (owner request, 29 November 2026). View only. */
export type AccountsCustomerPo = {
  poNumber: string | null;
  poDate: string | null;
  filename: string | null;
  available: boolean;
  /** Shown under the PO when no file is available. */
  note: string | null;
  url: string | null;
};

const day = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v)
  ? new Intl.DateTimeFormat('en-GB', {day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC'}).format(new Date(v + 'T00:00:00Z'))
  : v;

/** The line under "Customer PO": its number and date, or a clear "PO not uploaded" note. */
export function customerPoDescription(po: AccountsCustomerPo | null | undefined) {
  if (!po) return 'PO not uploaded';
  if (!po.available) return [po.note || 'PO not uploaded', po.poNumber ? `PO ${po.poNumber}` : ''].filter(Boolean).join(' · ');
  return [po.poNumber ? `PO ${po.poNumber}` : 'PO number not entered', po.poDate ? day(po.poDate) : ''].filter(Boolean).join(' · ');
}
