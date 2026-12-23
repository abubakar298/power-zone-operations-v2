import {Loader} from '../ui/Loader.js';
import {BackStep} from '../components/BackStep.js';
import {FileUpload} from '../ui/FileUpload.js';
import { jobLabel } from "../components/job-label.js";
import { useUnsavedChanges } from "../hooks/useUnsavedChanges.js";
import { useEffect, useRef, useState } from "react";
import {usePageChoice} from '../navigation/page-steps.js';
import { api, type Session } from "../api.js";
import { Button } from "../ui/Button.js";
import { Field } from "../ui/Field.js";
import { money, decimalDisplay } from "../numbers.js";
import { Departments } from "./Departments.js";
import {
  reconcile,
  type ReportEntry,
  type InventoryLine,
} from "../../server/inventory/reconciliation.js";
import { confirmTransition,confirmRevision } from "../confirm.js";
import {DeleteButton} from '../ui/DeleteButton.js';
import {SearchInput} from '../ui/SearchInput.js';
const empty: ReportEntry = {
  start: "",
  end: "",
  panelCount: "",
  panelWattage: "",
  usage: {},
  remarks: "",
  expectedReturns: "",
  receivedReturns: "",
  extra: [],
};
const buckets = [
  "BOQs Received",
  "Stock & Procurement Actions",
  "Deliveries Due",
  "Dispatch Confirmation Pending",
  "Gate-In & Returns",
  "IRR Received",
];
export function InventoryWorkspace({
  session,
  accounts = false,
  receiveOnly = false,
  initialJobKey,
}: {
  session: Session;
  accounts?: boolean;
  receiveOnly?: boolean;
  initialJobKey?: string;
}) {
  const savePending=useRef(false);
  const [tab, setTab] = usePageChoice("inventoryTab", null,
      accounts ? "Receipts & Reconciliation" : "My Workspace",
      {guard:true,onBack:()=>{setJob(undefined);setLegacy(false);setError("");}},
    ),
    [bucket, setBucket] = usePageChoice("inventoryListBucket", null, ""),
    [search, setSearch] = useState(""),
    [overdue, setOverdue] = useState(false),
    [jobs, setJobs] = useState<any[]>([]),
    [records, setRecords] = useState<any[]>([]),
    [reports, setReports] = useState<any[]>([]),
    [job, setJob] = useState<any>(),
    [entry, setEntry] = useState<ReportEntry>(empty),
    [report, setReport] = useState<any>(),
    [detail, setDetail] = useState<any>(),
    [review, setReview] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [errorAction, setErrorAction] = useState(""),
    [returnReason, setReturnReason] = useState(""),
    [message, setMessage] = useState(""),
    [legacy, setLegacy] = useState(false),
    [legacyId, setLegacyId] = useState<string>(),
    [loaded, setLoaded] = useState(false),
    [savedEntry, setSavedEntry] = useState("");
  const dirty = !!job && JSON.stringify(entry) !== savedEntry;
  useUnsavedChanges(dirty);
  const ops = receiveOnly || session.user.role === "Operations",
    readOnly = accounts || report?.stage === "Sent to Accounts";
  async function load() {
    const data = await Promise.all([
      api<any>("/inventory-reconciliation/jobs"),
      api<any>("/inventory-reconciliation/reports"),
      ...(accounts || ops ? [] : [api<any>("/departments/Inventory")]),
    ]);
    setJobs(data[0].jobs);
    setReports(data[1].reports);
    setRecords(data[2]?.records ?? []);
    setLoaded(true);
  }
  useEffect(() => {
    void load().catch((e) => setError(e.message));
  }, []);
  const initialOpened=useRef(false);
  useEffect(()=>{if(loaded&&initialJobKey&&!initialOpened.current){initialOpened.current=true;void openJob(initialJobKey);}},[loaded,initialJobKey]);
  function cleanNavigate(next: string) {
    if (
      dirty &&
      !readOnly &&
      !window.confirm(
        "Leave this report? Save a draft first to retain your changes.",
      )
    )
      return;
    setTab(next);
    setJob(undefined);
    setLegacy(false);
    setError("");
    setMessage("");
  }
  async function openJob(key: string) {
    setBusy(true);
    setError("");
    setErrorAction("");
    try {
      const j = await api<any>(
        "/inventory-reconciliation/job?key=" + encodeURIComponent(key),
      );
      const saved = reports.find((r) => r.job_key === key);
      let e = structuredClone(empty),
        d: any;
      if (saved) {
        d = await api<any>("/inventory-reconciliation/reports/" + saved.id);
        e = d.versions[0].snapshot.entry;
      }
      setJob(d?.versions[0]?.snapshot ?? j);
      setEntry(e);
      setSavedEntry(JSON.stringify(e));
      setReport(saved);
      setDetail(d);
      setReview(accounts || saved?.stage === "Sent to Accounts");
      setLegacy(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function save(stage: string) {
    setErrorAction("save");
    if (!job || busy || savePending.current) return;
    const command={jobKey:job.key,version:report?.version??0,stage,entry:structuredClone(entry)};
    savePending.current=true;
    setBusy(true);
    try {
    if (
      stage === "Sent to Accounts" &&
      !(await confirmRevision(
        "Send reconciliation to Accounts",
        `${job.jobId}: the saved report becomes read-only. This does not approve invoice changes or close the job.`,
        "Send reconciliation to Accounts",
      ))
    )
      return;
    setError("");
      const result = await api<any>("/inventory-reconciliation/reports", {
        csrf: session.csrfToken,
        body: {
          ...command,
          requestKey: crypto.randomUUID(),
        },
      });
      setReport({
        id: result.reportId,
        version: result.version,
        stage,
        job_key: command.jobKey,
      });
      setDetail(
        await api<any>("/inventory-reconciliation/reports/" + result.reportId),
      );
      await load();
      setSavedEntry(JSON.stringify(command.entry));
      setMessage(
        stage === "Sent to Accounts"
          ? "Sent to Accounts. Invoice adjustments await review and approval."
          : "Report saved.",
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      savePending.current=false;
      setBusy(false);
    }
  }
  async function upload(file: File) {
    setErrorAction("attachment");
    if (file.size > 8 * 1024 * 1024) {
      setError("Attachment must be 8 MB or smaller.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const data = await new Promise<string>((resolve, reject) => {
        const f = new FileReader();
        f.onload = () => resolve(String(f.result).split(",")[1]);
        f.onerror = () => reject(new Error("Unable to read attachment."));
        f.readAsDataURL(file);
      });
      let targetReport = report;
      if (!targetReport) {
        const saved = await api<any>("/inventory-reconciliation/reports", {
          csrf: session.csrfToken,
          body: {
            jobKey: job.key,
            version: 0,
            stage: ops ? "IRR Received" : "Draft Reconciliation",
            entry,
            requestKey: crypto.randomUUID(),
          },
        });
        targetReport = {
          id: saved.reportId,
          version: saved.version,
          stage: ops ? "IRR Received" : "Draft Reconciliation",
          job_key: job.key,
        };
        setReport(targetReport);
        setSavedEntry(JSON.stringify(entry));
      }
      await api(
        "/inventory-reconciliation/reports/" + targetReport.id + "/files",
        {
          csrf: session.csrfToken,
          body: { filename: file.name, mediaType: file.type, base64: data },
        },
      );
      setDetail(
        await api<any>("/inventory-reconciliation/reports/" + targetReport.id),
      );
      await load();
      setMessage("Attachment saved.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function returnToInventory() {
    setErrorAction("return");
    setError("");
    if (!returnReason.trim()) {
      setError("Enter a correction reason.");
      return;
    }
    setBusy(true);
    try {
      await api("/accounts-workspace/return-report", {
        csrf: session.csrfToken,
        body: {
          id: report.id,
          version: report.version,
          notes: returnReason,
          requestKey: crypto.randomUUID(),
        },
      });
      await load();
      setJob(undefined);
      setMessage("Returned to Inventory for correction.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function update(key: keyof ReportEntry, value: any) {
    setEntry((old) => ({ ...old, [key]: value }));
    setMessage("");
  }
  const filteredJobs = jobs.filter((j) =>
    jobLabel(j)
      .toLowerCase()
      .includes(search.toLowerCase()),
  );
  const tasks = [
    ...records
      .filter((r) => r.stage !== "Dispatched")
      .map((r) => {
        const b =
          r.stage === "Received BOQs"
            ? "BOQs Received"
            : r.stage === "Preparing stock"
              ? "Stock & Procurement Actions"
              : "Deliveries Due";
        const due = r.snapshot.deliveryDate;
        return {
          ...r,
          kind: "boq",
          bucket: b,
          title: r.snapshot.siteName,
          jobId: r.snapshot.ipoNumber || r.number,
          due,
          overdue:
            !!due && new Date(due + "T23:59:59+05:00").getTime() < Date.now(),
          action: "Open BOQ",
        };
      }),
    ...reports
      .filter(
        (r) =>
          r.stage !== "Sent to Accounts" &&
          (r.stage !== "IRR Received" || r.has_files || r.has_bulk_source),
      )
      .map((r) => ({
        ...r,
        kind: "irr",
        bucket: "IRR Received",
        title: r.site_name,
        jobId: r.job_id,
        due: null,
        overdue: false,
        action:
          r.stage === "IRR Received"
            ? "Enter installation report"
            : "Continue reconciliation",
      })),
  ];
  const visible = tasks.filter(
    (t) =>
      (!bucket || t.bucket === bucket) &&
      (!overdue || t.overdue) &&
      `${t.title} ${t.jobId} ${t.number ?? ""}`
        .toLowerCase()
        .includes(search.toLowerCase()),
  );
  const reconciliation = job ? reconcile(job.lines, entry) : null;
  const attachmentLinks = detail?.files.map((f: any) => (
    <li key={f.id}>
      <a href={"/api/inventory-reconciliation/files/" + f.id}>{f.filename}</a>
    </li>
  ));
  if(initialJobKey&&!job)return <section>{error?<p role="alert">{error}</p>:<Loader>Opening the selected site reconciliation…</Loader>}</section>;
  return (
    <section className="pz-inventory">
      <div className="pz-action-row">
        {(accounts
          ? ["Receipts & Reconciliation"]
          : ops
            ? ["IRR Upload"]
            : [
                "My Workspace",
                "Stock & Warehouses",
                "Delivery Orders",
                "Receipts & Reconciliation",
              ]
        ).map((t) => (
          <Button
            key={t}
            variant={tab === t ? "secondary" : "neutral"}
            aria-pressed={tab === t}
            onClick={() => cleanNavigate(t)}
          >
            {t}
          </Button>
        ))}
      </div>
      <h2>
        {accounts
          ? "Installation reconciliations received"
          : ops
            ? "Operations installation report handoff"
            : tab}
      </h2>
      {error && !errorAction && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
      {!job && !accounts && !ops && ['Admin','Management'].includes(session.user.role) && tab==='Receipts & Reconciliation' && <div className="pz-panel"><p>Verified bulk IRRs · Given in bulk by Abu Bakar — 11 October 2026. Original source preserved; received and draft report versions only.</p><Button variant="secondary" loading={busy} onClick={async()=>{setBusy(true);setErrorAction('bulk');setError('');try{const r=await api<any>('/inventory-reconciliation/bulk-received',{csrf:session.csrfToken,body:{}});setMessage(`${r.reports.length} IRRs received and reconciliation reports prepared. None sent to Accounts.`);await load();}catch(e){setError((e as Error).message)}finally{setBusy(false)}}}>Receive and prepare 22 verified IRRs</Button> <Button variant="secondary" loading={busy} onClick={async()=>{setBusy(true);setErrorAction('bulk');setError('');try{const r=await api<any>('/inventory-reconciliation/bulk-confirm-equipment',{csrf:session.csrfToken,body:{}});setMessage(`${r.reports.length} IRRs have Abu Bakar's confirmed panel, inverter, battery, BMS and genset quantities. None sent to Accounts.`);await load();}catch(e){setError((e as Error).message)}finally{setBusy(false)}}}>Record Abu Bakar’s equipment and panel confirmation</Button>{errorAction==='bulk'&&error&&<p role="alert" className="form-error">{error}</p>}</div>}
      {message && <p role="status">{message}</p>}
      {!loaded && !error && <Loader>Loading Inventory records…</Loader>}
      {job ? (
        <article className="detail-panel pz-irr-report">
          {job.source.bulkIrr && <div className="pz-panel"><strong>{job.source.bulkIrr.reference}</strong><p><a href={job.source.bulkIrr.sourceUrl} target="_blank" rel="noreferrer">Original bulk IRR source</a> · Supplied by Abu Bakar; not a site-team submission.</p><details><summary>Review flags and unconfirmed items</summary><ul>{job.source.bulkIrr.flags.map((f:string)=><li key={f}>{f}</li>)}</ul><p>{job.source.bulkIrr.panelDetailsConfirmed?`Panel details confirmed by Abu Bakar: ${job.source.bulkIrr.panelConfirmation?.count??entry.panelCount} panels × ${job.source.bulkIrr.panelConfirmation?.wattsPerPanel??entry.panelWattage} W.`:'Panel count and individual panel wattage await IRR evidence;'} total installed watts are recorded from the verified summary. No invoice adjustment has been posted.</p></details><details><summary>Original received quantities</summary><div className="pz-table-scroll"><table><thead><tr><th>Original item / unit</th><th className="numeric">Used quantity</th></tr></thead><tbody>{job.source.bulkIrr.originalRows.map((r:any[],i:number)=><tr key={i}><td>{r[1]}</td><td className="numeric">{decimalDisplay(String(r[2]))}</td></tr>)}</tbody></table></div><p>Corrections supplied later by Abu Bakar are recorded separately above; original source quantities remain in history.</p></details></div>}
          <div className="section-heading">
            <div>
              <h3>
                {jobLabel(job)}
              </h3>
              <p>
                {job.source.configuration ?? job.source.kind} ·{" "}
                {report?.stage ?? "New installation report"}
              </p>
            </div>
            <BackStep disabled={busy} onBack={() => {
                if (
                  dirty &&
                  !readOnly &&
                  !confirmTransition(
                    "Back to workspace",
                    "Unsaved edits will be discarded.",
                  )
                )
                  return;
                setJob(undefined);
              }}/>
          </div>
          {review && reconciliation ? (
            <>
              <h3>Installation reconciliation report</h3>
              <p>
                {entry.start || "Start not entered"} →{" "}
                {entry.end || "Completion not entered"} ·{" "}
                {reconciliation.watts
                  ? decimalDisplay(reconciliation.watts, 0) + " W installed"
                  : "Installed wattage not entered"}
              </p>
              {reconciliation.sections.map((s) => (
                <section key={s.group}>
                  <h3>
                    {s.group === "watt"
                      ? "Per-watt billing adjustment"
                      : s.group === "cable"
                        ? "Cable reconciliation · MTRS"
                        : "Other materials"}
                  </h3>
                  <div className="table-scroll">
                    <table>
                      <thead>
                        <tr>
                          <th>Item</th>
                          <th>UOM</th>
                          <th>BOQ qty</th>
                          <th>Installed qty</th>
                          <th>Qty change</th>
                          <th>Rate without GST</th>
                          <th>Amount value</th>
                        </tr>
                      </thead>
                      <tbody>
                        {s.rows.map((l) => (
                          <tr key={l.key}>
                            <td>{l.description}</td>
                            <td className="pz-uom">{l.unit}</td>
                            <td className="pz-number">
                              {decimalDisplay(l.approved)}
                            </td>
                            <td className="pz-number">
                              {decimalDisplay(l.installed)}
                            </td>
                            <td className="pz-number">
                              {decimalDisplay(l.change)}
                            </td>
                            <td className="pz-number">
                              {money(l.sellingRate)}
                            </td>
                            <td className="pz-number">
                              {l.value === null && l.change === "0"
                                ? "0.00"
                                : money(l.value)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot>
                        <tr>
                          <th colSpan={6}>
                            {s.complete ? "" : "Known "}Net{" "}
                            {s.group === "cable"
                              ? "cable balance"
                              : "adjustment"}{" "}
                            excluding GST
                          </th>
                          <td className="pz-number">{money(s.net)}</td>
                        </tr>
                        {s.taxes.map((t) => (
                          <tr key={t.rate}>
                            <th colSpan={6}>GST @ {t.rate}%</th>
                            <td className="pz-number">{money(t.amount)}</td>
                          </tr>
                        ))}
                        <tr>
                          <th colSpan={6}>Balance including GST</th>
                          <td className="pz-number">{money(s.gross)}</td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                  {!s.complete && (
                    <p>
                      Usage or selling rates remain unconfirmed. Accounts must
                      resolve them before invoicing.
                    </p>
                  )}
                </section>
              ))}
              <h3>Grand net balance</h3>
              <div className="table-scroll">
                <table>
                  <tbody>
                    <tr>
                      <th>
                        {reconciliation.complete ? "" : "Known "}balance without
                        GST
                      </th>
                      <td className="pz-number">{money(reconciliation.net)}</td>
                    </tr>
                    <tr>
                      <th>GST adjustment</th>
                      <td className="pz-number">{money(reconciliation.gst)}</td>
                    </tr>
                    <tr>
                      <th>Balance with GST</th>
                      <td className="pz-number">
                        {money(reconciliation.gross)}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <p>
                {job.rateBasis} · {reconciliation.status}
              </p>
              <h3>Additional materials</h3>
              {entry.extra.length ? (
                entry.extra.map((e, i) => (
                  <p key={i}>
                    {e.description} · {e.used} {e.unit} · Accounts review
                    required
                  </p>
                ))
              ) : (
                <p>None entered.</p>
              )}
              <p>Remarks: {entry.remarks || "None entered"}</p>
              <p>Expected returns: {entry.expectedReturns || "None entered"}</p>
              <p>
                Physical receipt references:{" "}
                {entry.receivedReturns || "None entered"}
              </p>
              <ul>{attachmentLinks}</ul>
              {accounts && report?.stage === "Sent to Accounts" && (
                <div>
                  <Field id="irr-return" label="Inventory correction reason">
                    <textarea
                      id="irr-return"
                      value={returnReason}
                      onChange={(e) => setReturnReason(e.target.value)}
                    />
                  </Field>
                  <Button
                    variant="warning"
                    loading={busy}
                    onClick={() => void returnToInventory()}
                  >
                    Return to Inventory
                  </Button>
                  {error && errorAction === "return" && (
                    <p role="alert" className="form-error">
                      {error}
                    </p>
                  )}
                </div>
              )}
              <div className="pz-action-row">
                <Button
                  onClick={() => {
                    document.body.classList.add("pz-print-irr");
                    const cleanup = () => {
                      document.body.classList.remove("pz-print-irr");
                      window.removeEventListener("afterprint", cleanup);
                    };
                    window.addEventListener("afterprint", cleanup);
                    window.print();
                  }}
                >
                  Print reconciliation
                </Button>
                {!readOnly && (
                  <>
                    <Button onClick={() => setReview(false)}>Edit entry</Button>
                    <Button
                      variant="primary"
                      loading={busy}
                      onClick={() => void save("Sent to Accounts")}
                    >
                      Send to Accounts
                    </Button>
                  </>
                )}
              </div>
            </>
          ) : (
            <>
              <div className="pz-form-grid">
                <Field id="irr-start" label="Installation start">
                  <input
                    id="irr-start"
                    type="date"
                    value={entry.start}
                    onChange={(e) => update("start", e.target.value)}
                  />
                </Field>
                <Field id="irr-end" label="Installation completion">
                  <input
                    id="irr-end"
                    type="date"
                    value={entry.end}
                    onChange={(e) => update("end", e.target.value)}
                  />
                </Field>
                {job.lines.some((l: InventoryLine) => l.group === "watt") && (
                  <>
                    {job.source.bulkIrr && <Field id="irr-total-watts" label="Verified total installed watts"><input id="irr-total-watts" type="number" min="0" value={entry.installedWatts??''} onChange={e=>update('installedWatts',e.target.value)}/></Field>}
                    <Field id="irr-panels" label="Installed panel quantity">
                      <input
                        id="irr-panels"
                        type="number"
                        min="1"
                        step="1"
                        value={entry.panelCount}
                        onChange={(e) => update("panelCount", e.target.value)}
                      />
                    </Field>
                    <Field id="irr-watts" label="Watts per panel">
                      <input
                        id="irr-watts"
                        type="number"
                        min="1"
                        value={entry.panelWattage}
                        onChange={(e) => update("panelWattage", e.target.value)}
                      />
                    </Field>
                  </>
                )}
              </div>
              {(["cable", "material"] as const).map((group) => (
                <section key={group}>
                  <h3>
                    {group === "cable"
                      ? "Cable usage · MTRS"
                      : "Major BOQ materials"}
                  </h3>
                  <div className="table-scroll">
                    <table>
                      <thead>
                        <tr>
                          <th>Material / specification</th>
                          <th>UOM</th>
                          <th>BOQ quantity</th>
                          <th>Installed / used</th>
                        </tr>
                      </thead>
                      <tbody>
                        {job.lines
                          .filter((l: InventoryLine) => l.group === group)
                          .map((l: InventoryLine) => (
                            <tr key={l.key}>
                              <td>
                                {l.description}
                                <small>
                                  {l.brand} {l.specification}
                                </small>
                              </td>
                              <td className="pz-uom">{l.unit}</td>
                              <td className="pz-number">
                                {decimalDisplay(l.approved)}
                              </td>
                              <td>
                                <input
                                  aria-label={
                                    l.description + " installed quantity"
                                  }
                                  type="number"
                                  min="0"
                                  step="any"
                                  value={entry.usage[l.key] ?? ""}
                                  onChange={(e) =>
                                    update("usage", {
                                      ...entry.usage,
                                      [l.key]: e.target.value,
                                    })
                                  }
                                />
                              </td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              ))}
              <h3>Other materials</h3>
              {entry.extra.map((e, i) => (
                <div className="pz-form-grid" key={i}>
                  <input
                    aria-label="Additional material"
                    placeholder="Description"
                    value={e.description}
                    onChange={(v) =>
                      update(
                        "extra",
                        entry.extra.map((x, n) =>
                          n === i ? { ...x, description: v.target.value } : x,
                        ),
                      )
                    }
                  />
                  <input
                    aria-label="Additional material unit"
                    placeholder="UOM"
                    value={e.unit}
                    onChange={(v) =>
                      update(
                        "extra",
                        entry.extra.map((x, n) =>
                          n === i ? { ...x, unit: v.target.value } : x,
                        ),
                      )
                    }
                  />
                  <input
                    aria-label="Additional quantity"
                    type="number"
                    min="0"
                    value={e.used}
                    onChange={(v) =>
                      update(
                        "extra",
                        entry.extra.map((x, n) =>
                          n === i ? { ...x, used: v.target.value } : x,
                        ),
                      )
                    }
                  />
                  <DeleteButton label="Remove line"
                    onClick={() =>
                      update(
                        "extra",
                        entry.extra.filter((_, n) => n !== i),
                      )
                    }
                  />
                </div>
              ))}
              <Button
                onClick={() =>
                  update("extra", [
                    ...entry.extra,
                    { description: "", unit: "NOS", used: "" },
                  ])
                }
              >
                Add other material
              </Button>
              <div className="pz-form-grid">
                <Field id="irr-return" label="Expected returns">
                  <textarea
                    id="irr-return"
                    value={entry.expectedReturns}
                    onChange={(e) => update("expectedReturns", e.target.value)}
                  />
                </Field>
                <Field
                  id="irr-physical"
                  label="Physical return receipt references"
                  hint="This report does not post stock receipts."
                >
                  <textarea
                    id="irr-physical"
                    value={entry.receivedReturns}
                    onChange={(e) => update("receivedReturns", e.target.value)}
                  />
                </Field>
              </div>
              <Field id="irr-remarks" label="Remarks">
                <textarea
                  id="irr-remarks"
                  value={entry.remarks}
                  onChange={(e) => update("remarks", e.target.value)}
                />
              </Field>
              <Field
                id="irr-file"
                label="Installation report / evidence"
                hint="Attach the signed installation report. PDF, PNG or JPEG; 8 MB maximum. A draft is saved automatically when needed."
              >
                <FileUpload
                  id="irr-file"
                  type="file"
                  accept="application/pdf,image/png,image/jpeg"
                  disabled={busy}
                  onChange={(e) => {
                    if (e.target.files?.[0]) void upload(e.target.files[0]);
                    e.target.value = "";
                  }}
                />
              </Field>
              {error && errorAction === "attachment" && (
                <p role="alert" className="form-error">
                  {error}
                </p>
              )}
              <ul>{attachmentLinks}</ul>
              <p>
                AI Review will be added later. Enter and verify report
                quantities manually.
              </p>
              <div className="pz-action-row">
                <Button
                  loading={busy}
                  variant="secondary"
                  onClick={() =>
                    void save(ops ? "IRR Received" : "Draft Reconciliation")
                  }
                >
                  {ops ? "Upload to IRR Received" : "Save draft"}
                </Button>
                {!ops && (
                  <Button
                    variant="primary"
                    disabled={busy}
                    onClick={() => {
                      setError("");
                      setErrorAction("save");
                      try {
                        reconcile(job.lines, entry);
                        setReview(true);
                      } catch {
                        setError("Check the entered quantities.");
                      }
                    }}
                  >
                    Create reconciliation report
                  </Button>
                )}
              </div>
            </>
          )}
          {error && errorAction === "save" && (
            <p role="alert" className="form-error">
              {error}
            </p>
          )}
          {detail?.versions[0]?.snapshot.returnReason && (
            <p role="status">
              Accounts correction requested:{" "}
              {detail.versions[0].snapshot.returnReason}
            </p>
          )}
          {detail && (
            <details>
              <summary>Version history</summary>
              {detail.versions.map((v: any) => (
                <p key={v.id}>
                  V{v.version} · {v.stage} · {v.recorded_by} ·{" "}
                  {new Date(v.created_at).toLocaleString("en-PK", {
                    timeZone: "Asia/Karachi",
                  })}
                </p>
              ))}
            </details>
          )}
        </article>
      ) : (
        <>
          {!accounts && !ops && tab === "My Workspace" && (
            <>
              <div className="department-buckets">
                {buckets.map((b) => (
                  <Button
                    key={b}
                    aria-pressed={bucket === b}
                    onClick={() => setBucket(bucket === b ? "" : b)}
                  >
                    <span>{b}</span>
                    <strong>
                      {tasks.filter((t) => t.bucket === b).length}
                    </strong>
                  </Button>
                ))}
              </div>
              <div className="pz-action-row">
                <SearchInput type="text"
                  aria-label="Search Job ID or site"
                  placeholder="Job ID, site or document"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                <select
                  aria-label="Stage"
                  value={bucket}
                  onChange={(e) => setBucket(e.target.value)}
                >
                  <option value="">All stages</option>
                  {buckets.map((b) => (
                    <option key={b}>{b}</option>
                  ))}
                </select>
                <label>
                  <input
                    type="checkbox"
                    checked={overdue}
                    onChange={(e) => setOverdue(e.target.checked)}
                  />{" "}
                  Overdue deliveries only
                </label>
              </div>
              <h3>My Next Actions</h3>
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Job / Site</th>
                      <th>Stage</th>
                      <th>Delivery due</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map((t) => (
                      <tr key={t.id}>
                        <td>
                          {jobLabel(t)}
                        </td>
                        <td>{t.bucket}</td>
                        <td>
                          {t.overdue ? "Overdue · " : ""}
                          {t.due ?? "No due date set"}
                        </td>
                        <td>
                          <Button
                            variant="secondary"
                            onClick={() => {
                              if (t.kind === "irr") void openJob(t.job_key);
                              else {
                                setLegacyId(t.id);
                                setLegacy(true);
                              }
                            }}
                          >
                            {t.action}
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {!visible.length && <p>No matching pending tasks.</p>}
              <p className="pz-caption">
                Stock reservations, procurement requests, warehouse receipts and
                signed DO dispatch are not yet connected. No stock balances or
                dispatch counts are inferred.
              </p>
            </>
          )}
          {tab === "Stock & Warehouses" && (
            <section className="detail-panel">
              <h3>Stock & Warehouses</h3>
              <p>
                Warehouse opening balances and stock movements have not been
                entered. Physical, reserved and available balances will appear
                after the stock ledger milestone.
              </p>
              <p>Warehouse transfers remain separate from site deliveries.</p>
            </section>
          )}
          {tab === "Delivery Orders" && (
            <section className="detail-panel">
              <h3>BOQ preparation records</h3>
              <p>
                The existing preparation checkpoints remain below. They do not
                issue a DO or deduct physical stock.
              </p>
              <p>
                Signed gatekeeper evidence and warehouse-specific DO issuance
                will be connected in the dispatch milestone.
              </p>
              <Departments session={session} department="Inventory" />
            </section>
          )}
          {(tab === "Receipts & Reconciliation" || ops) && (
            <>
              <p>
                Installation Reconciliation ·{" "}
                {accounts
                  ? "Read submitted reports from Inventory."
                  : "Enter an IRR by Job ID or select a received report."}
              </p>
              {!accounts && (
                <>
                  <label htmlFor="irr-job-search">Search Job ID or site</label>
                  <SearchInput type="text"
                    id="irr-job-search"
                    placeholder="CHP-320 / Adda Jahan"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                  <div className="table-scroll">
                    <table>
                      <thead>
                        <tr>
                          <th>Job ID</th>
                          <th>Site</th>
                          <th>Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredJobs.slice(0, 50).map((j) => (
                          <tr key={j.key}>
                            <td>{jobLabel(j)}</td>
                            <td>{j.site_name}</td>
                            <td>
                              <Button
                                disabled={busy}
                                onClick={() => void openJob(j.key)}
                              >
                                Enter installation report
                              </Button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
              <div className="pz-action-row">
                {[
                  "IRR Received",
                  "Draft Reconciliation",
                  "Sent to Accounts",
                ].map((b) => (
                  <Button
                    key={b}
                    aria-pressed={bucket === b}
                    onClick={() => setBucket(bucket === b ? "" : b)}
                  >
                    {b} ·{" "}
                    {
                      reports.filter(
                        (r) =>
                          r.stage === b &&
                          (b !== "IRR Received" || r.has_files || r.has_bulk_source),
                      ).length
                    }
                  </Button>
                ))}
              </div>
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Job / Site</th>
                      <th>Stage</th>
                      <th>Cable adjustment excl. GST</th><th>Review</th><th>Received / saved</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {reports
                      .filter(
                        (r) =>
                          (!accounts || r.stage === "Sent to Accounts") &&
                          (!bucket || r.stage === bucket) &&
                          jobLabel(r)
                            .toLowerCase()
                            .includes(search.toLowerCase()),
                      )
                      .map((r) => (
                        <tr key={r.id}>
                          <td>
                            {jobLabel(r)}
                          </td>
                          <td>
                            {r.stage === "IRR Received" && !r.has_files && !r.has_bulk_source
                              ? "Awaiting attachment"
                              : r.stage}
                          </td>
                          <td className="numeric">{r.has_bulk_source ? money(r.cable_net??'0') : '—'}<br/><span className="pz-caption">{r.has_bulk_source?'Potential adjustment':''}</span></td><td>{r.has_bulk_source?<><strong>Review required</strong><br/><span className="pz-caption">{r.bulk_reference}<br/>Invoice differences remain under review</span></>:'—'}</td>
                          <td>
                            {new Date(r.created_at).toLocaleString("en-PK", {
                              timeZone: "Asia/Karachi",
                            })}
                          </td>
                          <td>
                            <Button onClick={() => void openJob(r.job_key)}>
                              Open report
                            </Button>
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
              {!reports.length && <p>No installation reports received yet.</p>}
              <p>
                Purchase Gate-In and physical Site Returns will be added with
                the stock ledger.
              </p>
            </>
          )}
          {legacy && (
            <Departments
              session={session}
              department="Inventory"
              initialRecordId={legacyId}
            />
          )}
        </>
      )}
    </section>
  );
}
