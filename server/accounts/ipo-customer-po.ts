import type {Pool} from 'pg';
import {HttpError} from '../http/errors.js';
import {withStoredContent} from '../documents/stored-content.js';
import {correctedPoNumber,poCorrectionColumn} from '../orders/corrected-po.js';
import {approvalTypes,type AccountsCustomerPo,type ApprovalType,type CustomerDocumentType} from '../../shared/accounts-customer-po.js';

/**
 * The customer PO document Accounts sees next to each IPO (owner request, 29 November 2026).
 * View only. The PO file can live in three places, newest first:
 *  1. a PO attached later by Coordination (project_late_customer_pos, latest version);
 *  2. the PO uploaded when the sale was confirmed (project_po_receipts → project_workflow_files);
 *  3. the PO uploaded on the older order screen (customer_purchase_orders → customer_po_documents).
 * A site confirmed on email or WhatsApp approval shows that approval until a customer PO is attached later.
 */
type Source = {kind: 'late' | 'receipt' | 'order'; fileId: string; recordId?: string};
type Row = {
  id: string; record_id: string | null; ipo_po_number: string | null; ipo_po_date: string | null; ipo_evidence_type: string | null;
  late_number: string | null; late_date: string | null; late_file: string | null; late_filename: string | null; late_record: string | null;
  receipt_reference: string | null; receipt_date: string | null; receipt_type: string | null; receipt_file: string | null; receipt_filename: string | null; receipt_record: string | null;
  order_number: string | null; order_file: string | null; order_filename: string | null;
  /** The PO from a Management correction note (server/orders/corrected-po.ts), if any. */
  corrected_po?: string | null;
};

const lookup = `SELECT i.id,i.snapshot->>'workflowRecordId' AS record_id,
  i.snapshot#>>'{input,poNumber}' AS ipo_po_number,coalesce(i.snapshot#>>'{input,poDate}',i.snapshot#>>'{input,orderDate}') AS ipo_po_date,
  i.snapshot#>>'{input,evidenceType}' AS ipo_evidence_type,
  late.po_number AS late_number,late.po_date::text AS late_date,lf.id AS late_file,lf.filename AS late_filename,late.record_id AS late_record,
  rc.reference AS receipt_reference,rc.input->>'date' AS receipt_date,coalesce(rc.input->>'confirmationType',rc.input->>'evidenceType') AS receipt_type,
  rf.id AS receipt_file,rf.filename AS receipt_filename,rc.record_id AS receipt_record,
  cpo.po_number AS order_number,cd.id AS order_file,cd.filename AS order_filename,${poCorrectionColumn('i')} AS po_correction
 FROM internal_purchase_orders i
 LEFT JOIN LATERAL(SELECT * FROM project_late_customer_pos p WHERE p.record_id::text=i.snapshot->>'workflowRecordId' ORDER BY p.version DESC LIMIT 1) late ON true
 LEFT JOIN project_workflow_files lf ON lf.id=late.file_id AND lf.record_id=late.record_id
 LEFT JOIN LATERAL(SELECT p.* FROM project_workflow_issuances w JOIN project_po_receipts p ON p.id=w.receipt_id
   WHERE w.ipo_id=i.id OR w.record_id::text=i.snapshot->>'workflowRecordId' ORDER BY (w.ipo_id=i.id) DESC LIMIT 1) rc ON true
 LEFT JOIN project_workflow_files rf ON rf.id::text=rc.input->>'evidenceId' AND rf.record_id=rc.record_id
 LEFT JOIN customer_purchase_orders cpo ON cpo.id=i.customer_po_id
 LEFT JOIN customer_po_documents cd ON cd.id=cpo.document_id
 WHERE i.id=ANY($1::uuid[])`;

const clean = (v: string | null | undefined) => {const t = String(v ?? '').trim();return t && !/^n\/?a$/i.test(t) ? t : null;};
const day = (v: string | null | undefined) => (v ? String(v).slice(0, 10) : null);

/** Picks the current document for one IPO. Pure, so it can be tested without a database.
 * Shows whatever Atif uploaded when confirming the sale, labelled by its type (Customer PO, Email approval or
 * WhatsApp approval; owner request, 30 Nov 2026). A customer PO attached later replaces an approval. */
export function resolveCustomerPo(row: Row): {po: AccountsCustomerPo; source: Source | null} {
  const url = `/api/accounts-workspace/ipos/${row.id}/customer-po`;
  if (row.late_file)
    return {po: {documentType: 'Customer PO', reference: clean(row.late_number), date: day(row.late_date), filename: row.late_filename, available: true, url},
      source: {kind: 'late', fileId: row.late_file, recordId: row.late_record ?? undefined}};
  const approval = [row.receipt_type, row.ipo_evidence_type].find((t): t is ApprovalType => approvalTypes.includes(t as ApprovalType));
  const documentType: CustomerDocumentType = approval ?? 'Customer PO';
  const reference = approval ? clean(row.receipt_reference) : clean(row.corrected_po) ?? clean(row.receipt_reference) ?? clean(row.ipo_po_number) ?? clean(row.order_number);
  const date = day(row.receipt_date) ?? day(row.ipo_po_date);
  if (row.receipt_file)
    return {po: {documentType, reference, date, filename: row.receipt_filename, available: true, url},
      source: {kind: 'receipt', fileId: row.receipt_file, recordId: row.receipt_record ?? undefined}};
  if (row.order_file && !approval)
    return {po: {documentType, reference, date, filename: row.order_filename, available: true, url}, source: {kind: 'order', fileId: row.order_file}};
  return {po: {documentType, reference, date, filename: null, available: false, url: null}, source: null};
}

async function rows(pool: Pool, ipoIds: string[]) {
  const ids = [...new Set(ipoIds.filter((id) => typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id)))];
  return ids.length ? (await pool.query(lookup, [ids])).rows.map(({po_correction, ...row}) => ({...row, corrected_po: correctedPoNumber(po_correction)}) as Row) : [];
}

/** Metadata only, for lists and the IPO review. The caller has already checked Accounts access. */
export async function ipoCustomerPos(pool: Pool, ipoIds: string[]) {
  return new Map((await rows(pool, ipoIds)).map((row) => [row.id, resolveCustomerPo(row).po]));
}

/** The PO file bytes for one IPO Accounts has received. The caller has already checked Accounts access. */
export async function ipoCustomerPoFile(pool: Pool, ipoId: string) {
  const received = (await pool.query('SELECT 1 FROM ipo_accounts_handoffs WHERE ipo_id=$1', [ipoId])).rowCount;
  if (!received) throw new HttpError(404, 'IPO not received by Accounts.');
  const [row] = await rows(pool, [ipoId]);
  const source = row && resolveCustomerPo(row).source;
  if (!source) throw new HttpError(404, 'No customer PO or approval document has been uploaded for this site.');
  const file = source.kind === 'order'
    ? (await pool.query('SELECT filename,mime,content FROM customer_po_documents WHERE id=$1', [source.fileId])).rows[0]
    : (await pool.query('SELECT filename,mime,content FROM project_workflow_files WHERE id=$1 AND record_id=$2', [source.fileId, source.recordId])).rows[0];
  if (!file) throw new HttpError(404, 'The customer document file was not found.');
  await withStoredContent(pool, source.kind === 'order' ? 'customer_po_documents' : 'project_workflow_files', file, {id: source.fileId});
  return file as {filename: string; mime: string; content: Buffer};
}
