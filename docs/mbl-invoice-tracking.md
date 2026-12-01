# MBL invoice tracking

Sidebar → **MBL invoices** (Accounts; Admin and Management find it under "Accounts workspace"). Admin, Management and Accounts only.

Tracks invoices handed in at Meezan Bank (MBL) by the MBL stamp date, sends notify-only emails to MBL
(submission confirmation, follow-ups, weekly summary) and keeps every weekly summary PDF.
Brief: Muaz (Accounts), November 2026.

## How it fits Accounts → Billing

Accounts → Billing stays the receivables ledger and is never changed by this module. Billing rows come
from the reviewed source register and cannot hold what MBL tracking needs (the stamped scan, the email
thread, follow-up history, invoice-pending items that have no invoice number yet), so the module keeps its
own tables (`mbl_*`, migration 318). Each item can be **linked** to its Meezan row in Billing
("Find in Accounts → Billing" on the item form); the CSV import links exact invoice-number matches itself.
**Automatic from Billing:** when Accounts marks a Meezan invoice submitted in Billing (Invoices to Submit), the same invoice is created here with its number, PO, branch, amount, submission date and Billing link, marked "Stamped scan needed". Accounts opens it and uses Record submission to upload the scan; only then is the submission email made and do follow-ups start. Only new submissions are copied, never older Billing history; an invoice number already tracked here is not duplicated. If the amount is not known in Billing, the item waits as "Invoice pending" until Accounts enters it.
**Payments from Billing:** a payment recorded in Billing for a Meezan invoice (a payment received against the invoice, or the transaction details of an invoice already known to be paid) is added to the matching MBL item (the linked one, else the same invoice number), with the note "Recorded in Accounts → Billing". A fully paid item gets no more follow-ups. Payments entered by hand in MBL invoices are not copied back to Billing, and a hand-entered payment with the same date, amount and reference is not added twice. Tax withheld is entered on the MBL item by hand.

## Safe defaults (as shipped)

| Setting | Value at launch |
|---|---|
| Send mode | **Review**: every email waits in the Outbox until someone presses Send |
| Delivery | **Test**: emails go only to "Our internal CC list", never to MBL |
| MBL To / CC | empty |
| Follow-up emails | off |
| Weekly summary email | off (the PDF is still made and kept every week) |
| Sender | `Ai.Coordinator@powerzone.pk` through smtp.gmail.com:465 |

In Live mode, follow-ups and the weekly email are only made once MBL To addresses exist. Turning on Live
follow-ups shows how many overdue follow-ups will be made at once and asks before saving.

## One-time server setup (Render)

Add one environment variable to the web service, then **Save and deploy**:

- `MBL_EMAIL_SECRET_KEY`: any long random value (at least 32 characters; Render's **Generate** button is fine).
  It encrypts the mailbox app password. If it is changed later, the saved password can no longer be read
  and the mailbox owner must type it again.

## Rules

- Status, in order: Invoice pending → Paid (received + tax withheld ≥ amount) → Part paid → With MBL → Draft.
  Days with MBL = days since the stamp date; over 30 is highlighted. No due dates.
- Follow-ups: first 15 days after the stamp date, then every 7 days after the last one actually sent
  (or discarded). Monday–Friday 09:00–18:00 PKT only. Skipped for invoice-pending, paused and paid items.
  Each follow-up replies in the item's email thread and attaches the stamped copy. Each (item, stage, mode)
  is made once (`dedupe_key`), and an item never has two follow-ups waiting.
- Weekly summary: every Friday 16:00 PKT (editable) for the 7 days to that day; if the server was off, made
  at the next start up to 6 days late. "Make it now" adds an extra one for the 7 days to today.
- Emails never contain links, buttons or bank/payment details.
- Changing the sender mailbox removes the saved password (the new mailbox owner enters theirs).

## Import from CSV (Settings → Import from CSV)

1. Choose the CSV and, optionally, the stamped PDFs (and invoice PDFs) named in it.
2. **Check CSV**: nothing is saved. Each line shows "Will be imported" or "Skipped" with the reason
   (already tracked, repeated, bad amount/date, future date).
3. **Import N items**: creates the items, links Billing matches, then uploads the chosen files by name.
   Imported items make no submission emails.

Columns (header names are matched loosely; order does not matter):

| Column | Accepted headers | Notes |
|---|---|---|
| Invoice number | `Invoice number`, `Invoice no`, `Invoice` | Blank for invoice-pending items |
| PO / reference | `PO`, `PO reference`, `Reference` | |
| Branch / site | `Branch`, `Site` | |
| Description | `Description` | |
| Amount | `Amount`, `Amount PKR` | Commas allowed; blank or `TBC` while pending |
| Invoice date | `Issue date`, `Invoice date` | |
| Invoice pending | `Invoice pending`, `Pending` | yes / no |
| Submitted on | `Submitted on`, `Stamp date` | 2026-10-15, 15-Oct-2026 or 15/10/2026 |
| Submitted by | `Submitted by` | |
| How submitted | `Method`, `Submission method` | Default "By hand" |
| Paused | `Paused` | yes / no |
| Stamped file | `Stamped file`, `Stamped copy` | File name of the stamped scan |
| Invoice file | `Invoice file`, `Invoice PDF` | |

Payments are not imported; add them on each item.

## Switching to the official mailbox and real MBL addresses

1. Settings → Sender mailbox: change to the official address, Save settings (the old password is removed).
2. The owner of the new mailbox creates a Google app password and enters it under Mailbox password,
   then sends a test email to one of our own mailboxes.
3. Enter the MBL To/CC addresses (only when Muaz confirms them), choose **Live**, tick follow-ups and the
   weekly email, Save. Read the overdue warning, then confirm.
4. Keep **Review** mode until the emails are trusted; switch the old office app off once this sends.
