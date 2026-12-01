import {PagedSelect} from '../ui/PagedSelect.js';
import {recentFirst} from '../../shared/recent-records.js';
import {PagedTableBody} from '../ui/PagedTableBody.js';
import {QuotationApproval} from "../components/QuotationApproval.js";
import {Button} from "../ui/Button.js";
import { ExternalApproval } from "../components/ExternalApproval.js";
import { QuotationDispatch } from "../components/QuotationDispatch.js";
import { SharePdf } from "../components/SharePdf.js";
import { DocumentPreview } from "../components/DocumentPreview.js";
import { CniFinancialReview } from "../components/CniFinancialReview.js";
import { NewCustomer } from "../components/NewCustomer.js";
import {
  confirmLeaveWorkspace,
  useUnsavedChanges,
} from "../hooks/useUnsavedChanges.js";
import { useEffect, useRef, useState } from "react";
import { showActionDone } from "../action-feedback.js";
import { ActionDonePanel } from "../components/ActionDonePanel.js";
import { api, type Session } from "../api.js";
import { confirmTransition } from "../confirm.js";
import { money } from "../numbers.js";
import { priceCni, cniPolicy } from "../../server/commercial/cni-policy.js";
import { displayDate } from "../../server/display/dates.js";
export function CniProposals({
  session,
  masters: initialMasters,
  onBack,
  onLogout,
  initialProposalId,
  initialContext,
  reviewOnly = false,
  followupPreview = false,
  startRevision = false,
}: {
  reviewOnly?: boolean;
  followupPreview?: boolean;
  startRevision?: boolean;
  initialProposalId?: string;
  initialContext?: any;
  session: Session;
  masters: any;
  onBack: () => void;
  onLogout: () => void;
}) {
  const [masters, setMasters] = useState(initialMasters),
    [addingCustomer, setAddingCustomer] = useState(false),
    [dirty, setDirty] = useState(false);
  useUnsavedChanges(dirty);
  const [rows, setRows] = useState<any[]>([]),
    [detail, setDetail] = useState<any>(),
    [search, setSearch] = useState("");
  const [customerId, setCustomerId] = useState(
      String(initialContext?.customerId ?? ""),
    ),
    [siteName, setSiteName] = useState(initialContext?.siteName ?? ""),
    [siteCode, setSiteCode] = useState(initialContext?.siteCode ?? ""),
    [quantity, setQuantity] = useState("1"),
    [presentation, setPresentation] = useState<"Inclusive" | "Separate">(
      "Inclusive",
    ),
    [discount, setDiscount] = useState("0");
  const [saleType,setSaleType]=useState<"Tax Deal"|"Cash Deal">("Tax Deal"),[cashGstTreatment,setCashGstTreatment]=useState<"Included in selling price"|"No GST added">("No GST added");
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [remarks, setRemarks] = useState("");
  const [editing, setEditing] = useState<{ id: string; version: number }>();
  const [editingReview, setEditingReview] = useState(false);
  const [recordingApproval,setRecordingApproval]=useState(false);
  const [saved, setSaved] = useState<{ number: string; message: string }>();
  const saveKey = useRef<string|undefined>(undefined);
  // From a reviewed survey the customer and site code are the survey's own and cannot change.
  const fromSurveyLocked = !editing && !!initialContext?.workflowRecordId;
  const management = ["Admin", "Management"].includes(session.user.role);
  const load = async () => setRows((await api<any>("/cni")).proposals);
  useEffect(() => {
    load().catch((e) => setError(e.message));
  }, []);
  let preview: ReturnType<typeof priceCni> | undefined;
  try {
    preview = priceCni({
      saleType,cashGstTreatment,
      quantity: Number(quantity),
      discount: discount || "0",
      presentation,
      taxRate: cniPolicy.taxRate,
    });
  } catch {}
  function editReview(proposal: any) {
    const version = proposal.versions[0];
    const snapshot = version.snapshot;
    setEditingReview(true);
    setSaved(undefined);
    setEditing({ id: proposal.id, version: version.version });
    setCustomerId(String(snapshot.customer.id));
    setSearch(snapshot.customer.name);
    setSiteName(snapshot.siteName);
    setSiteCode(snapshot.siteCode ?? "");
    setQuantity(String(snapshot.pricing.quantity));
    setSaleType(snapshot.pricing.saleType ?? "Tax Deal");
    setCashGstTreatment(snapshot.pricing.cashGstTreatment ?? "No GST added");
    setPresentation(snapshot.pricing.presentation);
    setDiscount(proposal.actions.filter((a: any) => a.version_id === version.id).at(-1)?.instructions?.recommendedDiscount ?? snapshot.pricing.discount);
    setNotice("Original values loaded. Saving creates a new version for approval.");
  }
  const open = async (id: string) => {
    setBusy(true);
    try {
      const proposal = await api<any>(`/cni/${id}`);
      setDetail(proposal);
      if (startRevision && proposal.versions.length) editReview(proposal);
      setError("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (initialProposalId) void open(initialProposalId);
  }, [initialProposalId, startRevision]);
  const reset = () => {
    if (!confirmLeaveWorkspace()) return;
    setDirty(false);
    setEditing(undefined);
    setCustomerId("");
    setSearch("");
    setSiteName("");
    setSiteCode("");
    setQuantity("1");
    setDiscount("0");
    setDetail(undefined);
    setSaved(undefined);
  };
  const current = detail?.versions[0];
  const action =
    current &&
    detail.actions.filter((a: any) => a.version_id === current.id).at(-1)
      ?.action;
  async function review(value: "Approved" | "Revision requested") {
    if (
      !current ||
      !confirmTransition(
        value,
        "This decision applies to the displayed C&I proposal version.",
      )
    )
      return;
    setBusy(true);
    setError("");
    try {
      await api(`/cni/${detail.id}/review`, {
        csrf: session.csrfToken,
        body: { versionId: current.id, action: value, remarks },
      });
      await load();
      setDetail(await api(`/cni/${detail.id}`));
      setNotice(value);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const revisionForm = (<form
          className="survey-form"
          onChange={() => setDirty(true)}
          onSubmit={async (e) => {
            e.preventDefault();
            if (busy || !preview || !customerId) return;
            if (
              !confirmTransition(
                "Send quotation for approval",
                editing
                  ? `This creates revision V${editing.version + 1} of the quotation. The current version stays in the history.`
                  : "This proposal remains a draft until Management approves it.",
              )
            )
              return;
            setBusy(true);
            setError("");
            // One key per attempt: a double click or a retry after a slow connection returns the same saved version.
            saveKey.current ||= crypto.randomUUID();
            const fromSurvey = !editing && initialContext?.workflowRecordId;
            try {
              const saved = await api<any>("/cni", {
                csrf: session.csrfToken,
                body: {
                  requestKey: saveKey.current,
                  ...(fromSurvey ? { workflowRecordId: initialContext.workflowRecordId } : {}),
                  customerId: Number(customerId),
                  siteName,
                  siteCode,
                  saleType,cashGstTreatment,
      quantity: Number(quantity),
                  presentation,
                  discount: discount || "0",
                  ...(editing
                    ? {
                        proposalId: editing.id,
                        expectedVersion: editing.version,
                      }
                    : {}),
                },
              });
              saveKey.current = undefined;
              setDirty(false);
              // Close the form: pressing the button again must not quietly make another revision.
              setEditing(undefined);
              setEditingReview(false);
              const message = `${saved.number} saved and sent to Management for approval.${fromSurvey ? " The survey has left Design Review." : ""}`;
              setSaved({ number: saved.number, message });
              setNotice("");
              showActionDone(message);
              window.scrollTo?.({ top: 0, behavior: "smooth" });
              await load().catch(() => undefined);
              setDetail(await api(`/cni/${saved.id}`).catch(() => undefined));
            } catch (e) {
              setError((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <fieldset>
            <legend>
              {editing
                ? `Revise C&I proposal · V${editing.version}`
                : "New C&I proposal"}
            </legend>
            <div className="survey-grid">
              <label>
                Customer search
                <input
                  value={search}
                  disabled={!!editing || busy || fromSurveyLocked}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setCustomerId("");
                  }}
                  placeholder="Search customer name or phone"
                />
                <button
                  type="button"
                  disabled={busy || (!!editing && !!current?.snapshot.siteCode)}
                  onClick={() => setAddingCustomer(true)}
                >
                  Add customer
                </button>
                {!customerId && search && (
                  <PagedSelect
                    aria-label="Select matching customer"
                    value=""
                    onChange={(e) => {
                      setCustomerId(e.target.value);
                      setSearch(
                        masters.customers.find(
                          (c: any) => String(c.id) === e.target.value,
                        )?.name || "",
                      );
                    }}
                  >
                    <option value="">Select customer</option>
                    {masters.customers
                      .filter(
                        (c: any) =>
                          c.status === "Active" &&
                          `${c.name} ${c.phone}`
                            .toLowerCase()
                            .includes(search.toLowerCase()),
                      )
                      
                      .map((c: any) => (
                        <option key={c.id} value={c.id}>
                          {c.name} · {c.phone}
                        </option>
                      ))}
                  </PagedSelect>
                )}
                {customerId && (
                  <small>
                    Selected:{" "}
                    {
                      masters.customers.find(
                        (c: any) => String(c.id) === customerId,
                      )?.name
                    }
                  </small>
                )}
              </label>
              <label>
                Site / Project name
                <input
                  required
                  maxLength={200}
                  value={siteName}
                  onChange={(e) => setSiteName(e.target.value)}
                  disabled={busy}
                />
              </label>
              <label>
                Site code
                <input
                  required
                  maxLength={40}
                  pattern="[A-Za-z0-9_-]+"
                  value={siteCode}
                  onChange={(e) => setSiteCode(e.target.value)}
                  disabled={busy || fromSurveyLocked || (!!editing && !!current?.snapshot.siteCode)}
                />
              </label>
              <label>
                Cabinet quantity
                <input
                  type="number"
                  min="1"
                  max="1000"
                  step="1"
                  required
                  value={quantity}
                  onChange={(e) => setQuantity(e.target.value)}
                  disabled={busy}
                />
                <small>
                  {Number(quantity) * 125} kW PCS / {Number(quantity) * 261} kWh
                  storage
                </small>
              </label>
              <label>Quotation type<select value={saleType} onChange={e=>setSaleType(e.target.value as any)}><option>Tax Deal</option><option>Cash Deal</option></select></label>
              {saleType === "Cash Deal" && <label>Cash GST treatment<select value={cashGstTreatment} onChange={e=>setCashGstTreatment(e.target.value as any)}><option>No GST added</option><option>Included in selling price</option></select></label>}
              <label>
                Tax presentation
                <select
                  value={presentation}
                  onChange={(e) => setPresentation(e.target.value as any)}
                  disabled={busy}
                >
                  <option value="Inclusive">Consolidated final price</option>
                  <option value="Separate">Separate GST breakdown (18%)</option>
                </select>
                <small>The final payable stays the same in both formats.</small>
              </label>
              <label>
                Proposed special discount amount (PKR)
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={discount}
                  onChange={(e) => setDiscount(e.target.value)}
                  disabled={busy}
                />
                <small>
                  Any discount needs Management approval. Minimum final price:
                  PKR 15,500,000 per cabinet.
                </small>
              </label>
            </div>
          </fieldset>
          {preview ? (
            <div className="summary-grid">
              <div className="summary-card">
                Offer before discounts
                <strong>PKR {money(preview.displayedOffer)}</strong>
              </div>
              <div className="summary-card">
                Management-approved discount
                <strong>PKR {money(preview.standardDiscount)}</strong>
              </div>
              {presentation === "Separate" && (
                <>
                  <div className="summary-card">
                    Before GST<strong>PKR {money(preview.beforeTax)}</strong>
                  </div>
                  <div className="summary-card">
                    GST 18%<strong>PKR {money(preview.tax)}</strong>
                  </div>
                </>
              )}
              <div className="summary-card">
                Final payable<strong>PKR {money(preview.payable)}</strong>
              </div>
            </div>
          ) : (
            <p role="alert">
              Enter valid quantity and discount. The minimum price cannot be
              breached.
            </p>
          )}
          <div className="survey-actions">
            <button type="button" onClick={reset} disabled={busy}>
              New proposal
            </button>
            <button
              className="primary"
              disabled={busy || !customerId || !preview}
            >
              {busy ? "Saving…" : "Save & send for approval"}
            </button>
          </div>
        </form>);
  if(reviewOnly && session.user.role === "Coordinator") return <section className="pz-stack">
    <button onClick={()=>{if(confirmLeaveWorkspace())onBack();}}>{followupPreview?"Back to Customer Follow-up":"Back to Management Review"}</button>
    {error&&<p className="form-error" role="alert">{error}</p>}
    {saved&&<ActionDonePanel message={saved.message}/>}
    {!current&&<p role="status">Loading quotation…</p>}
    {current&&<>
      <section className="pz-panel"><h2>Quotation Summary</h2><div className="pz-form-grid"><div><strong>{current.number}</strong><p>{current.snapshot.customer.name} · {current.snapshot.siteName}</p></div><div><p>{action??'Approval requested'} · Version {current.version}</p><p>{displayDate(current.created_at)}</p></div></div>
      <details><summary>Quotation History</summary><div className="pz-table-scroll"><table><thead><tr><th>Document</th><th>Date</th></tr></thead><tbody>{detail.versions.map((v:any)=><tr key={v.id}><td>{v.number}</td><td>{displayDate(v.created_at)}</td></tr>)}</tbody></table></div>{detail.actions.map((a:any)=><p key={a.id}>{a.action} · {displayDate(a.created_at)}{a.remarks?` · ${a.remarks}`:''}</p>)}</details></section>
      {management&&<CniFinancialReview id={detail.id} versionId={current.id} session={session} pending={action==='Approval requested'} onChanged={async()=>{await load();setDetail(await api(`/cni/${detail.id}`));}}/>}
      <section className="pz-panel"><DocumentPreview title={action==='Approved'?'Approved Quotation Preview':'Submitted Quotation Preview'} url={`/api/cni/${detail.id}/versions/${current.id}/proposal.pdf`}/>
      <div className="pz-action-row">{!followupPreview&&action==='Approval requested'&&<Button variant="success" onClick={()=>setRecordingApproval(v=>!v)} aria-expanded={recordingApproval}>Record Approval</Button>}<a className="button" href={`/api/cni/${detail.id}/versions/${current.id}/proposal.pdf`} download>Download PDF for Sharing</a>{!followupPreview&&<button disabled={busy} aria-expanded={editingReview} onClick={()=>editReview(detail)}>Revise Quotation</button>}</div></section>
      {!followupPreview&&action==='Approved'&&<QuotationDispatch key={current.id} session={session} cniVersionId={current.id}/>}
      {!followupPreview&&recordingApproval&&action==='Approval requested'&&<QuotationApproval session={session} cniId={detail.id} onApproved={async()=>{window.dispatchEvent(new CustomEvent('pz:workflow-completed',{detail:{message:'Approval recorded — moved to Ready to Send.'}}));onBack();}}/>}
      {(!followupPreview||startRevision)&&editingReview&&<section className="pz-panel"><h2>Revision Settings</h2>{notice&&<p role="status">{notice}</p>}{revisionForm}</section>}
    </>}
  </section>;
  return (
    <section className="boq-section commercial-section">
      <div className="section-heading">
        <h2>{reviewOnly ? "C&I quotation review" : "C&I BESS proposals"}</h2>
        <button
          onClick={() => {
            if (confirmLeaveWorkspace()) onBack();
          }}
          disabled={busy}
        >
          {reviewOnly ? "Back to dashboard" : "Back to Solar Hybrid BOQ"}
        </button>
      </div>
      {addingCustomer && (
        <NewCustomer
          session={session}
          onLogout={onLogout}
          onClose={() => setAddingCustomer(false)}
          onCreated={async (id) => {
            const updated = await api<any>("/masters");
            setMasters(updated);
            setCustomerId(String(id));
            setSearch(
              updated.customers.find((c: any) => String(c.id) === String(id))
                ?.name || "",
            );
            setDirty(true);
          }}
        />
      )}
      {dirty && <p role="status">Unsaved C&I proposal changes</p>}
      <p>
        Standard final price: PKR 17,250,000 per cabinet. No separate costing
        approval is required. Every quotation is sent to Management for
        approval.
      </p>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {saved && !editing ? (
        <ActionDonePanel message={saved.message} hint="It is listed under Management Review until approved.">
          {!reviewOnly && <Button variant="neutral" onClick={() => setSaved(undefined)}>Start another C&amp;I proposal</Button>}
        </ActionDonePanel>
      ) : (
        (!reviewOnly || editingReview) && revisionForm
      )}
      {!reviewOnly && (
        <>
          <h3>Saved C&amp;I proposals</h3>
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Reference</th>
                  <th>Customer / Site</th>
                  <th>Quantity</th>
                  <th>Payable</th>
                  <th>Status</th>
                  <th>Action</th>
                </tr>
              </thead>
              <PagedTableBody label="sites and documents">
                {recentFirst(rows).map((r) => (
                  <tr key={r.id}>
                    <td>
                      {r.number}
                      <small>{displayDate(r.created_at)}</small>
                    </td>
                    <td>
                      {r.snapshot.customer.name}
                      <br />
                      {r.snapshot.siteName}
                    </td>
                    <td>{r.snapshot.pricing.quantity}</td>
                    <td>{money(r.snapshot.pricing.payable)}</td>
                    <td>{r.action || "Approval requested"}</td>
                    <td>
                      <button disabled={busy} onClick={() => open(r.id)}>
                        Open
                      </button>
                    </td>
                  </tr>
                ))}
              </PagedTableBody>
            </table>
          </div>
        </>
      )}
      {current && (
        <section className="detail-panel">
          <h3>{current.number}</h3>
          <p>
            {current.snapshot.customer.name} · {current.snapshot.siteName}
          </p>
          <a
            href={`/api/cni/${detail.id}/versions/${current.id}/proposal.pdf`}
            target="_blank"
            rel="noopener"
          >
            Open proposal PDF{action !== "Approved" ? " (draft)" : ""}
          </a>
          {action === "Approval requested" &&
            session.user.role === "Coordinator" && (
              <ExternalApproval
                key={current.id}
                preauthorized
                session={session}
                endpoint={`/cni/${detail.id}/versions/${current.id}/external-approval`}
                onApproved={async () => {
                  await load();
                  setDetail(await api(`/cni/${detail.id}`));
                }}
              />
            )}
          {action === "Approved" && (
            <QuotationDispatch key={current.id} session={session} cniVersionId={current.id} />
          )}
          <SharePdf
            url={`/api/cni/${detail.id}/versions/${current.id}/proposal.pdf`}
            filename={`${current.number}.pdf`}
          />
          <button
            disabled={busy}
            onClick={() => {
              setEditingReview(true);
              const s = current.snapshot;
              setEditing({ id: detail.id, version: current.version });
              setCustomerId(String(s.customer.id));
              setSearch(s.customer.name);
              setSiteName(s.siteName);
              setSiteCode(s.siteCode ?? "");
              setQuantity(String(s.pricing.quantity));
              setSaleType(s.pricing.saleType ?? "Tax Deal");setCashGstTreatment(s.pricing.cashGstTreatment ?? "No GST added");
              setPresentation(s.pricing.presentation);
              setDiscount(
                detail.actions
                  .filter((a: any) => a.version_id === current.id)
                  .at(-1)?.instructions?.recommendedDiscount ??
                  s.pricing.discount,
              );
              setNotice(
                "Original values loaded above. Saving creates a new immutable version.",
              );
              window.scrollTo({ top: 0, behavior: "smooth" });
            }}
          >
            Create revision
          </button>
          {management && (
            <CniFinancialReview
              id={detail.id}
              versionId={current.id}
              session={session}
              pending={action === "Approval requested"}
              onChanged={async () => {
                await load();
                setDetail(await api(`/cni/${detail.id}`));
              }}
            />
          )}
          {management && action === "Approval requested" && (
            <div className="revision-request-form">
              <p>
                Approval uses the saved quotation price. Send any adjusted price
                for revision first.
              </p>
              <label>
                Review remarks
                <textarea
                  value={remarks}
                  maxLength={2000}
                  onChange={(e) => setRemarks(e.target.value)}
                />
              </label>
              <button disabled={busy} onClick={() => review("Approved")}>
                Approve quotation
              </button>
              <button
                disabled={busy || !remarks.trim()}
                onClick={() => review("Revision requested")}
              >
                Request revision
              </button>
            </div>
          )}
          {reviewOnly && (
            <DocumentPreview
              title={`C&I quotation · ${current.number}`}
              url={`/api/cni/${detail.id}/versions/${current.id}/proposal.pdf`}
            />
          )}
          {detail.externalApprovals?.map((a: any) => (
            <section key={a.id}>
              <h4>Management instruction evidence</h4>
              <p>
                {a.evidence.approver} · {a.evidence.comments}
              </p>
              {a.files.map((f: any) => (
                <a
                  key={f.id}
                  href={`/api/boqs/uploads/${f.id}`}
                  target="_blank"
                  rel="noopener"
                >
                  {f.filename}
                </a>
              ))}
            </section>
          ))}
          <h4>Document history</h4>
          <ul>
            {detail.versions.map((v: any) => (
              <li key={v.id}>
                {v.number} · {displayDate(v.created_at)} ·{" "}
                <a
                  href={`/api/cni/${detail.id}/versions/${v.id}/proposal.pdf`}
                  target="_blank"
                  rel="noopener"
                >
                  PDF
                </a>
              </li>
            ))}
          </ul>
          <ul>
            {detail.actions.map((a: any) => (
              <li key={a.id}>
                {a.action} · {displayDate(a.created_at)}{" "}
                {a.remarks && `— ${a.remarks}`}{" "}
                {a.instructions?.recommendedDiscount !== undefined &&
                  `· Requested discount PKR ${money(a.instructions.recommendedDiscount)}`}
              </li>
            ))}
          </ul>
        </section>
      )}
    </section>
  );
}
