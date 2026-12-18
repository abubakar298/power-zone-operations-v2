# Payments received: one record, in Accounts → Billing

User decision, 18 December 2026: "All payments received, not just MBL". Accounts records every customer payment
once, in **Accounts → Billing** (Payments: a part payment, or the transaction details of a full payment). Every
other part of the portal reads that record; nothing asks for the same payment a second time.

The shared helpers are in `server/accounts/billing-payments.ts`. They compare invoice numbers the same way
everywhere (spaces, case and text around `27-12345` do not matter), use a Billing row only when exactly one row of
that bank has the number, and never copy or write anything. Billing is read each time a page, PDF or email is made.

| Place | What it shows | Source now |
| --- | --- | --- |
| MBL invoices (Accounts) | Received, balance, Paid / Part paid, weekly summary and emails | Billing; see `docs/mbl-invoice-tracking.md` |
| Management UPS register: Data Required, receivables ageing, progress | Remaining system payment Received / Pending, date, amount | Billing, when Billing has the site's system invoice (`server/director/ups-billing-payments.ts`) |
| Management programmes | Received amounts per programme phase | Billing receipts (already) |
| Accounts → Billing / Payments | The payment record itself | — |

## When Billing does not have the invoice
The item or site says so ("Not linked to Billing" in MBL invoices; in UPS Data Required the payment fields stay
and the form explains why). The old hand entry is kept only for these, so no history is lost. Once Billing has
the invoice, Billing's record is used and the hand entry is no longer counted.

## Still entered outside Billing, on purpose
- **Tax withheld by MBL** (MBL invoices): Billing does not hold it. It is entered on the MBL item and counts
  towards that invoice's balance.

## Not payments
Original-document receipts (Accounts site evidence), inventory purchase receipts and customer heads-up receipts
record documents or stock, not money, and are unchanged.
