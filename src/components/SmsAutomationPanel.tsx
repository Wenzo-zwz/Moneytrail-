import SmsClassificationTools from "./SmsClassificationTools";
import SmsShortcutSetup from "./SmsShortcutSetup";
import SmsActivitySummary from "./SmsActivitySummary";
import SmsBatchReview from "./SmsBatchReview";
import { IncomeEye, useIncomePrivacy } from "./IncomePrivacy";
import { getReleasedBankSmsV4 } from "../lib/bankRulesV4";
import { categoryText, DetailField, IncomeCategoryField, RefundOriginalField, TransactionDateInput } from "./TransactionMetadata";
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ArrowLeft, Check, ChevronDown, ChevronLeft, ChevronRight, Copy, Eye, EyeOff, KeyRound, MessageSquare, RefreshCw, ShieldCheck, Smartphone, X } from "lucide-react";
import { CATEGORIES, formatMoney, isValidLocalDateTime, parseAmount, type Transaction } from "../lib/ledger";
import { readCloudConfig } from "../lib/cloudConfig";
import type { CloudStore, CloudStoreState } from "../lib/cloudStore";
import { incomeCategoryLabel } from "../lib/incomeCategories";
import { refundCandidates } from "../lib/refundCandidates";
import { SmsSetupError, applyPendingSms, confirmSms, dismissSms, fetchPendingSmsInbox, fetchSmsConfig, fetchSmsInbox, fetchSmsPreferences, previewPendingSms, revokeSmsToken, rotateSmsToken, setSmsMode, setSmsPreferences, type SmsConfig, type SmsDraft, type SmsInbox, type SmsInboxItem, type SmsPreferences } from "../lib/smsClient";
import { canRememberMerchant, merchantKey, type MerchantRule } from "../lib/merchantClassification";
import type { SmsBankCode } from "../lib/smsBanks";
import { canOfferMerchantMemory, canRememberExpenseMerchant } from "./merchantMemory";
import { refreshSmsLedger } from "../lib/smsLedgerSync";
import { isShortcutTemplateCompatible } from "../lib/shortcutTemplate";
import TransferDetailsField from "./TransferDetailsField";
import { inferTransferDirection, readTransferDetails, writeTransferDetails } from "../lib/transferDetails";
import { isDonationExpense, matchesOutgoingDonationReceipt } from "../lib/smsDonations";

interface SmsAutomationPanelProps {
  client: SupabaseClient;
  userId: string;
  projectUrl: string;
  onBack: () => void;
  store: CloudStore;
  onRulesChanged?: () => void;
  pendingOnly?: boolean;
  initialSection?: "setup";
}
type Result = { owner: string; key: string; config: SmsConfig | null; inbox: SmsInbox; preferences: SmsPreferences | null; preferencesError: string | null };
type Failure = { owner: string; key: string; setup: boolean; message: string };
type BatchOffer = { owner: string; revision: number; items: { id: string; draft: SmsDraft }[] };
type BatchReview = BatchOffer & { selectedIds: Set<string> };
const PAGE_SIZE = 10;
const dateTime = new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Shanghai" });
const kinds = [{ value: "expense", label: "消费支出" }, { value: "transfer", label: "转账，不计消费" }, { value: "refund", label: "退款" }, { value: "income", label: "收入" }] as const;
const defaultPreferences: SmsPreferences = { mode: "auto", category_depth: "primary" };
const categoryShortcutFile = "MoneyTrail-SMS-Category-Beta-v3.unsigned.plist";
const categoryShortcutDownload = `${import.meta.env.BASE_URL}shortcuts/moneytrail-bank-sms-category-beta.unsigned.plist?v=3`;
const signedShortcutFile = "MoneyTrail-SMS-Category-Beta-v3.shortcut";
const unsignedBinary = "MoneyTrail-SMS-Category-Beta-v3.unsigned.shortcut";
const signCategoryShortcut = `cd ~/Downloads && /usr/bin/plutil -convert binary1 -o ${unsignedBinary} ${categoryShortcutFile} && /usr/bin/shortcuts sign --mode people-who-know-me --input ${unsignedBinary} --output ${signedShortcutFile}`;

function receivedTime(value: string | null) {
  if (!value) return "尚未收到短信";
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? `${dateTime.format(date)}（北京时间）` : "—";
}

function canConfirmSms(state: CloudStoreState) {
  return state.ready && !state.dirty && state.phase === "saved" && !state.recoveryError;
}

function shortCategory(draft: Pick<SmsDraft, "kind" | "category" | "subcategory" | "platform">) {
  if (draft.kind === "income" || draft.kind === "transfer") {
    const label = categoryText(draft);
    return label === "转账" ? "" : label;
  }
  return [draft.category, draft.subcategory === "未细分" ? null : draft.subcategory, draft.platform].filter(Boolean).join(" · ");
}

function initialFields(item: SmsInboxItem) {
  const { draft } = item;
  const expense = draft?.kind === "expense" || draft?.kind === "refund" ? draft : null;
  const stored = draft?.kind === "transfer" ? draft.subcategory : undefined;
  const details = readTransferDetails(stored);
  const transferDetail = stored && stored !== "未细分" && !details.purpose && !details.direction
    ? stored : writeTransferDetails({ ...details, direction: details.direction ?? inferTransferDirection(item.raw_text) }) ?? stored;
  return {
    kind: draft?.kind ?? "" as const,
    amount: draft ? (draft.amountCents / 100).toFixed(2) : "",
    date: draft?.date ?? "",
    merchant: draft?.merchant ?? "",
    category: expense?.category ?? "待分类",
    subcategory: expense?.subcategory,
    transferDetail,
    incomeCategory: incomeCategoryLabel(draft?.kind === "income" ? draft.subcategory : undefined),
    linkedTransactionId: "",
    note: draft?.note ?? "",
    explicitChoice: false,
    remember: null as boolean | null,
  };
}
type ReviewFields = ReturnType<typeof initialFields>;

// Until a pending message has a verified type, even a hand-edited draft
// could still contain a salary. Check both versions when the lock returns.
function privateReceipt(item: SmsInboxItem, edit?: ReviewFields) {
  return item.draft?.kind === "income" || edit?.kind === "income"
    || (item.status === "pending" && !item.draft);
}

type InboxCardProps = {
  item: SmsInboxItem;
  pendingOnly: boolean;
  preview?: SmsDraft;
  edit?: ReviewFields;
  onEdit: (value?: ReviewFields) => void;
  store: CloudStore;
  busy: boolean;
  canConfirm: boolean;
  onConfirm: (id: string, draft: SmsDraft, remember: boolean) => Promise<void>;
  onDismiss: (id: string) => Promise<void>;
};

function InboxCard({ item, pendingOnly, preview, edit, onEdit, store, busy, canConfirm, onConfirm, onDismiss }: InboxCardProps) {
  const { locked, requestUnlock, requireUnlock } = useIncomePrivacy();
  const sensitive = privateReceipt(item, edit);
  const cardRef = useRef<HTMLElement>(null);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    const card = cardRef.current;
    if (!editing || !card) return;
    const bounds = card.getBoundingClientRect();
    if (bounds.top > 16 && bounds.bottom > window.innerHeight) card.scrollIntoView({ block: "start" });
  }, [editing]);
  const [initial] = useState(() => initialFields(item));
  const fields = edit ?? initial;
  const { kind, amount, date, merchant, category, subcategory, transferDetail, incomeCategory, linkedTransactionId, note, explicitChoice, remember } = fields;
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [error, setError] = useState("");
  function change(patch: Partial<ReviewFields>) {
    if ((sensitive || patch.kind === "income") && requireUnlock()) return;
    const next = { ...fields, ...patch };
    const changed = (Object.keys(initial) as (keyof ReviewFields)[]).some(key => next[key] !== initial[key]);
    onEdit(changed ? next : undefined);
  }
  function chooseCategory(category: string, subcategory?: string) {
    change({ category, subcategory, explicitChoice: true, remember: remember === false ? false : null });
  }
  const adjustedDraft = item.draft && kind
    ? { ...item.draft, kind, merchant, category, subcategory, date, amountCents: parseAmount(amount) ?? 0 }
    : null;
  const draftForMemory = item.warnings.length === 0 ? adjustedDraft : null;
  const matchesDonationReceipt = Boolean(item.draft && adjustedDraft && item.reason === null
    && item.warnings.every(warning => warning === "支付渠道或转账用途不明确")
    && matchesOutgoingDonationReceipt(item.draft, adjustedDraft, item.raw_text));
  const hasDonationCategory = adjustedDraft !== null && isDonationExpense(adjustedDraft);
  const canRememberDonation = matchesDonationReceipt && hasDonationCategory && explicitChoice;
  const defaultRemember = !canRememberDonation && item.draft && draftForMemory
    ? canOfferMerchantMemory(item.draft, draftForMemory, explicitChoice) : false;
  const canRemember = canRememberDonation || defaultRemember || Boolean(item.reason === null && item.draft && draftForMemory
    && canRememberExpenseMerchant(item.draft, draftForMemory));
  const rememberSelected = remember ?? defaultRemember;
  const rememberHintId = `sms-remember-hint-${item.id}`;
  let rememberHint: string | undefined;
  if (!canRemember) {
    if (!item.draft) rememberHint = "短信未识别出具体商户。";
    else if (kind !== "expense") rememberHint = "商户分类规则适用于消费支出。";
    else if (matchesDonationReceipt) rememberHint = hasDonationCategory ? "已按捐款规则预填分类。" : "选「其他 → 公益捐款」后可勾选。";
    else if (category === "待分类" && draftForMemory && item.draft.kind === "expense"
      && canRememberMerchant(item.draft.merchant) && merchantKey(item.draft.merchant) === merchantKey(merchant)) rememberHint = "先选一个一级分类。";
    else rememberHint = "这条短信暂不能保存商户规则，仍可核对入账。";
  }
  const pending = item.status === "pending";
  const status = <span className={`sms-status ${item.status}`}>{pending ? "待确认" : item.status === "recorded" ? "已入账" : "已忽略"}</span>;
  // The optional batch preview can classify older unclassified receipts. Never
  // import changed receipt details or replace a user's choice as it arrives.
  const suggestion = pending && item.raw_text && canConfirm && preview?.kind === "expense"
    && item.draft?.kind === "expense" && item.draft.category === "待分类"
    && (!item.draft.subcategory || item.draft.subcategory === "未细分")
    && preview.merchant === item.draft.merchant && preview.amountCents === item.draft.amountCents
    && preview.date === item.draft.date && preview.note === item.draft.note && preview.platform === item.draft.platform
    && !edit ? preview : null;
  function acceptSuggestion() {
    if (!suggestion || busy) return;
    change({ category: suggestion.category, subcategory: suggestion.subcategory, remember: false });
    setEditing(true);
  }
  const summaryKind = edit ? kind : item.draft?.kind;
  const summaryAmount = edit ? parseAmount(amount) : item.draft?.amountCents;
  const summaryDate = edit ? date : item.draft?.date;
  const summaryMerchant = edit ? merchant : item.draft?.merchant;
  const classification = edit && kind
    ? linkedTransactionId ? "已关联原消费" : shortCategory({
        kind, category, platform: item.draft?.platform,
        subcategory: kind === "transfer" ? transferDetail : kind === "income" ? incomeCategory : subcategory,
      })
    : item.draft ? shortCategory(item.draft) : "";
  const warnings = [...new Set(item.reason ? [item.reason, ...item.warnings] : item.warnings)];
  const kindLabel = kinds.find(option => option.value === summaryKind)?.label ?? "交易类型待核对";
  const inflow = summaryKind === "income" || summaryKind === "refund";
  const amountPrefix = summaryKind === "expense" ? "−" : inflow ? "+" : "";
  const amountClass = inflow ? "text-success" : summaryKind === "transfer" ? "text-muted" : undefined;
  const editingRefund = editing && kind === "refund" && !(locked && sensitive);
  useEffect(() => {
    if (!editingRefund) return;
    function updateTransactions() { setTransactions(store.loadData().data.transactions); }
    updateTransactions();
    return store.subscribe(updateTransactions);
  }, [editingRefund, store]);
  const originals = editingRefund ? refundCandidates(transactions, { date, merchant, amountCents: parseAmount(amount) ?? 0 }) : null;
  const original = linkedTransactionId && originals
    ? originals.suggested.find(transaction => transaction.id === linkedTransactionId) ?? originals.other.find(transaction => transaction.id === linkedTransactionId)
    : undefined;
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !canConfirm) return;
    if (sensitive && requireUnlock()) return;
    if (!kind) { setError("请选择交易类型。"); return; }
    const cents = parseAmount(amount);
    if (!cents || !isValidLocalDateTime(date) || !merchant.trim() || merchant.length > 200) { setError("请填写有效的金额、时间和商户。"); return; }
    if (linkedTransactionId && !original) { setError("所选原消费已不可关联，请重新选择或暂不关联。"); return; }
    setError("");
    const chosenCategory = kind === "income" ? "其他" : kind === "transfer"
      ? (item.draft?.kind === "transfer" ? item.draft.category : "其他") : original?.category ?? category;
    const chosenDetail = kind === "income" ? incomeCategory : kind === "transfer"
      ? transferDetail : original ? original.subcategory : subcategory?.trim();
    const next: SmsDraft = { ...item.draft, kind, amountCents: cents, date, merchant: merchant.trim(), category: chosenCategory, source: "sms", note };
    if (chosenDetail) next.subcategory = chosenDetail;
    else delete next.subcategory;
    delete next.linkedTransactionId;
    if (original) {
      next.linkedTransactionId = original.id;
      if (original.platform) next.platform = original.platform;
      else delete next.platform;
    }
    await onConfirm(item.id, next, canRemember && rememberSelected);
  }
  if (locked && sensitive) return <article className={`sms-message ${item.status} sms-private`}>
    {!pendingOnly && status}<h3>短信内容已隐藏</h3><IncomeEye />
  </article>;
  return <article ref={cardRef} className={`sms-message ${item.status}`}>
    {(!pendingOnly || !item.raw_text) && <div className="sms-message-heading">
      {status}
      <time dateTime={item.received_at}>接收于 {receivedTime(item.received_at)}</time>
    </div>}
    <div className="sms-message-summary">
      <h3>{summaryMerchant || (pending ? "需要手动核对的银行短信" : "银行短信")}</h3>
      {summaryAmount && <strong className={amountClass}>{amountPrefix}{formatMoney(summaryAmount)}</strong>}
    </div>
    {(pending || item.draft) && <div className="sms-message-meta">
      {edit && <span className="sms-unsaved">已修改，待确认</span>}
      {summaryDate ? <time dateTime={summaryDate}>{summaryDate.replace("T", " ")}</time> : <span>尚未识别交易时间</span>}
      <span className="sms-message-kind">{kindLabel}</span>
      {classification && !suggestion && <span className="sms-message-category">{classification}</span>}
    </div>}
    {pending && <>
      {suggestion && <div className="sms-suggestion">
        <span>推荐 {shortCategory(suggestion)}</span>
        <button className="button ghost small" type="button" disabled={busy} onClick={acceptSuggestion}>采用推荐</button>
      </div>}
      {warnings.length > 0 && <ul className="sms-warnings">{warnings.map(warning => <li key={warning}>{warning}</li>)}</ul>}
      <div className="sms-message-tools">
        {item.raw_text && (locked ? <button className="sms-original-locked" type="button" aria-haspopup="dialog" onClick={requestUnlock}>
          查看短信原文<EyeOff size={14} aria-hidden="true" />
        </button> : <details className="sms-original">
          <summary>查看短信原文<ChevronDown size={14} aria-hidden="true" /></summary>
          {pendingOnly && <time dateTime={item.received_at}>接收于 {receivedTime(item.received_at)}</time>}
          <p>{item.raw_text}</p>
        </details>)}
        <button className="sms-edit-toggle" type="button" aria-expanded={editing} aria-controls={editing ? `sms-form-${item.id}` : undefined}
          onClick={() => setEditing(value => !value)}>{editing ? "收起核对" : "核对并记录"}<ChevronDown size={16} aria-hidden="true" /></button>
      </div>
      {editing && <form className="sms-review-form" id={`sms-form-${item.id}`} onSubmit={submit}>
        <label>交易类型<select required value={kind} onChange={event => change({ kind: event.target.value as SmsDraft["kind"] | "", linkedTransactionId: "", remember: remember === false ? false : null })} disabled={busy}>{!item.draft && <option value="" disabled>请选择交易类型</option>}{kinds.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
        <label>金额（元）<input type="text" inputMode="decimal" required autoComplete="off" maxLength={20} value={amount} onChange={event => change({ amount: event.target.value })} disabled={busy} /></label>
        <label>交易时间<TransactionDateInput value={date} onChange={date => change({ date })} disabled={busy} /></label>
        <label>商户或用途<input type="text" required autoComplete="off" maxLength={200} value={merchant} onChange={event => change({ merchant: event.target.value })} disabled={busy} /></label>
        {originals && <RefundOriginalField full value={linkedTransactionId} onChange={linkedTransactionId => change({ linkedTransactionId })} suggested={originals.suggested} other={originals.other} disabled={busy} />}
        {kind === "income" ? <IncomeCategoryField value={incomeCategory} onChange={incomeCategory => change({ incomeCategory })} disabled={busy} />
          : kind === "transfer" ? <TransferDetailsField value={transferDetail} onChange={transferDetail => change({ transferDetail })} disabled={busy} /> : <>
          <label>分类<select value={original?.category ?? category} onChange={event => chooseCategory(event.target.value, "未细分")} disabled={busy || Boolean(original)}>{CATEGORIES.map(value => <option key={value} value={value}>{value}</option>)}</select></label>
          <DetailField key={original?.id ?? ""} category={original?.category ?? category} value={original ? original.subcategory : subcategory} onChange={value => chooseCategory(category, value)} disabled={busy || Boolean(original)} />
        </>}
        {original?.platform && <p className="sms-form-hint">消费平台 {original.platform}</p>}
        <div className="sms-review-remember">
          <label className="sms-remember">
            <input type="checkbox" checked={canRemember && rememberSelected} onChange={event => change({ remember: event.target.checked })}
              disabled={busy || !canRemember} aria-describedby={rememberHint ? rememberHintId : undefined} />
            以后这家都这样分类
          </label>
          {rememberHint && <p className="sms-form-hint" id={rememberHintId}>{rememberHint}</p>}
        </div>
        <label>备注<input type="text" autoComplete="off" maxLength={2000} value={note} onChange={event => change({ note: event.target.value })} disabled={busy} /></label>
        {kind === "transfer" && <p className="sms-form-hint">转账仅保留流水。</p>}
        {!item.draft && <p className="sms-form-hint">未能自动识别这条短信，请对照原文选择交易类型、逐项填写后再确认。支出付款详情也可用截图记账补录；先核对已有记录，避免重复。</p>}
        {error && <p className="sms-form-error" role="alert">{error}</p>}
        {edit && <button type="button" className="button ghost small sms-restore" disabled={busy} onClick={() => {
          if (sensitive && requireUnlock()) return;
          onEdit(); setError("");
        }}>还原此条修改</button>}
        <div className="sms-review-actions">
          <button className="button primary" type="submit" disabled={busy || !canConfirm}><Check size={16} />确认并记入账本</button>
          <button className="button ghost" type="button" disabled={busy} onClick={() => {
            if (sensitive && requireUnlock()) return;
            void onDismiss(item.id);
          }}>忽略此条</button>
        </div>
      </form>}
    </>}
  </article>;
}

function SmsRecordingOptions({ preferences, iphoneAvailable, disabled, onChange }: {
  preferences: SmsPreferences;
  iphoneAvailable: boolean;
  disabled: boolean;
  onChange: (preferences: SmsPreferences) => void;
}) {
  const { mode, category_depth } = preferences;
  function changeMode(nextMode: SmsPreferences["mode"]) { onChange({ ...preferences, mode: nextMode }); }
  function changeDepth(depth: SmsPreferences["category_depth"]) { onChange({ ...preferences, category_depth: depth }); }
  return <>
    <fieldset className="sms-mode-options" disabled={disabled}>
      <legend>收到短信后</legend>
      <label className={mode === "auto" ? "selected" : undefined}>
        <input type="radio" name="sms-mode" value="auto" checked={mode === "auto"} onChange={() => changeMode("auto")} />
        <span><strong>自动记录明确消费</strong><small>工行明确消费、明确工资和已识别的本人资金周转可自动入账</small></span>
      </label>
      {iphoneAvailable && <label className={mode === "iphone" ? "selected" : undefined}>
        <input type="radio" name="sms-mode" value="iphone" checked={mode === "iphone"} onChange={() => changeMode("iphone")} />
        <span><strong>在 iPhone 确认</strong><small>符合条件的工行微信转账可先选类型，明确消费直接选分类，明确工资自动入账</small></span>
      </label>}
      <label className={mode === "review" ? "selected" : undefined}>
        <input type="radio" name="sms-mode" value="review" checked={mode === "review"} onChange={() => changeMode("review")} />
        <span><strong>到收件箱确认</strong><small>每条短信都由你核对后再入账</small></span>
      </label>
    </fieldset>
    {iphoneAvailable && mode === "iphone" && <fieldset className="sms-mode-options sms-depth-options" disabled={disabled}>
      <legend>在 iPhone 上确认的分类</legend>
      <label className={category_depth === "primary" ? "selected" : undefined}>
        <input type="radio" name="sms-category-depth" value="primary" checked={category_depth === "primary"} onChange={() => changeDepth("primary")} />
        <strong>只确认一级</strong>
      </label>
      <label className={category_depth === "secondary" ? "selected" : undefined}>
        <input type="radio" name="sms-category-depth" value="secondary" checked={category_depth === "secondary"} onChange={() => changeDepth("secondary")} />
        <strong>也确认二级</strong>
      </label>
    </fieldset>}
  </>;
}

export default function SmsAutomationPanel({ client, userId, projectUrl, onBack, store, onRulesChanged, pendingOnly = false, initialSection }: SmsAutomationPanelProps) {
  const { locked, requireUnlock } = useIncomePrivacy();
  const syncState = useSyncExternalStore(store.subscribeState, store.getState);
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<Result | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [preferences, setPreferences] = useState(defaultPreferences);
  const [setupBank, setSetupBank] = useState<{ owner: string; code: SmsBankCode }>({ owner: userId, code: "icbc" });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  // Keep drafts only in this account's open panel, across pagination and the
  // refresh after another receipt is saved. Never batch the server's old values.
  const [edits, setEdits] = useState<Map<string, ReviewFields>>(() => new Map());
  const editKey = (id: string) => `${userId}:${id}`;
  function editReceipt(id: string, value?: ReviewFields) {
    setEdits(previous => {
      const next = new Map(previous);
      if (value) next.set(editKey(id), value);
      else next.delete(editKey(id));
      return next;
    });
  }
  const [batchOffer, setBatchOffer] = useState<BatchOffer | null>(null);
  const [batchReview, setBatchReview] = useState<BatchReview | null>(null);
  const [setupOpen, setSetupOpen] = useState(initialSection === "setup");
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [classificationOpen, setClassificationOpen] = useState(false);
  const [secret, setSecret] = useState<{ owner: string; value: string } | null>(null);
  const [revealed, setRevealed] = useState(false);
  const pendingHeading = useRef<HTMLHeadingElement>(null);
  const tokenDialog = useRef<HTMLDialogElement>(null);
  const inboxRegion = useRef<HTMLElement>(null);
  const actionController = useRef<AbortController | null>(null);
  const ownerRef = useRef(userId);
  ownerRef.current = userId;
  const key = `${pendingOnly ? "pending" : "all"}|${page}|${revision}`;
  const current = result?.owner === userId && result.key === key ? result : null;
  const currentFailure = failure?.owner === userId && failure.key === key ? failure : null;
  const config = current?.config;
  const inbox = current?.inbox;
  const storedPreferences = current?.preferences;
  const setupFirst = initialSection === "setup";
  const settingsUnavailable = Boolean(current?.preferencesError);
  const iphoneMode = preferences.mode === "iphone";
  const categoryShortcutCompatible = isShortcutTemplateCompatible(projectUrl);
  const selectedPreferences: SmsPreferences = {
    ...preferences,
    category_depth: preferences.mode === "iphone" ? preferences.category_depth : storedPreferences?.category_depth ?? "primary",
  };
  const preferencesChanged = selectedPreferences.mode !== (storedPreferences?.mode ?? config?.mode)
    || selectedPreferences.category_depth !== (storedPreferences?.category_depth ?? "primary");
  const loading = !current && !currentFailure;
  const token = secret?.owner === userId ? secret.value : "";
  const selectedSetupBank = setupBank.owner === userId ? setupBank.code : "icbc";
  const simpleTemplate = getReleasedBankSmsV4(projectUrl);
  const canConfirm = canConfirmSms(syncState);
  const canLoadBatch = pendingOnly && result?.owner === userId && result.inbox.total > 0 && canConfirm;
  const availableBatch = batchOffer?.owner === userId && batchOffer.revision === revision ? batchOffer : null;
  // A reprocessed preview may differ from the receipt already on screen.
  const isPrivatePreview = (id: string) => edits.get(editKey(id))?.kind === "income"
    || Boolean(inbox?.items.some(item => item.id === id && privateReceipt(item)));
  const batchItems = availableBatch?.items.filter(item => !edits.has(editKey(item.id)) && !(locked && isPrivatePreview(item.id))) ?? [];
  const activeBatch = batchReview?.owner === userId && batchReview.revision === revision ? batchReview : null;
  const reviewItems = activeBatch?.items.filter(item => !(locked && isPrivatePreview(item.id))) ?? [];
  const canRefreshLedger = syncState.ready && !syncState.dirty && syncState.phase !== "conflict" && !syncState.recoveryError;
  const publicConfig = readCloudConfig(import.meta.env);
  const endpoint = `${projectUrl.replace(/\/$/, "")}/rest/v1/rpc/moneytrail_receive_sms`;

  useEffect(() => {
    if (!pendingOnly) return;
    window.scrollTo({ top: 0, behavior: "instant" });
    pendingHeading.current?.focus({ preventScroll: true });
  }, [pendingOnly]);
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      controller.abort();
      if (active) setFailure({ owner: userId, key, setup: false, message: "读取超时，请检查网络后重试。" });
    }, 20_000);
    setFailure(null);
    const pagination = { page, pageSize: PAGE_SIZE };
    async function load() {
      if (pendingOnly) {
        const nextInbox = await fetchPendingSmsInbox(client, userId, pagination, controller.signal);
        if (!active || controller.signal.aborted) return;
        const lastPage = Math.max(1, Math.ceil(nextInbox.total / nextInbox.page_size));
        if (page > lastPage) {
          setPage(lastPage);
          return;
        }
        setResult({ owner: userId, key, config: null, inbox: nextInbox, preferences: null, preferencesError: null });
        return;
      }
      const preferencesRequest = fetchSmsPreferences(client, userId, controller.signal).then(
        preferences => ({ preferences, preferencesError: null }),
        () => ({ preferences: null, preferencesError: "暂时无法读取记录方式。请刷新收件箱后重试。" }),
      );
      const [nextConfig, nextInbox, preferenceResult] = await Promise.all([
        fetchSmsConfig(client, userId, controller.signal),
        fetchSmsInbox(client, userId, pagination, controller.signal),
        preferencesRequest,
      ]);
      if (!active || controller.signal.aborted) return;
      setResult({ owner: userId, key, config: nextConfig, inbox: nextInbox, ...preferenceResult });
      setPreferences(preferenceResult.preferences ?? { ...defaultPreferences, mode: nextConfig.mode });
    }
    void load().catch((error: unknown) => {
      if (!active || controller.signal.aborted) return;
      setFailure({ owner: userId, key, setup: error instanceof SmsSetupError, message: error instanceof Error ? error.message : pendingOnly ? "暂时无法读取待确认短信。" : "暂时无法读取短信接入状态。" });
    }).finally(() => clearTimeout(timeout));
    return () => { active = false; clearTimeout(timeout); controller.abort(); };
  }, [client, userId, key, page, pendingOnly]);
  useEffect(() => {
    setBatchOffer(null);
    if (!canLoadBatch) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20_000);
    void previewPendingSms(client, userId, controller.signal).then(preview => {
      if (controller.signal.aborted) return;
      const items = preview.items.flatMap(({ id, draft, eligible }) =>
        eligible && draft?.kind === "expense" && draft.category !== "待分类" ? [{ id, draft }] : []);
      setBatchOffer({ owner: userId, revision, items });
    }).catch(() => {
      // Manual review stays usable when the optional batch preview is unavailable.
    }).finally(() => clearTimeout(timeout));
    return () => { clearTimeout(timeout); controller.abort(); };
  }, [client, userId, revision, canLoadBatch]);
  useEffect(() => {
    setEdits(new Map());
    return () => { actionController.current?.abort(); actionController.current = null; setBusy(false); };
  }, [userId]);
  useEffect(() => {
    if (token) tokenDialog.current?.showModal();
    else tokenDialog.current?.close();
  }, [token]);

  function refresh() { setRevision(value => value + 1); }
  async function refreshInbox() {
    await run(async () => {
      const state = store.getState();
      if (state.ready && !state.dirty && state.phase !== "conflict" && !state.recoveryError) return refreshSmsLedger(store);
    });
  }
  function clearSecret() { setSecret(null); setRevealed(false); tokenDialog.current?.close(); }
  async function run(action: (signal: AbortSignal) => Promise<string | void>, refreshAfter = true) {
    if (actionController.current) return;
    const owner = userId;
    const controller = new AbortController();
    actionController.current = controller; setBusy(true); setNotice("");
    const timeout = setTimeout(() => { controller.abort(); if (ownerRef.current === owner) setNotice("操作超时，请刷新状态后再重试；不要连续重复提交。"); }, 20_000);
    try {
      const message = await action(controller.signal);
      if (controller.signal.aborted || ownerRef.current !== owner) return;
      if (message) setNotice(message);
      if (refreshAfter) refresh();
    } catch (error) {
      if (!controller.signal.aborted && ownerRef.current === owner) setNotice(error instanceof Error ? error.message : "操作未完成，请检查网络后重试。");
    } finally {
      clearTimeout(timeout);
      if (actionController.current === controller) { actionController.current = null; if (ownerRef.current === owner) setBusy(false); }
    }
  }
  async function createToken() {
    if (!config || settingsUnavailable) return;
    if (config.enabled && !window.confirm("更换令牌后，原有 iPhone 自动化会停止接收，需更新手机里的令牌。确定更换吗？")) return;
    await run(async signal => {
      // The legacy endpoint keeps handling its existing senders while iPhone confirmation uses the new shortcut.
      const legacyMode = selectedPreferences.mode === "iphone" ? (config.enabled ? config.mode : "review") : selectedPreferences.mode;
      const response = await rotateSmsToken(client, userId, legacyMode, signal);
      if (!signal.aborted && ownerRef.current === userId) { setSecret({ owner: userId, value: response.token }); setRevealed(false); }
      if (storedPreferences && preferencesChanged && !signal.aborted) {
        try { await setSmsPreferences(client, userId, selectedPreferences, signal); }
        catch { return "接入令牌已生成。记录方式未确认，请保存令牌后重新核对记录方式。"; }
      }
      return "接入已启用。请保存令牌，并完成手机上的自动化配置。";
    });
  }
  async function saveRecordingMode() {
    if (settingsUnavailable || !preferencesChanged) return;
    await run(async signal => {
      if (storedPreferences) await setSmsPreferences(client, userId, selectedPreferences, signal);
      else if (selectedPreferences.mode !== "iphone") await setSmsMode(client, userId, selectedPreferences.mode, signal);
      return "记录方式已更新，仅对之后收到的短信生效。";
    });
  }
  async function stopIntake() {
    if (!window.confirm("停用接入后，手机上的接入令牌会立即失效，已有待确认短信仍可处理。确定停用吗？")) return;
    await run(async signal => {
      await revokeSmsToken(client, userId, signal);
      clearSecret();
      return "已停用接入，手机里的旧令牌立即失效。";
    });
  }
  async function copy(value: string, message: string) {
    const owner = userId;
    try { await navigator.clipboard.writeText(value); if (ownerRef.current === owner) setNotice(message); }
    catch { if (ownerRef.current === owner) setNotice("复制未完成，请长按内容手动复制。" ); }
  }
  async function confirm(id: string, draft: SmsDraft, remember: boolean) {
    if (!canConfirmSms(store.getState())) { setNotice("请先返回账本完成同步或处理冲突，再确认这条短信。" ); return; }
    await run(async signal => {
      await confirmSms(client, userId, id, draft, signal, remember);
      if (signal.aborted) return;
      editReceipt(id);
      if (remember) onRulesChanged?.();
      const refreshNotice = await refreshSmsLedger(store);
      return `已确认并记入云端账本。${refreshNotice}`;
    });
  }
  async function dismiss(id: string) { await run(async signal => { await dismissSms(client, userId, id, signal); if (!signal.aborted) editReceipt(id); return "已忽略这条短信，原文已移除。"; }); }

  function openBatchReview() {
    if (!availableBatch || !batchItems.length || !canConfirmSms(store.getState())) return;
    setNotice("");
    setBatchReview({ ...availableBatch, items: batchItems, selectedIds: new Set(batchItems.map(item => item.id)) });
  }

  function closeBatchReview() {
    if (actionController.current) return;
    setBatchReview(null);
    if (notice) refresh();
  }

  async function confirmBatchReview() {
    const selected = reviewItems.filter(item => activeBatch?.selectedIds.has(item.id) && !edits.has(editKey(item.id)));
    if (!selected.length) return;
    if (selected.some(item => isPrivatePreview(item.id)) && requireUnlock()) return;
    await run(async signal => {
      if (!canConfirmSms(store.getState())) throw new Error("请先完成账本同步，再批量入账。");
      try {
        const response = await applyPendingSms(client, userId, selected, signal);
        if (signal.aborted || ownerRef.current !== userId) return;
        const refreshNotice = await refreshSmsLedger(store);
        return `已入账 ${response.recorded_count} 笔，剩余 ${response.pending_count} 条待确认。${refreshNotice}`;
      } finally {
        if (!signal.aborted && ownerRef.current === userId) {
          setBatchReview(null);
          refresh();
        }
      }
    }, false);
  }

  const refreshControl = <button type="button" className="button ghost small" disabled={busy}
    onClick={pendingOnly ? refresh : () => void refreshInbox()} aria-label={pendingOnly ? "刷新待确认短信" : "刷新收件箱"}>
    <RefreshCw size={16} aria-hidden="true" />刷新
  </button>;
  const inboxSection = inbox && <section className="sms-inbox" aria-labelledby={pendingOnly ? "sms-pending-title" : "sms-inbox-title"} ref={inboxRegion} tabIndex={-1}>
    <div className="sms-section-heading">
      <div>
        {!pendingOnly && <h2 id="sms-inbox-title">短信收件箱</h2>}
        <p>{pendingOnly ? `共 ${inbox.total} 条待确认短信` : `${inbox.total} 条接收记录`}{!locked && <IncomeEye />}</p>
      </div>
      {pendingOnly ? canConfirm && batchItems.length > 0 && (
        <button className="button primary small" type="button" disabled={busy} onClick={openBatchReview}>批量核对 {batchItems.length} 笔</button>
      ) : refreshControl}
    </div>
    {pendingOnly && availableBatch?.items.some(item => edits.has(editKey(item.id))) &&
      <p className="sms-edit-excluded">已修改的短信需单独确认，不参与批量入账。</p>}
    {!pendingOnly && config && <div className="sms-receipt-meta">
      <span>最近接收 {receivedTime(config.last_received_at)}</span>
      {config.pending_count > 0 && <span>{config.pending_count} 条待确认</span>}
    </div>}
    {(pendingOnly ? inbox.total > 0 : (config?.pending_count ?? 0) > 0) && !canConfirm && <p className="sms-sync-hint" role="status">当前账本尚未完成同步。请先返回账本同步或处理冲突，再确认短信，避免覆盖本机修改。</p>}
    {inbox.items.length ? <div className="sms-messages">{inbox.items.map(item => (
      <InboxCard key={`${userId}:${item.id}:${item.status}`} item={item} store={store} pendingOnly={pendingOnly}
        edit={item.status === "pending" ? edits.get(editKey(item.id)) : undefined} onEdit={value => editReceipt(item.id, value)}
        preview={pendingOnly ? availableBatch?.items.find(candidate => candidate.id === item.id)?.draft : undefined}
        busy={busy} canConfirm={canConfirm} onConfirm={confirm} onDismiss={dismiss} />
    ))}</div> : <div className="sms-inbox-empty">
      <MessageSquare size={30} />
      {pendingOnly ? <h2>没有待确认的短信</h2> : <>
        <h3>等待第一条银行交易短信</h3><p>完成 iPhone 自动化后，新收到的符合条件的银行收支短信会出现在这里。</p><span>退款与群收款先待确认 · 相同短信 24 小时内去重</span>
      </>}
    </div>}
    {inbox.total > PAGE_SIZE && <div className="sms-pagination"><button className="button ghost small" disabled={busy || page <= 1} onClick={() => setPage(value => Math.max(1, value - 1))}><ChevronLeft size={15} />上一页</button><span>{inbox.page} / {Math.max(1, Math.ceil(inbox.total / inbox.page_size))}</span><button className="button ghost small" disabled={busy || inbox.page * inbox.page_size >= inbox.total} onClick={() => setPage(value => value + 1)}>下一页<ChevronRight size={15} /></button></div>}
  </section>;

  return <main className="sms-shell">
    <div className={pendingOnly ? "sms-content sms-pending-content" : "sms-content"}>
      <header className={pendingOnly ? "sms-pending-topbar" : "sms-topbar"}>
        {!pendingOnly && <span className="sms-brand"><span className="brand-mark" aria-hidden="true"><MessageSquare size={21} /></span><strong>Moneytrail</strong></span>}
        <button className="button ghost" onClick={() => { clearSecret(); onBack(); }}><ArrowLeft size={16} />{pendingOnly ? "返回总览" : "返回账本"}</button>
        {pendingOnly && <>
          <h1 id="sms-pending-title" ref={pendingHeading} tabIndex={-1}>待确认短信</h1>
          {inbox && refreshControl}
        </>}
      </header>
      {!pendingOnly && <section className="sms-intro"><h1>短信自动记账</h1>
        {setupFirst && inbox && <button className="button ghost small" type="button" onClick={() => {
          inboxRegion.current?.focus({ preventScroll: true });
          inboxRegion.current?.scrollIntoView({ block: "start" });
        }}>查看收件箱</button>}
      </section>}

      <div className="sms-notice" role="status" aria-live="polite">{!activeBatch && notice}</div>
      {canRefreshLedger && syncState.phase !== "saved" && syncState.phase !== "syncing" && <div className="sms-sync-hint" role="status"><p>首页账目尚未刷新。{syncState.message}</p><button className="button secondary small" disabled={busy} onClick={() => void refreshInbox()}><RefreshCw size={15} />重试账本同步</button></div>}
      {loading ? <section className="sms-state" role="status"><RefreshCw className="auth-spinning" size={24} /><h2>{pendingOnly ? "正在读取待确认短信" : "正在读取接入状态"}</h2>{!pendingOnly && <p>正在连接当前账户的短信收件箱。</p>}</section> : currentFailure ? <section className="sms-state"><ShieldCheck size={28} /><h2>{pendingOnly ? "暂时无法读取待确认短信" : currentFailure.setup ? "短信接入尚未开通" : "暂时无法读取短信接入"}</h2><p role="alert">{currentFailure.message}</p>{!pendingOnly && currentFailure.setup && <p>请联系应用维护者完成短信接入配置，已有账本仍可使用。</p>}<button className="button secondary" onClick={refresh}><RefreshCw size={16} />{pendingOnly ? "重试" : "重新检查"}</button></section> : pendingOnly ? inboxSection : config && inbox && <>
        <div className="sms-main-grid">
          {!setupFirst && inboxSection}
          <div className="sms-secondary">
          <details className="sms-setup-card sms-disclosure" open={setupOpen} onToggle={event => setSetupOpen(event.currentTarget.open)}>
            <summary><span>接收与记录 <small>{config.enabled ? "已启用" : "未启用"}</small></span><ChevronDown size={16} aria-hidden="true" /></summary>
            <div className="sms-disclosure-body">
            <p className="sms-section-description">退款、其他收入及农中建招支出先待确认。</p>
            <SmsRecordingOptions preferences={preferences} iphoneAvailable={Boolean(storedPreferences)} disabled={busy || settingsUnavailable} onChange={setPreferences} />
            {current?.preferencesError && <p className="sms-group-rule" role="alert">{current.preferencesError}</p>}
            <p className="sms-group-rule"><ShieldCheck size={15} />“财付通-群收款”始终待确认，由你判断是消费还是转账。</p>
            {!config.enabled && <p className="sms-forward-consent">启用表示你同意由自己配置的 iPhone 自动化，将筛选后的银行收支短信转发至当前账户。请勿转发验证码或其他私人短信。</p>}
            <div className="sms-setup-actions">{config.enabled ? <>
              <button className="button primary" disabled={busy || settingsUnavailable || !preferencesChanged} onClick={() => void saveRecordingMode()}>保存记录方式</button>
            </> : <button className="button primary" disabled={busy || settingsUnavailable} onClick={() => void createToken()}><KeyRound size={16} />同意转发并启用</button>}</div>
            {iphoneMode ? <section className="sms-shortcut-setup" aria-labelledby="sms-category-shortcut-title">
              <h3 id="sms-category-shortcut-title">在 iPhone 上接入</h3>
              {categoryShortcutCompatible ? <>
                <p className="sms-shortcut-intro">新版支持先确认微信转账的用途。将源文件保存到 Mac 的「下载」，在终端签名。</p>
                <a className="button secondary sms-shortcut-install" href={categoryShortcutDownload} download={categoryShortcutFile}>下载未签名快捷指令</a>
                <div className="sms-copy-field"><code>{signCategoryShortcut}</code><button className="button secondary small" onClick={() => void copy(signCategoryShortcut, "签名命令已复制。")}><Copy size={14} />复制签名命令</button></div>
                <p className="sms-shortcut-boundary">把 <code>{signedShortcutFile}</code> 传到 iPhone，在「文件」里添加，填入已有接入令牌。更新原来的「信息」自动化，让它立即运行新版并传入短信正文。首次运行时在解锁状态下允许联网。</p>
              </> : <p className="sms-shortcut-intro">请使用为当前部署配置的分类确认快捷指令，并绑定「信息」自动化。</p>}
            </section> : <SmsShortcutSetup projectUrl={projectUrl} config={config} busy={busy} bankCode={selectedSetupBank} onBankChange={code => setSetupBank({ owner: userId, code })} onRefresh={() => void refreshInbox()} />}
            {!iphoneMode && !simpleTemplate && <details className="sms-guide"><summary><span><Smartphone size={17} />iPhone 配置步骤</span><ChevronDown size={16} /></summary><div>
              <p className="sms-guide-intro">以下为高级手动配置。收入接入使用上方收支新版；旧工行和农中建安装链接仅用于支出。其他部署需按当前项目地址和公开密钥制作配套指令，以下网络字段共用。</p>
              <p className="sms-guide-intro">新收支自动化使用实际发件人、完整短信输入和本地收支筛选。创建个人自动化后，新短信才能触发；网站无法直接读取短信历史。</p>
              <ol><li>打开 iPhone「快捷指令」→「自动化」→「＋」→「信息」。发件人选择银行短信的实际号码，“信息包含”留空，选择「立即运行」。</li><li>添加「从输入中获取文本」，输入选择「快捷指令输入／信息正文」。使用配套收支模板的「匹配文本」规则核对唯一银行来源与交易动作，排除验证码；仅在匹配有值时继续网络请求。</li><li>添加「获取 URL 内容」，填入下方接收地址，方法选 <strong>POST</strong>，请求体选 <strong>JSON</strong>。添加两个文本字段：<code>p_token</code> 填刚保存的接入令牌；<code>p_message</code> 选择上一步的短信文本变量。</li><li>在请求头添加 <code>apikey</code>，值填下方公开密钥；添加 <code>Content-Type</code>，值为 <code>application/json</code>。保存自动化。</li><li>下一条真实银行交易短信到达后，打开这里点击「刷新收件箱」，核对最近接收时间、金额与状态。请勿为了测试通知而提交虚构交易。</li></ol>
              <div className="sms-copy-field"><span>接收地址</span><code>{endpoint}</code><button className="button secondary small" onClick={() => void copy(endpoint, "接收地址已复制。")}><Copy size={14} />复制接收地址</button></div>
              <div className="sms-copy-field"><span>公开密钥（apikey）</span>{publicConfig?.url === projectUrl.replace(/\/$/, "") ? <><code>{publicConfig.publishableKey}</code><button className="button secondary small" onClick={() => void copy(publicConfig.publishableKey, "公开密钥已复制。")}><Copy size={14} />复制公开密钥</button></> : <p>请使用此 Supabase 项目的 Publishable key。不要填写 Secret key。</p>}</div>
              <p className="sms-guide-footnote">接入令牌仅允许提交短信，不能读取账本。请保存在自己的快捷指令中，不要分享。离线发送失败不会自动补传，已有短信也不会自动导入；漏记时仍可粘贴短信补录。</p>
            </div></details>}
            {config.enabled && <details className="sms-guide">
              <summary>管理接入<ChevronDown size={16} aria-hidden="true" /></summary>
              <div>
                <p className="sms-guide-intro">有效令牌可继续使用。更换或停用会使旧令牌失效。</p>
                <div className="sms-setup-actions">
                  <button className="button secondary" disabled={busy || settingsUnavailable} onClick={() => void createToken()}><KeyRound size={15} />更换接入令牌</button>
                  <button className="button ghost" disabled={busy} onClick={() => void stopIntake()}>停用接入</button>
                </div>
              </div>
            </details>}
            </div>
          </details>
          {!setupFirst && <>
            <details className="sms-setup-card sms-disclosure" open={diagnosticsOpen} onToggle={event => setDiagnosticsOpen(event.currentTarget.open)}>
              <summary><span>接收诊断</span><ChevronDown size={16} aria-hidden="true" /></summary>
              {diagnosticsOpen && <div className="sms-disclosure-body">
                <SmsActivitySummary client={client} userId={userId} refreshKey={revision} />
                <details className="sms-guide"><summary>未收到或未识别时，怎么核对与补录？</summary><div>
                  <p>先确认真实发件人、自动化输入和运行权限。用新短信检查最近接收时间，接入已启用仅表示服务器可接收。</p>
                  <p>发送失败不会自动补传。先核对收件箱和账本，再通过「导入与补录」粘贴短信或识别付款截图。</p>
                  <button type="button" className="button secondary small" onClick={onBack}>返回账本补录</button>
                </div></details>
              </div>}
            </details>
            <details className="sms-setup-card sms-disclosure" open={classificationOpen} onToggle={event => setClassificationOpen(event.currentTarget.open)}>
              <summary><span>分类与历史整理</span><ChevronDown size={16} aria-hidden="true" /></summary>
              {classificationOpen && <SmsClassificationTools key={userId} hasEdit={id => edits.has(editKey(id))} isPrivatePreview={isPrivatePreview} client={client} userId={userId} store={store} busy={busy} canWrite={canConfirm} iphoneAvailable={Boolean(storedPreferences)} run={action => run(action, false)} onServerWrite={refresh} onRulesChanged={onRulesChanged} />}
            </details>
          </>}
          </div>
          {setupFirst && inboxSection}
        </div>
      </>}
      {!pendingOnly && <footer className="sms-footer"><ShieldCheck size={14} /><p>账本与收件箱按账户隔离。入账后移除原文，脱敏凭据长期保留在账本中；历史记录可能没有凭据。忽略不会新增账目或凭据。</p></footer>}
    </div>
    {activeBatch && <SmsBatchReview items={reviewItems} selectedIds={activeBatch.selectedIds} busy={busy} canConfirm={canConfirm}
      error={notice || (canConfirm ? undefined : "请先完成账本同步，再批量入账。")}
      onChange={selectedIds => setBatchReview(currentReview => currentReview && { ...currentReview, selectedIds })}
      onClose={closeBatchReview} onConfirm={() => void confirmBatchReview()} />}
    {!pendingOnly && <dialog className="sms-token-dialog" ref={tokenDialog} onCancel={clearSecret} onClose={clearSecret} aria-labelledby="sms-token-title">
      <div className="sms-token-heading"><KeyRound size={25} /><button className="icon-button" aria-label="关闭令牌窗口" onClick={clearSecret}><X size={18} /></button></div>
      <h2 id="sms-token-title">接入令牌，仅显示这一次</h2>
      <p>请先复制并保存令牌，再填写到手机快捷指令中。关闭后无法再次查看，可通过更换令牌重新生成。</p>
      <div className="sms-token-value"><code>{revealed ? token : "mt_sms_••••••••••••••••••••••••"}</code></div>
      <div className="sms-token-tools">
        <button className="button secondary" onClick={() => void copy(token, "接入令牌已复制，请粘贴到自己的快捷指令中。")}><Copy size={16} />复制令牌</button>
        <button className="button ghost" onClick={() => setRevealed(value => !value)}>{revealed ? <EyeOff size={16} /> : <Eye size={16} />}{revealed ? "隐藏令牌" : "显示令牌"}</button>
      </div>
      <p className="sms-token-warning">令牌持有者可向你的收件箱提交短信。请勿发到聊天、公开仓库或分享链接中。</p>
      <button className="button primary sms-token-done" onClick={clearSecret}><Check size={16} />我已保存</button>
    </dialog>}
  </main>;
}
