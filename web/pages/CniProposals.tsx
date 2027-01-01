import {Loader} from '../ui/Loader.js';
import {BackStep} from '../components/BackStep.js';
import {PagedSelect} from '../ui/PagedSelect.js';
import {recentFirst} from '../../shared/recent-records.js';
import {PagedTableBody} from '../ui/PagedTableBody.js';
import {QuotationApproval} from "../components/QuotationApproval.js";
import {Button} from "../ui/Button.js";
import { ExternalApproval } from "../components/ExternalApproval.js";
import { QuotationDispatch } from "../components/QuotationDispatch.js";
import { SharePdf } from "../components/SharePdf.js";
import { DocumentPreview } from "../components/DocumentPreview.js";
import { departmentFetch } from "../department-view.js";
import { CniFinancialReview } from "../components/CniFinancialReview.js";
import { NewCustomer } from "../components/NewCustomer.js";
import { AdditionalItemIdField, AdditionalItemIdList, catalogueFill, useCatalogueEntries } from "../components/AdditionalItemIdField.js";
import {
  confirmLeaveWorkspace,
  useUnsavedChanges,
} from "../hooks/useUnsavedChanges.js";
import { Decimal } from "decimal.js";
import { useEffect, useRef, useState } from "react";
import { showActionDone } from "../action-feedback.js";
import { ActionDonePanel } from "../components/ActionDonePanel.js";
import { api, type Session } from "../api.js";
import { confirmTransition } from "../confirm.js";
import { money } from "../numbers.js";
import { priceCni, cniPolicy, CNI_BELOW_MINIMUM_MESSAGE } from "../../server/commercial/cni-policy.js";
import { priceCniAdditional, cniDocumentPrice, cniTotals, cniExtras, type CniAdditionalInput } from "../../server/commercial/cni-additional.js";
import { documentTotals, type CustomerDocumentInput, type EditedDocument } from "../../server/commercial/customer-document.js";
import { QuotationDocumentEditor } from "../components/QuotationDocumentEditor.js";
import { CustomerDocumentReview } from "../components/CustomerDocumentReview.js";
import { displayDate } from "../../server/display/dates.js";
import {DeleteButton} from '../ui/DeleteButton.js';
/** A version saved with the removed "Management-approved discount" tick box: tell the coordinator to type it in. */
function managementDiscountNote(pricing: any) {
  return pricing?.addManagementDiscount === true
    ? ` This version also had the Management-approved discount (PKR ${money(cniPolicy.managementDiscountPerUnit)} per cabinet). That option is no longer on this form: add it to the special discount amount if it still applies.`
    : "";
}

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
  const catalogue = useCatalogueEntries(masters);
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
  // Additional costing items on top of the cabinet price (owner request, 15 December 2026; several from 16 December 2026).
  const [extras, setExtras] = useState<CniAdditionalInput[]>([]);
  const loadExtra = (s: any) => setExtras(cniExtras<any>(s).map((x: any) => ({ itemId: x.itemId ?? "", description: x.description, specification: x.specification ?? "", qty: x.qty, unit: x.unit, unitPrice: x.unitPrice, taxRate: x.taxRate })));
  const newExtra = (): CniAdditionalInput => ({ itemId: "", description: "Additional item", specification: "", qty: "1", unit: "LS", unitPrice: "0", taxRate: "18" });
  const changeExtra = (index: number, change: Partial<CniAdditionalInput>) => { setExtras((list) => list.map((x, i) => (i === index ? { ...x, ...change } : x))); setDirty(true); };
  // The unsaved quotation PDF, shown before it is sent to Management (owner request, 16 December 2026).
  const [draftPdf, setDraftPdf] = useState<Blob>();
  const [previewing, setPreviewing] = useState(false);
  const [includeDiscount, setIncludeDiscount] = useState(false);
  // An edited or attached customer quotation (31 December 2026): the cabinet price follows its total.
  const [paper, setPaper] = useState<CustomerDocumentInput>();
  const [paperPending, setPaperPending] = useState(false), [paperKey, setPaperKey] = useState(0);
  const loadPaper = (document?: CustomerDocumentInput) => { setPaper(document); setPaperPending(false); setPaperKey((key) => key + 1); };
  // CNI-4 (17 December 2026): the breakup choice. The "Management-approved discount" tick box was removed from this
  // form (owner request, 17 December 2026): the coordinator types that amount into the special discount instead.
  // Versions saved with it keep it; the server still reads it.
  const [breakup, setBreakup] = useState<"No Breakup" | "Full Breakup">("No Breakup");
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
  // An open survey request of the same site is linked when the quotation is saved (31 December 2026).
  const [openSurvey, setOpenSurvey] = useState<{ requestedAt: string; finished: boolean; problem: string | null } | null>(null);
  useEffect(() => {
    setOpenSurvey(null);
    if (editing || fromSurveyLocked || !customerId || !siteCode.trim()) return;
    let live = true;
    const timer = setTimeout(() => {
      api<any>(`/cni/open-survey?${new URLSearchParams({ customerId, siteCode: siteCode.trim(), ...(siteName.trim() ? { siteName: siteName.trim() } : {}) })}`)
        .then((found) => { if (live) setOpenSurvey(found.survey); })
        .catch(() => undefined); // Saving checks it again.
    }, 400);
    return () => { live = false; clearTimeout(timer); };
  }, [editing, fromSurveyLocked, customerId, siteCode, siteName]);
  const management = ["Admin", "Management"].includes(session.user.role);
  const load = async () => setRows((await api<any>("/cni")).proposals);
  useEffect(() => {
    load().catch((e) => setError(e.message));
  }, []);
  let preview: ReturnType<typeof priceCni> | undefined, previewError = "";
  try {
    preview = priceCni({
      saleType,cashGstTreatment,
      quantity: Number(quantity),
      discount: discount || "0",
      presentation,
      includeDiscountInSellingPrice: includeDiscount || undefined,
      breakup,
      taxRate: cniPolicy.taxRate,
    });
  } catch (e) { previewError = (e as Error).message; }
  const sentExtras = extras.map((x) => ({ ...x, itemId: x.itemId?.trim() || undefined }));
  let extraPreviews: ReturnType<typeof priceCniAdditional>[] = [], extraInvalid = false;
  try {
    extraPreviews = sentExtras.map((x) => priceCniAdditional(x, { saleType, cashGstTreatment }));
  } catch { extraInvalid = true; }
  // The portal price stays the starting point of an edited list; the paper then sets the price that is saved.
  const portalPrice = preview;
  if (paper && preview && !extraInvalid) {
    try {
      const total = documentTotals(paper, preview.presentation === "Separate").total;
      const price = cniDocumentPrice(total, extraPreviews, Number(quantity), cniPolicy.standardUnitPayable, cniPolicy.version);
      preview = priceCni({ saleType, cashGstTreatment, quantity: Number(quantity), discount: price.discount, presentation, breakup, taxRate: cniPolicy.taxRate }, price.saved);
    } catch (e) { preview = undefined; previewError = (e as Error).message; }
  }
  async function paperSeed(): Promise<EditedDocument> {
    if (!portalPrice || extraInvalid) throw new Error("Enter valid cabinet details first.");
    const separate = portalPrice.presentation === "Separate", taxRate = saleType === "Cash Deal" ? "0" as const : "18" as const;
    const discounted = !separate && !includeDiscount && Number(portalPrice.totalDiscount) > 0;
    return {
      kind: "edited", showPrices: true, ...(discounted ? { discount: portalPrice.totalDiscount } : {}),
      rows: [
        { description: "CHINT Power BESS Cabinet, 125 kW PCS / 261 kWh", unit: "No", qty: String(portalPrice.quantity), amount: separate ? portalPrice.beforeTax : discounted ? portalPrice.standardPayable : portalPrice.payable, taxRate },
        ...extraPreviews.map((x) => ({ description: x.description, unit: x.unit, qty: x.qty, amount: separate ? x.beforeTax : x.payable, taxRate: x.taxRate as "0" | "10" | "18" })),
      ],
    };
  }
  const totals = preview ? cniTotals({ pricing: preview, additionalItems: extraPreviews }) : undefined;
  const saveBody = () => ({
    customerId: Number(customerId),
    siteName,
    siteCode,
    saleType, cashGstTreatment,
    quantity: Number(quantity),
    presentation,
    discount: discount || "0",
    ...(includeDiscount ? { includeDiscountInSellingPrice: true } : {}),
    breakup,
    ...(sentExtras.length ? { additionalItems: sentExtras } : {}),
    ...(paper ? { document: paper } : {}),
  });
  // Any change to the form hides an old preview, so the PDF shown always matches the form.
  useEffect(() => setDraftPdf(undefined), [customerId, siteName, siteCode, saleType, cashGstTreatment, quantity, presentation, discount, includeDiscount, breakup, extras, paper]);
  async function previewQuotation() {
    if (!preview || !customerId || extraInvalid || paperPending) return;
    setPreviewing(true);
    setError("");
    try {
      const response = await departmentFetch("/api/cni/preview.pdf", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": session.csrfToken },
        body: JSON.stringify({ ...saveBody(), ...(editing ? { proposalId: editing.id } : {}) }),
      });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).message ?? "Unable to preview the quotation.");
      setDraftPdf(await response.blob());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPreviewing(false);
    }
  }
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
    setIncludeDiscount(snapshot.pricing.includeDiscountInSellingPrice === true);
    setBreakup(snapshot.pricing.breakup ?? "No Breakup");
    setCashGstTreatment(snapshot.pricing.cashGstTreatment ?? "No GST added");
    setPresentation(snapshot.pricing.presentation);
    loadExtra(snapshot);
    loadPaper(snapshot.customerDocument);
    setDiscount(proposal.actions.filter((a: any) => a.version_id === version.id).at(-1)?.instructions?.recommendedDiscount ?? snapshot.pricing.discount);
    setNotice("Original values loaded. Saving creates a new version for approval." + managementDiscountNote(snapshot.pricing));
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
    setIncludeDiscount(false);
    setExtras([]);
    loadPaper();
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
  const belowMinimum = current?.snapshot.pricing.belowMinimumPrice === true;
  const belowMinimumNote = belowMinimum && action === "Approval requested" && (
    <p role="status" className="pz-feedback pz-feedback--warning">
      {CNI_BELOW_MINIMUM_MESSAGE} This price: PKR {money(new Decimal(current.snapshot.pricing.payable).div(current.snapshot.pricing.quantity).toFixed(2))} per cabinet.
    </p>
  );
  const revisionForm = (<form
          className="survey-form"
          onChange={() => setDirty(true)}
          onSubmit={async (e) => {
            e.preventDefault();
            if (busy || !preview || !customerId || paperPending) return;
            if (
              !confirmTransition(
                "Send quotation for approval",
                (preview.belowMinimumPrice ? `${CNI_BELOW_MINIMUM_MESSAGE}\n\n` : "") + (editing
                  ? `This creates revision V${editing.version + 1} of the quotation. The current version stays in the history.`
                  : "This proposal remains a draft until Management approves it."),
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
                  ...saveBody(),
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
              const message = `${saved.number} saved and sent to Management for approval.${saved.snapshot?.pricing?.belowMinimumPrice ? " The price is below the minimum: only Management can approve it." : ""}${fromSurvey || saved.surveyLinked === "finished" ? " The survey has left Design Review." : saved.surveyLinked ? " It is linked to the open survey request of this site." : ""}`;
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
                <button className="pz-button pz-button--neutral"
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
                {openSurvey && <small role="status" className={openSurvey.problem ? "form-error" : undefined}>
                  {openSurvey.problem ?? `This site has a survey request of ${displayDate(openSurvey.requestedAt)}. This quotation will be linked to it.${openSurvey.finished ? "" : " Design can carry on with the survey."}`}
                </small>}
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
                Breakup
                <select value={breakup} onChange={(e) => { setBreakup(e.target.value as any); setDirty(true); }} disabled={busy}>
                  <option value="No Breakup">No Breakup</option>
                  <option value="Full Breakup">Full Breakup</option>
                </select>
                <small>Full Breakup lists the cabinet's parts with one price.</small>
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
                  Any discount needs Management approval. Minimum price: PKR
                  15,500,000 per cabinet. A lower price can be sent, but only
                  Management can approve it.
                </small>
              </label>
              <label className="grid-checkbox">
                <input
                  type="checkbox"
                  checked={includeDiscount}
                  onChange={(e) => { setIncludeDiscount(e.target.checked); setDirty(true); }}
                  disabled={busy}
                />
                <span>
                  Add discount to selling price
                  <br />
                  <small>Show the cabinet at its discounted price. The PDF has no discount lines; the final payable is unchanged.</small>
                </span>
              </label>
            </div>
          </fieldset>
          <fieldset disabled={busy}>
            <legend>Additional scope — added on top of the cabinet price</legend>
            <AdditionalItemIdList id="cni-additional-item-ids" catalogue={catalogue} />
            {!extras.length && <p className="cni-note">No additional items. Use "Add additional item" to add one or more.</p>}
            {extras.map((extra, index) => (
              <div key={index} className="cni-extra-item">
                <div className="cni-extra-head">
                  <strong>Additional item {index + 1}</strong>
                  <DeleteButton label="Remove item" onClick={() => { setExtras((list) => list.filter((_, i) => i !== index)); setDirty(true); }}/>
                </div>
                <div className="survey-grid">
                  <AdditionalItemIdField
                    listId="cni-additional-item-ids"
                    catalogue={catalogue}
                    value={extra.itemId}
                    ariaLabel={`Additional item ${index + 1} Item ID`}
                    scope="this proposal"
                    // An Item ID from the Items database fills the form; changes apply to this proposal only.
                    onChange={(itemId, stock) => changeExtra(index, { itemId, ...catalogueFill(stock, extra) })}
                  />
                  <label>
                    Additional item description
                    <input
                      aria-label={`Additional item ${index + 1} description`}
                      value={extra.description ?? ""}
                      maxLength={1500}
                      required
                      onChange={(e) => changeExtra(index, { description: e.target.value })}
                    />
                  </label>
                  <label>
                    Additional item technical specification
                    <input
                      aria-label={`Additional item ${index + 1} technical specification`}
                      value={extra.specification ?? ""}
                      maxLength={1500}
                      onChange={(e) => changeExtra(index, { specification: e.target.value })}
                    />
                  </label>
                  <label>
                    Additional item quantity
                    <input
                      aria-label={`Additional item ${index + 1} quantity`}
                      value={extra.qty ?? ""}
                      type="number"
                      min="0.0001"
                      step="0.0001"
                      required
                      onChange={(e) => changeExtra(index, { qty: e.target.value })}
                    />
                  </label>
                  <label>
                    Additional item unit
                    <input
                      aria-label={`Additional item ${index + 1} unit`}
                      value={extra.unit ?? ""}
                      maxLength={20}
                      required
                      onChange={(e) => changeExtra(index, { unit: e.target.value })}
                    />
                  </label>
                  <label>
                    Additional item selling price per unit before tax (PKR)
                    <input
                      aria-label={`Additional item ${index + 1} selling price per unit before tax (PKR)`}
                      value={extra.unitPrice ?? ""}
                      type="number"
                      min="0"
                      step="0.0001"
                      required
                      onChange={(e) => changeExtra(index, { unitPrice: e.target.value })}
                    />
                  </label>
                  <label>
                    Additional item tax category
                    <select
                      aria-label={`Additional item ${index + 1} tax category`}
                      value={extra.taxRate}
                      onChange={(e) => changeExtra(index, { taxRate: e.target.value as CniAdditionalInput["taxRate"] })}
                    >
                      <option value="18">Other items — 18%</option>
                      <option value="10">Solar — 10%</option>
                      <option value="0">No tax — 0%</option>
                    </select>
                  </label>
                </div>
              </div>
            ))}
            <button className="pz-button pz-button--neutral" type="button" disabled={extras.length >= 20} onClick={() => { setExtras((list) => [...list, newExtra()]); setDirty(true); }}>
              {extras.length ? "Add another item" : "Add additional item"}
            </button>
          </fieldset>
          <QuotationDocumentEditor key={paperKey} session={session} separate={presentation === "Separate" && saleType !== "Cash Deal"} value={paper} busy={busy} seed={paperSeed}
            onUse={async (document) => { setPaper(document); setDirty(true); }} onRemove={() => { setPaper(undefined); setDirty(true); }} onPending={setPaperPending} />
          {preview?.belowMinimumPrice && (
            <p role="status" className="pz-feedback pz-feedback--warning">
              {CNI_BELOW_MINIMUM_MESSAGE} This price: PKR {money(new Decimal(preview.payable).div(preview.quantity).toFixed(2))} per cabinet.
            </p>
          )}
          {preview ? (
            <div className="summary-grid">
              <div className="summary-card">
                Cabinet price
                <strong>PKR {money(preview.standardPayable)}</strong>
              </div>
              {Number(preview.specialDiscount ?? preview.discount) > 0 && (
                <div className="summary-card">
                  Special discount
                  <strong>PKR {money(preview.specialDiscount ?? preview.discount)}</strong>
                </div>
              )}
              {extraPreviews.length > 0 && (
                <div className="summary-card">
                  {extraPreviews.length === 1 ? "Additional item" : `Additional items (${extraPreviews.length})`}
                  <strong>PKR {money(cniTotals({ pricing: { beforeTax: "0", tax: "0", payable: "0" }, additionalItems: extraPreviews })[presentation === "Separate" ? "beforeTax" : "payable"])}</strong>
                </div>
              )}
              {presentation === "Separate" && (
                <>
                  <div className="summary-card">
                    Before GST<strong>PKR {money(totals!.beforeTax)}</strong>
                  </div>
                  <div className="summary-card">
                    {extraPreviews.every((x) => x.taxRate === preview!.taxRate) ? "GST 18%" : "GST"}<strong>PKR {money(totals!.tax)}</strong>
                  </div>
                </>
              )}
              <div className="summary-card">
                Final payable<strong>PKR {money(totals!.payable)}</strong>
              </div>
            </div>
          ) : (
            <p role="alert">
              {paper || /^The discount must/.test(previewError) ? previewError || "Enter valid quantity and discount." : "Enter valid quantity and discount."}
            </p>
          )}
          <div className="survey-actions">
            <button className="pz-button pz-button--neutral" type="button" onClick={reset} disabled={busy}>
              New proposal
            </button>
            <button className="pz-button pz-button--neutral"
              type="button"
              disabled={busy || previewing || !customerId || !preview || extraInvalid || paperPending}
              onClick={() => void previewQuotation()}
            >
              {previewing ? "Preparing preview…" : "Preview quotation"}
            </button>
            <button
              className="primary pz-button pz-button--primary"
              disabled={busy || !customerId || !preview || extraInvalid || paperPending}
            >
              {busy ? "Saving…" : "Save & send for approval"}
            </button>
          </div>
          {draftPdf && (
            <section className="pz-panel" aria-label="Quotation preview">
              <DocumentPreview title="Quotation preview — not saved" url="/api/cni/preview.pdf" data={draftPdf} downloadFilename="CNI-QUOTATION-PREVIEW-DRAFT.pdf" />
              <p className="cni-note">This is a draft. It is saved and sent only when you press "Save & send for approval".</p>
            </section>
          )}
        </form>);
  if(reviewOnly && session.user.role === "Coordinator") return <section className="pz-stack">
    <BackStep address onBack={()=>{if(confirmLeaveWorkspace())onBack();}}/>
    {error&&<p className="form-error" role="alert">{error}</p>}
    {saved&&<ActionDonePanel message={saved.message}/>}
    {!current&&<Loader>Loading quotation…</Loader>}
    {current&&<>
      <section className="pz-panel"><h2>Quotation Summary</h2><div className="pz-form-grid"><div><strong>{current.number}</strong><p>{current.snapshot.customer.name} · {current.snapshot.siteName}</p></div><div><p>{action??'Approval requested'} · Version {current.version}</p><p>{displayDate(current.created_at)}</p></div></div>
      {belowMinimumNote}
      <details><summary>Quotation History</summary><div className="pz-table-scroll"><table><thead><tr><th>Document</th><th>Date</th></tr></thead><tbody>{detail.versions.map((v:any)=><tr key={v.id}><td>{v.number}</td><td>{displayDate(v.created_at)}</td></tr>)}</tbody></table></div>{detail.actions.map((a:any)=><p key={a.id}>{a.action} · {displayDate(a.created_at)}{a.remarks?` · ${a.remarks}`:''}</p>)}</details></section>
      <CustomerDocumentReview document={current.snapshot.customerDocument} pdfUrl={`/api/cni/${detail.id}/versions/${current.id}/proposal.pdf`}/>
      {management&&<CniFinancialReview id={detail.id} versionId={current.id} session={session} pending={action==='Approval requested'} onChanged={async()=>{await load();setDetail(await api(`/cni/${detail.id}`));}}/>}
      <section className="pz-panel"><DocumentPreview title={action==='Approved'?'Approved Quotation Preview':'Submitted Quotation Preview'} url={`/api/cni/${detail.id}/versions/${current.id}/proposal.pdf`}/>
      <div className="pz-action-row">{!followupPreview&&!belowMinimum&&action==='Approval requested'&&<Button variant="success" onClick={()=>setRecordingApproval(v=>!v)} aria-expanded={recordingApproval}>Record Approval</Button>}<a className="pz-button" href={`/api/cni/${detail.id}/versions/${current.id}/proposal.pdf`} download>Download</a>{!followupPreview&&<button className="pz-button pz-button--neutral" disabled={busy} aria-expanded={editingReview} onClick={()=>editReview(detail)}>Revise Quotation</button>}</div></section>
      {!followupPreview&&action==='Approved'&&<QuotationDispatch key={current.id} session={session} cniVersionId={current.id}/>}
      {!followupPreview&&recordingApproval&&!belowMinimum&&action==='Approval requested'&&<QuotationApproval session={session} cniId={detail.id} onApproved={async()=>{window.dispatchEvent(new CustomEvent('pz:workflow-completed',{detail:{message:'Approval recorded — moved to Ready to Send.'}}));onBack();}}/>}
      {(!followupPreview||startRevision)&&editingReview&&<section className="pz-panel"><h2>Revision Settings</h2>{notice&&<p role="status">{notice}</p>}{revisionForm}</section>}
    </>}
  </section>;
  return (
    <section className="boq-section commercial-section">
      <div className="section-heading">
        <h2>{reviewOnly ? "C&I quotation review" : "C&I BESS proposals"}</h2>
        <BackStep address={reviewOnly} disabled={busy} onBack={() => {
            if (confirmLeaveWorkspace()) onBack();
          }}/>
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
        Standard final price: PKR 16,500,000 per cabinet. No separate costing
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
                    <td>{money(cniTotals(r.snapshot).payable)}</td>
                    <td>{r.action || "Approval requested"}</td>
                    <td>
                      <button className="pz-button pz-button--neutral" disabled={busy} onClick={() => open(r.id)}>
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
          {belowMinimumNote}
          <a
            href={`/api/cni/${detail.id}/versions/${current.id}/proposal.pdf`}
            target="_blank"
            rel="noopener"
          >
            Open proposal PDF{action !== "Approved" ? " (draft)" : ""}
          </a>
          {action === "Approval requested" && !belowMinimum &&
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
          <button className="pz-button pz-button--neutral"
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
              setSaleType(s.pricing.saleType ?? "Tax Deal");setIncludeDiscount(s.pricing.includeDiscountInSellingPrice === true);setBreakup(s.pricing.breakup ?? "No Breakup");setCashGstTreatment(s.pricing.cashGstTreatment ?? "No GST added");
              setPresentation(s.pricing.presentation);
              loadExtra(s);
              loadPaper(s.customerDocument);
              setDiscount(
                detail.actions
                  .filter((a: any) => a.version_id === current.id)
                  .at(-1)?.instructions?.recommendedDiscount ??
                  s.pricing.discount,
              );
              setNotice(
                "Original values loaded above. Saving creates a new immutable version." + managementDiscountNote(s.pricing),
              );
              window.scrollTo({ top: 0, behavior: "smooth" });
            }}
          >
            Create revision
          </button>
          <CustomerDocumentReview document={current.snapshot.customerDocument} pdfUrl={`/api/cni/${detail.id}/versions/${current.id}/proposal.pdf`} />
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
              <button className="pz-button pz-button--neutral" disabled={busy} onClick={() => review("Approved")}>
                Approve quotation
              </button>
              <button className="pz-button pz-button--neutral"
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
