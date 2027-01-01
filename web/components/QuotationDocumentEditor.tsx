import { useEffect, useRef, useState } from "react";
import { Decimal } from "decimal.js";
import {
  discountForTotal, documentProblem, documentTotals,
  type CustomerDocumentInput, type DocumentRow, type EditedDocument,
} from "../../server/commercial/customer-document.js";
import { api, type Session } from "../api.js";
import { money } from "../numbers.js";
import { rowsFromExcel, totalInPdf, type TotalCheck } from "../quotation-document-file.js";
import { Button } from "../ui/Button.js";
import { DeleteButton } from "../ui/DeleteButton.js";
import { useCatalogueEntries } from "./AdditionalItemIdField.js";
import { ItemIdPicker } from "./ItemIdPicker.js";
import { FileUpload } from "../ui/FileUpload.js";
import { UploadButton } from "../ui/UploadButton.js";
import { Loader } from "../ui/Loader.js";

type Mode = "portal" | "edited" | "attached";
/** A row on screen. `own` is the price it had before it was put under one price with the row above. */
type Row = DocumentRow & { id: number; own?: string };
type Attached = { uploadId: string; filename: string; total: string; gst: string };
let nextId = 1;
const none = { catalogue: [] };
const onScreen = (rows: DocumentRow[]): Row[] => rows.map((row) => ({ ...row, id: nextId++ }));
const plain = (value: string) => value.replace(/[,\s]/g, "");
const cents = (value: Decimal.Value) => new Decimal(value).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const readFile = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
  reader.onerror = () => reject(new Error("The file could not be read. Try again."));
  reader.readAsDataURL(file);
});

/** Portal quotation, edited like a spreadsheet, or a PDF from the Coordinator's PC (owner request, 31 December 2026).
 * Nothing here changes the BOQ. `onUse` prices the quotation at this paper's total and refreshes the preview. */
export function QuotationDocumentEditor({ session, separate, value, draft, busy, seed, onUse, onRemove, onPending }: {
  session: Session;
  /** The quotation shows GST on its own lines, so row prices are before GST. */
  separate: boolean;
  /** The paper the quotation uses now. */
  value?: CustomerDocumentInput;
  /** Unfinished work to start with, for example after Quotation Settings were changed. */
  draft?: CustomerDocumentInput;
  busy?: boolean;
  seed: () => Promise<EditedDocument>;
  onUse: (document: CustomerDocumentInput) => Promise<void>;
  onRemove: () => Promise<void> | void;
  onPending: (pending: boolean) => void;
}) {
  const start = value ?? draft;
  const [mode, setMode] = useState<Mode>(start?.kind ?? "portal");
  const [rows, setRows] = useState<Row[]>(() => (start?.kind === "edited" ? onScreen(start.rows) : []));
  const [showPrices, setShowPrices] = useState(start?.kind === "edited" ? start.showPrices : true);
  const [discount, setDiscount] = useState(start?.kind === "edited" ? start.discount ?? "" : "");
  const [solarShare, setSolarShare] = useState(start?.kind === "edited" ? start.discountSolarShare : undefined);
  const [finalTotal, setFinalTotal] = useState(start?.kind === "edited" ? start.finalTotal : undefined);
  const [typedTotal, setTypedTotal] = useState<string>();
  const [file, setFile] = useState<Attached>(() => (start?.kind === "attached" ? { uploadId: start.uploadId, filename: start.filename, total: start.total, gst: start.gst ?? "" } : { uploadId: "", filename: "", total: "", gst: "" }));
  const [picked, setPicked] = useState<File>();
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [working, setWorking] = useState("");
  const [error, setError] = useState("");
  const [check, setCheck] = useState<TotalCheck>();
  const excel = useRef<HTMLInputElement>(null);
  const locked = !!busy || !!working;
  // The Items database is read only when the list is being edited.
  const catalogue = useCatalogueEntries(mode === "edited" ? undefined : none);

  const edited: EditedDocument = {
    kind: "edited", showPrices,
    rows: rows.map(({ id: _id, own: _own, amount, ...row }) => ({ ...row, ...(row.together || !amount ? {} : { amount }) })),
    ...(discount && Number(discount) > 0 ? { discount: cents(discount), ...(solarShare ? { discountSolarShare: solarShare } : {}) } : {}),
    ...(finalTotal ? { finalTotal } : {}),
  };
  const current: CustomerDocumentInput | undefined = mode === "edited" ? edited
    : mode === "attached" ? { kind: "attached", uploadId: file.uploadId, filename: file.filename, total: file.total, ...(separate && file.gst ? { gst: file.gst } : {}) } : undefined;
  // What is on screen against what the quotation uses, in one fixed shape.
  const shape = (document?: CustomerDocumentInput) => !document ? null : document.kind === "attached"
    ? [document.uploadId, Number(document.total || 0), Number(document.gst || 0)]
    : [document.showPrices, Number(document.discount || 0), document.finalTotal ?? null, document.rows.map((r) => [r.description.trim(), r.unit.trim(), r.qty, r.together ? null : Number(r.amount ?? -1), !!r.together, r.taxRate, r.itemId ?? null])];
  const pending = !same(shape(current), shape(value));
  useEffect(() => { onPending(pending); }, [pending]);

  let totals: ReturnType<typeof documentTotals> | undefined, problem = "";
  if (mode === "edited" && rows.length) {
    try { problem = documentProblem(edited) ?? ""; totals = documentTotals(edited, separate); } catch (e) { problem = (e as Error).message; }
  }
  /** Any change to the list ends a typed final total: the total follows the rows again. */
  const change = (next: Row[]) => { setRows(next); setFinalTotal(undefined); setTypedTotal(undefined); setError(""); };
  const update = (id: number, patch: Partial<Row>) => change(rows.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  /** The group a row belongs to: its priced row and the rows sharing that price. */
  const groupStart = (index: number) => { let at = index; while (at > 0 && rows[at].together) at--; return at; };
  const picks = rows.map((row, index) => (selected.has(row.id) ? index : -1)).filter((index) => index >= 0);
  const adjacent = picks.length > 1 && picks.at(-1)! - picks[0] === picks.length - 1;
  const canSeparate = picks.some((index) => rows[index].together || rows[index + 1]?.together);
  function free(list: Row[], index: number) {
    // The next row must not be left sharing a price with a row it was never put under.
    const row = list[index], next = list[index + 1];
    if (!row.together && next?.together) list[index + 1] = { ...next, together: undefined, amount: row.amount, own: undefined };
  }
  function onePrice() {
    const next = rows.map((row) => ({ ...row })), first = picks[0], last = picks.at(-1)!;
    // Rows after the selection that shared its last price keep that price apart.
    const head = groupStart(first);
    const total = picks.filter((index) => !next[index].together && index !== head).reduce((sum, index) => sum.add(next[index].amount || 0), new Decimal(next[head].amount || 0));
    for (let index = Math.max(first, head + 1); index <= last; index++) next[index] = { ...next[index], own: next[index].together ? next[index].own : next[index].amount, amount: undefined, together: true };
    next[head] = { ...next[head], own: next[head].own ?? next[head].amount, amount: cents(total) };
    change(next); setSelected(new Set());
  }
  function separatePrices() {
    const next = rows.map((row) => ({ ...row }));
    for (const head of new Set(picks.map(groupStart))) {
      let end = head; while (next[end + 1]?.together) end++;
      const members = next.slice(head, end + 1), known = members.every((row) => row.own !== undefined)
        && members.reduce((sum, row) => sum.add(row.own!), new Decimal(0)).sub(members[0].amount || 0).abs().lt("0.01");
      members.forEach((row, i) => { next[head + i] = { ...row, together: undefined, amount: known ? row.own : i ? undefined : row.amount, own: undefined }; });
    }
    change(next); setSelected(new Set());
  }
  function mergeRows() {
    const chosen = picks.map((index) => rows[index]), head = picks[0];
    const amount = chosen.filter((row) => !row.together).reduce((sum, row) => sum.add(row.amount || 0), new Decimal(0));
    const merged: Row = { ...chosen[0], itemId: undefined, description: chosen.map((row) => row.description.trim()).filter(Boolean).join(", ").slice(0, 1500), unit: "Set", qty: "1", own: undefined, ...(chosen[0].together ? {} : { amount: cents(amount) }) };
    let next = [...rows.slice(0, head), merged, ...rows.slice(picks.at(-1)! + 1)];
    if (chosen[0].together && amount.gt(0)) { const at = groupStart(head); next = next.map((row, i) => (i === at ? { ...row, amount: cents(new Decimal(row.amount || 0).add(amount)), own: undefined } : row)); }
    change(next); setSelected(new Set());
  }
  function remove(index: number) {
    const next = rows.map((row) => ({ ...row }));
    free(next, index); next.splice(index, 1); change(next);
  }
  function move(index: number, by: 1 | -1) {
    const next = rows.map((row) => ({ ...row })), to = index + by;
    [next[index], next[to]] = [next[to], next[index]];
    if (next[0].together) { next[0] = { ...next[0], together: undefined, amount: next[1].amount }; next[1] = { ...next[1], together: true, amount: undefined }; }
    change(next);
  }
  function add() {
    const row: Row = { id: nextId++, description: "", unit: "No", qty: "1", taxRate: "18" };
    change([...rows, row]);
    setTimeout(() => document.getElementById(`quotation-row-${row.id}`)?.focus(), 0);
  }
  async function run(label: string, task: () => Promise<void>) {
    setWorking(label); setError("");
    try { await task(); } catch (e) { setError(e instanceof Error ? e.message : "This did not work. Try again."); } finally { setWorking(""); }
  }
  function load(document: EditedDocument) {
    setRows(onScreen(document.rows)); setShowPrices(document.showPrices); setDiscount(document.discount ?? ""); setSolarShare(document.discountSolarShare);
    setFinalTotal(document.finalTotal); setTypedTotal(undefined); setSelected(new Set());
  }
  const fill = () => run("Loading the quotation rows…", async () => load(await seed()));
  function choose(next: Mode) {
    if (next === mode) return;
    if (next === "portal") {
      if ((value || rows.length || file.uploadId) && !window.confirm("Use the portal quotation? Your edited list or attached file is not used.")) return;
      if (value) return void run("Opening the portal quotation…", async () => { await onRemove(); setMode("portal"); });
    }
    setMode(next); setError("");
    if (next === "edited" && !rows.length) void fill();
  }
  function typeTotal() {
    const target = plain(typedTotal ?? "");
    setTypedTotal(undefined);
    if (!target || !totals || Number(target) === Number(totals.total)) return;
    try {
      if (!/^\d{1,12}(\.\d{1,2})?$/.test(target)) throw new Error("Enter the final total as a number.");
      setDiscount(discountForTotal(edited, separate, target)); setFinalTotal(cents(target)); setError("");
    } catch (e) { setError((e as Error).message); }
  }
  async function attach(chosen?: File) {
    if (!chosen) return;
    await run("Uploading the file…", async () => {
      if (chosen.type !== "application/pdf" && !/\.pdf$/i.test(chosen.name)) throw new Error("Attach a PDF. In Word or Excel use File, Save As, PDF. An Excel list can also be opened under Edit quotation.");
      if (chosen.size > 8388608) throw new Error("The file must be 8 MB or smaller.");
      const saved = await api<{ id: string; filename: string }>("/survey-uploads", { body: { filename: chosen.name, mime: "application/pdf", base64: await readFile(chosen) }, csrf: session.csrfToken });
      setPicked(chosen); setCheck(undefined); setFile((old) => ({ ...old, uploadId: saved.id, filename: saved.filename }));
    });
  }
  async function use() {
    if (!current) return;
    if (mode === "attached") {
      if (!file.uploadId) return setError("Attach the quotation file first.");
      if (!/^\d{1,12}(\.\d{1,2})?$/.test(file.total) || Number(file.total) <= 0) return setError("Enter the total payable written in the file.");
    }
    if (problem) return setError(problem);
    await run("Preparing the quotation…", async () => {
      await onUse(current);
      if (mode === "attached" && picked) setCheck(await totalInPdf(picked, file.total).catch(() => "no-text" as const));
    });
  }
  const amountText = (text?: string) => (text === undefined ? "" : text.replace(/\.00$/, "").replace(/\B(?=(\d{3})+(?!\d))/g, (m, _g, at, all: string) => (all.includes(".") && at > all.indexOf(".") ? m : ",")));

  return (
    <section className="pz-panel quotation-document" aria-label="Customer's quotation" onKeyDown={(e) => { if (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT") e.preventDefault(); /* Enter must not send the C&I form around it. */ }}>
      <h3>Customer's quotation</h3>
      <div className="pz-action-row quotation-document__modes" role="group" aria-label="Which quotation the customer gets">
        {([["portal", "Portal quotation"], ["edited", "Edit quotation"], ["attached", "Attach my file"]] as const).map(([key, label]) => (
          <Button key={key} aria-pressed={mode === key} disabled={locked} onClick={() => choose(key)}>{label}</Button>
        ))}
      </div>
      {error && <p role="alert" className="form-error">{error}</p>}
      {working && <Loader>{working}</Loader>}

      {mode === "edited" && rows.length > 0 && (
        <>
          <div className="pz-action-row quotation-document__tools">
            <Button disabled={locked || !adjacent} onClick={onePrice}>One price</Button>
            <Button disabled={locked || !canSeparate} onClick={separatePrices}>Separate prices</Button>
            <Button disabled={locked || !adjacent} onClick={mergeRows}>Merge rows</Button>
            <Button disabled={locked || rows.length >= 90} onClick={add}>Add row</Button>
            <input ref={excel} type="file" hidden accept=".xlsx" aria-label="Excel list" onChange={(e) => {
              const chosen = e.target.files?.[0]; e.target.value = "";
              if (chosen && (!pending || window.confirm("Replace the list with the rows of this Excel file?"))) void run("Reading the Excel file…", async () => { const list = await rowsFromExcel(chosen); change(onScreen(list)); setDiscount(""); setSolarShare(undefined); setSelected(new Set()); });
            }} />
            <UploadButton disabled={locked} onClick={() => excel.current?.click()}>Fill from Excel</UploadButton>
            <Button disabled={locked} onClick={() => { if (window.confirm("Start again from the portal's list? Your changes to the list are lost.")) void fill(); }}>Start again</Button>
          </div>
          <p className="quotation-document__hint">{picks.length > 1 && !adjacent ? "Select rows that are next to each other." : picks.length ? `${picks.length} selected` : "Select rows to club or separate them."}</p>
          <div className="pz-table-scroll">
            <table className="quotation-document__table">
              <thead><tr>
                <th><span className="sr-only">Select</span></th><th>SR#</th><th>Item ID and description</th><th>UOM</th><th className="numeric">Qty</th>
                {separate && <th>GST</th>}<th className="numeric">{separate ? "Price before GST" : "Price"}</th><th>Actions</th>
              </tr></thead>
              <tbody>{rows.map((row, index) => (
                <tr key={row.id} className={`${row.together ? "is-together" : ""} ${selected.has(row.id) ? "is-selected" : ""}`}>
                  <td><label className="quotation-document__pick"><input type="checkbox" aria-label={`Select row ${index + 1}`} checked={selected.has(row.id)} disabled={locked} onChange={(e) => { const next = new Set(selected); if (e.target.checked) next.add(row.id); else next.delete(row.id); setSelected(next); }} /></label></td>
                  <td>{index + 1}</td>
                  <td className="quotation-document__item"><ItemIdPicker label={`Row ${index + 1} Item ID`} value={row.itemId} catalogue={catalogue} disabled={locked} onPick={(item) => update(row.id, {
                    itemId: item.item_id,
                    description: (item.payload.commercialDescription || item.payload.technicalDescription || item.item_id).slice(0, 1500),
                    unit: (item.payload.unit || row.unit).slice(0, 20),
                  })} />
                    <textarea id={`quotation-row-${row.id}`} aria-label={`Row ${index + 1} description`} rows={2} maxLength={1500} disabled={locked} value={row.description} onChange={(e) => update(row.id, { description: e.target.value })} /></td>
                  <td><input aria-label={`Row ${index + 1} UOM`} maxLength={20} disabled={locked} value={row.unit} onChange={(e) => update(row.id, { unit: e.target.value })} /></td>
                  <td><input className="numeric" inputMode="decimal" aria-label={`Row ${index + 1} quantity`} disabled={locked} value={row.qty} onChange={(e) => { const next = plain(e.target.value); if (/^\d{0,8}(\.\d{0,4})?$/.test(next)) update(row.id, { qty: next }); }} /></td>
                  {separate && <td>{row.together ? "" : <select aria-label={`Row ${index + 1} GST`} disabled={locked} value={row.taxRate} onChange={(e) => update(row.id, { taxRate: e.target.value as Row["taxRate"] })}><option value="18">18%</option><option value="10">10%</option><option value="0">0%</option></select>}</td>}
                  <td>{row.together ? <span className="quotation-document__shared">With row {groupStart(index) + 1}</span>
                    : <input className="numeric" inputMode="decimal" aria-label={`Row ${index + 1} price`} disabled={locked} value={amountText(row.amount)} onChange={(e) => { const next = plain(e.target.value); if (/^\d{0,12}(\.\d{0,2})?$/.test(next)) update(row.id, { amount: next || undefined, own: undefined }); }} />}</td>
                  <td><span className="quotation-document__row-actions">
                    <Button aria-label={`Move row ${index + 1} up`} disabled={locked || index === 0} onClick={() => move(index, -1)}>↑</Button>
                    <Button aria-label={`Move row ${index + 1} down`} disabled={locked || index === rows.length - 1} onClick={() => move(index, 1)}>↓</Button>
                    <DeleteButton aria-label={`Delete row ${index + 1}`} disabled={locked || rows.length === 1} onClick={() => remove(index)} />
                  </span></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          <div className="quotation-document__totals">
            <label className="quotation-document__check"><input type="checkbox" checked={showPrices} disabled={locked} onChange={(e) => setShowPrices(e.target.checked)} /> Show the price of each row</label>
            <label>Discount (PKR)<input className="numeric" inputMode="decimal" disabled={locked} value={amountText(discount || undefined)} onChange={(e) => { const next = plain(e.target.value); if (/^\d{0,12}(\.\d{0,2})?$/.test(next)) { setDiscount(next); setFinalTotal(undefined); setTypedTotal(undefined); } }} /></label>
            <label>Final total (PKR)<input className="numeric" inputMode="decimal" disabled={locked || !totals} value={typedTotal ?? (totals ? money(totals.total) : "")} onChange={(e) => setTypedTotal(e.target.value)} onBlur={typeTotal} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); typeTotal(); } }} /></label>
            {totals && <dl>{totals.footer.map((line) => <div key={line.label}><dt>{line.label}</dt><dd>{money(line.amount)}</dd></div>)}</dl>}
          </div>
          {problem && <p role="status" className="pz-feedback pz-feedback--warning">{problem}</p>}
        </>
      )}

      {mode === "attached" && (
        <div className="pz-form-grid quotation-document__file">
          <label>Quotation file (PDF, up to 8 MB)
            <FileUpload type="file" accept="application/pdf,.pdf" disabled={locked} attachments={file.uploadId ? [{ id: file.uploadId, filename: file.filename }] : []}
              onRemoveAttachment={() => { setFile((old) => ({ ...old, uploadId: "", filename: "" })); setPicked(undefined); setCheck(undefined); }}
              onChange={(e) => { const chosen = e.target.files?.[0]; e.target.value = ""; void attach(chosen); }} />
          </label>
          <label>Total payable in the file, including GST (PKR)<input className="numeric" inputMode="decimal" disabled={locked} value={amountText(file.total || undefined)} onChange={(e) => { const next = plain(e.target.value); if (/^\d{0,12}(\.\d{0,2})?$/.test(next)) { setFile({ ...file, total: next }); setCheck(undefined); } }} /></label>
          {separate && <label>GST in the file (PKR), if it shows one<input className="numeric" inputMode="decimal" disabled={locked} value={amountText(file.gst || undefined)} onChange={(e) => { const next = plain(e.target.value); if (/^\d{0,12}(\.\d{0,2})?$/.test(next)) setFile({ ...file, gst: next }); }} /></label>}
        </div>
      )}
      {mode === "attached" && <TotalCheckNote check={check} />}
      {mode !== "portal" && (mode === "attached" || rows.length > 0) && (
        <div className="pz-action-row">
          <Button variant="primary" disabled={locked || !pending || !!problem} onClick={() => void use()}>Use this quotation</Button>
          <span role="status">{pending ? "Not used yet. The preview below still shows the earlier quotation." : "In use. The preview shows this quotation."}</span>
        </div>
      )}
    </section>
  );
}

export function TotalCheckNote({ check }: { check?: TotalCheck }) {
  if (check === "missing") return <p role="status" className="pz-feedback pz-feedback--warning">The typed total was not found in the PDF. Compare it with the file.</p>;
  if (check === "no-text") return <p role="status" className="pz-feedback pz-feedback--warning">This PDF is a scan, so its total cannot be checked by the portal. Compare it with the file.</p>;
  if (check === "found") return <p role="status">The typed total was found in the PDF.</p>;
  return null;
}
