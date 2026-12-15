import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type FormEvent,
} from "react";
import {
  ArrowDownLeft,
  ArrowDownToLine,
  ArrowRight,
  ArrowUpToLine,
  BarChart3,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  Coffee,
  CreditCard,
  FileText,
  Home,
  LayoutDashboard,
  BookOpen,
  BusFront,
  CircleDashed,
  Gift,
  Heart,
  HeartPulse,
  Inbox,
  Popcorn,
  Smartphone,
  Tags,
  List,
  LockKeyhole,
  Pencil,
  Plus,
  Settings,
  ShieldCheck,
  ShoppingBag,
  Trash2,
  Upload,
  Wallet,
  X,
} from "lucide-react";
import {
  CATEGORIES,
  currentMonth,
  findDuplicates,
  formatMoney,
  parseAmount,
  normalizeTransactionCategory,
  summarize,
  validateTransaction,
  type DraftTransaction,
  type Transaction,
  type TransactionKind,
  type Source,
} from "./lib/ledger";
import MonthPicker, { FIRST_MONTH, LAST_MONTH } from "./components/MonthPicker";
import OverviewBill from "./components/OverviewBill";
import LedgerList, { LedgerActions } from "./components/LedgerList";
import { initialFilter, type LedgerFilter } from "./lib/dailyLedger";
import { parseCsv, parseSms } from "./lib/parsers";
import {
  emptyData,
  exportBackup,
  exportCsv,
  importBackup,
  type AppData,
} from "./lib/storage";
import type { LedgerSaveOptions, LedgerStore } from "./lib/cloudStore";
import { localLedgerStore } from "./lib/ledgerStore";
import { categoryText, DetailField, IncomeCategoryField, RefundOriginalField, SmsEvidenceDisclosure, TransactionDateInput } from "./components/TransactionMetadata";
import { incomeCategoryLabel } from "./lib/incomeCategories";
import { EXPENSE_DETAILS } from "./lib/expenseCategories";
import TransferDetailsField from "./components/TransferDetailsField";
import { readTransferDetails, transferDirectionLabel } from "./lib/transferDetails";
import { canOfferMerchantMemory } from "./components/merchantMemory";
import { frequentMerchants } from "./lib/frequentMerchants";
import "./transaction-editor.css";
import { IncomePrivacySettings, useIncomePrivacy } from "./components/IncomePrivacy";
import AppUpdateSettings from "./components/AppUpdateSettings";
import QuickStartSettings from "./components/QuickStartSettings";
import AlipayScreenshotCapture from "./components/AlipayScreenshotCapture";
import ScreenshotCaptureSettings from "./components/ScreenshotCaptureSettings";
import { clearScreenshotIntake, getScreenshotIntake, subscribeScreenshotIntake } from "./lib/screenshotIntake";
import type { PaymentScreenshotCandidate } from "./lib/paymentScreenshot";
import { classifyMerchant, merchantKey, type MerchantRule, type MerchantRuleIntent } from "./lib/merchantClassification";
import { clearLocalBackupMetadata, dismissLocalBackupReminder, localBackupReminderDue, observeLocalLedger, readLocalBackupMetadata, recordLocalBackupExport } from "./lib/backupMetadata";

import { AnnualBudgetEditor, MonthlyReview, NextMonthBudgetEditor } from "./components/MonthlyReview";
import type { AnnualBudget } from "./lib/reviewBudget";

const EMPTY_ANNUAL_BUDGETS: AnnualBudget[] = [];

type Page = "overview" | "transactions" | "review" | "capture" | "settings";
const PAGE_TITLES: Record<Page, string> = {
  overview: "总览",
  transactions: "账目",
  review: "复盘",
  capture: "导入与补录",
  settings: "设置",
};
type Preview = {
  key: string;
  draft: DraftTransaction;
  selected: boolean;
  warnings: string[];
  duplicates: Transaction[];
  original: DraftTransaction;
  remember?: boolean;
};
const KIND_NAMES: Record<TransactionKind, string> = {
  expense: "支出",
  refund: "退款",
  transfer: "转账 / 充值 / 还款",
  income: "收入",
};
const SOURCE_NAMES: Record<Source, string> = {
  manual: "手动",
  sms: "银行短信",
  wechat: "微信支付",
  alipay: "支付宝",
  csv: "账单导入",
};
const COLORS = [
  "#d0cdc6",
  "#a7a39a",
  "#c6b395",
  "#8f949f",
  "#7d7b83",
  "#b8aea7",
  "#757e85",
  "#9f968d",
  "#64666e",
];
const NAV = [
  { page: "overview", name: "总览", Icon: LayoutDashboard },
  { page: "transactions", name: "账目", Icon: List },
  { page: "review", name: "复盘", Icon: BarChart3 },
  { page: "settings", name: "设置", Icon: Settings },
] as const;
const uid = () =>
  globalThis.crypto?.randomUUID?.() ??
  `mt-${Date.now()}-${Math.random().toString(36).slice(2)}`;
function localNow() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}T${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
function newDraft(): DraftTransaction {
  return {
    kind: "expense",
    amountCents: 0,
    date: localNow(),
    merchant: "",
    category: "待分类",
    source: "manual",
    note: "",
  };
}
function memoryIntent(draft: DraftTransaction, transactionId: string): MerchantRuleIntent {
  return { transactionId, merchant: draft.merchant, category: draft.category, ...(draft.subcategory ? { subcategory: draft.subcategory } : {}) };
}
function download(
  text: string,
  filename: string,
  type = "application/json;charset=utf-8",
) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function messageOf(error: unknown) {
  return error instanceof Error ? error.message : "操作未完成，请重试。";
}
const categoryIcons: Record<string, typeof Coffee> = {
  食品酒水: Coffee,
  衣着与美妆: ShoppingBag,
  居住与家用: Home,
  交通出行: BusFront,
  休闲娱乐: Popcorn,
  医疗保健: HeartPulse,
  学习培训: BookOpen,
  人情往来: Gift,
  通讯: Smartphone,
  待分类: CircleDashed,
};

function amountText(t: DraftTransaction) {
  return `${t.kind === "expense" ? "−" : t.kind === "transfer" ? "" : "+"}${formatMoney(t.amountCents)}`;
}

function Modal({
  title,
  children,
  onClose,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const el = ref.current;
    el?.showModal();
    return () => el?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="modal"
      aria-labelledby={id}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          const r = e.currentTarget.getBoundingClientRect();
          if (
            e.clientX < r.left ||
            e.clientX > r.right ||
            e.clientY < r.top ||
            e.clientY > r.bottom
          )
            onClose();
        }
      }}
    >
      <div className="modal-header">
        <h2 id={id}>{title}</h2>
        <button
          className="button icon ghost"
          aria-label="关闭弹窗"
          onClick={onClose}
        >
          <X size={20} />
        </button>
      </div>
      {children}
    </dialog>
  );
}

function TransactionEditor({
  initial,
  transactions,
  title,
  saveError,
  merchantRules,
  canLearn,
  isNew,
  initialRemember,
  memoryOriginal = initial,
  onSave,
  onClose,
}: {
  initial: DraftTransaction;
  transactions: Transaction[];
  title: string;
  saveError?: string;
  merchantRules: MerchantRule[];
  canLearn: boolean;
  isNew: boolean;
  initialRemember?: boolean;
  memoryOriginal?: DraftTransaction;
  onSave: (draft: DraftTransaction, remember: boolean, explicitChoice: boolean) => boolean;
  onClose: () => void;
}) {
  const privacy = useIncomePrivacy();
  const [draft, setDraft] = useState(() => normalizeTransactionCategory(initial));
  const protectsIncome = initial.kind === "income" || memoryOriginal.kind === "income" || draft.kind === "income";
  const [amount, setAmount] = useState(
    initial.amountCents ? (initial.amountCents / 100).toFixed(2) : "",
  );
  const [error, setError] = useState("");
  const [amountError, setAmountError] = useState(false);
  const amountInput = useRef<HTMLInputElement>(null);
  const [explicitChoice, setExplicitChoice] = useState(initialRemember !== undefined);
  const [remember, setRemember] = useState(initialRemember ?? true);
  const automaticMerchant = useRef<string | null>(null);
  const [shortcutKey, setShortcutKey] = useState("");
  const manualEntry = isNew && initial.source === "manual" && !initial.amountCents && !initial.merchant;
  const shortcuts = useMemo(() => manualEntry ? frequentMerchants(transactions, initial.date) : [],
    [manualEntry, transactions, initial.date]);
  useEffect(() => {
    // React's autoFocus may run before the native dialog opens.
    if (manualEntry) amountInput.current?.focus();
  }, [manualEntry]);
  const canRemember = canLearn && canOfferMerchantMemory(memoryOriginal, draft, explicitChoice, isNew);
  if (protectsIncome && privacy.locked) {
    return <Modal title={title} onClose={onClose}>
      <div className="modal-body">
        <button className="button secondary" type="button" onClick={privacy.requestUnlock}>
          <LockKeyhole size={16} />解锁后继续编辑
        </button>
      </div>
    </Modal>;
  }
  function withPersonalCategory(next: DraftTransaction) {
    if (!isNew || explicitChoice || next.kind !== "expense") return next;
    const match = classifyMerchant(next.merchant, merchantRules);
    if (match.reason === "个人商户规则") return { ...next, category: match.category, subcategory: match.subcategory || "未细分" };
    return automaticMerchant.current ? { ...next, category: initial.category, subcategory: initial.subcategory } : next;
  }
  function applyPersonalCategory(next: DraftTransaction) {
    const classified = withPersonalCategory(next);
    automaticMerchant.current = isNew && !explicitChoice && next.kind === "expense" && classifyMerchant(next.merchant, merchantRules).reason === "个人商户规则" ? merchantKey(next.merchant) : null;
    setDraft(classified);
  }
  function changeKind(kind: TransactionKind) {
    if (kind === draft.kind) return;
    if (kind === "income" && privacy.requireUnlock()) return;
    const next = { ...draft, kind };
    if (shortcutKey) {
      setShortcutKey("");
      if (!explicitChoice) {
        next.category = initial.category;
        delete next.subcategory;
      }
    }
    if (kind === "income") {
      next.category = "其他";
      next.subcategory = incomeCategoryLabel();
    } else if (kind === "transfer" || draft.kind === "transfer" || draft.kind === "income") {
      next.category = "待分类";
      delete next.subcategory;
    }
    if (kind !== "refund") delete next.linkedTransactionId;
    automaticMerchant.current = null;
    applyPersonalCategory(next);
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    if (protectsIncome && privacy.requireUnlock()) return;
    const cents = parseAmount(amount);
    if (cents === null) {
      setAmountError(true);
      amountInput.current?.focus();
      return;
    }
    // A shortcut already resolved the rule visible at selection time. A later sync
    // must not silently change the classification at submission.
    const classified = shortcutKey ? draft : withPersonalCategory(draft);
    const next = normalizeTransactionCategory({
      ...classified,
      amountCents: cents,
      merchant: draft.merchant.trim(),
      note: draft.note.trim(),
      ...(classified.kind !== "income" && classified.kind !== "transfer" && classified.subcategory ? { subcategory: classified.subcategory.trim() || "未细分" } : {}),
    });
    // The account saver retains a previous detail when a client omits it.
    if (!next.subcategory && initial.subcategory && (initial.kind === "transfer" || next.kind === "transfer")) next.subcategory = "未细分";
    if (next.kind !== "refund") delete next.linkedTransactionId;
    if (!validateTransaction({ ...next, id: "validation" })) {
      setError("请检查金额、日期和商户，日期需为有效的本地时间。");
      return;
    }
    if (onSave(next, canRemember && remember, explicitChoice)) onClose();
  }
  const categoryField = (
    <div className="form-field full transaction-editor-categories">
      <div className="form-field">
        <label htmlFor="tx-category">一级分类</label>
        <select id="tx-category" value={draft.category} onChange={(e) => {
          setExplicitChoice(true);
          automaticMerchant.current = null;
          setDraft({ ...draft, category: e.target.value, subcategory: "未细分" });
        }}>
          {CATEGORIES.map(category => <option key={category}>{category}</option>)}
        </select>
      </div>
      {EXPENSE_DETAILS[draft.category] && <DetailField
        key={draft.linkedTransactionId ?? ""}
        category={draft.category}
        value={draft.subcategory}
        onChange={subcategory => {
          setExplicitChoice(true);
          automaticMerchant.current = null;
          setDraft({ ...draft, subcategory });
        }}
      />}
    </div>
  );
  return (
    <Modal title={title} onClose={onClose}>
      <form className="transaction-editor" onSubmit={submit}>
        <div className="modal-body">
          <div className="form-grid transaction-main-fields">
            <div className="form-field">
              <label htmlFor="tx-amount">金额（元）</label>
              <input
                id="tx-amount"
                ref={amountInput}
                autoFocus
                inputMode="decimal"
                placeholder="0.00"
                required
                value={amount}
                data-long={amount.length > 8}
                onChange={(e) => { setAmount(e.target.value); setAmountError(false); }}
                aria-invalid={amountError}
                aria-describedby={amountError ? "tx-amount-error" : undefined}
                maxLength={16}
              />
            </div>
            <div className="form-field">
              <label htmlFor="tx-kind">类型</label>
              <select
                id="tx-kind"
                value={draft.kind}
                onChange={(e) => changeKind(e.target.value as TransactionKind)}
              >
                {Object.entries(KIND_NAMES).map(([k, v]) => (
                  <option key={k} value={k}>
                    {k === "transfer" ? "转账" : v}
                  </option>
                ))}
              </select>
            </div>
            {amountError && <p id="tx-amount-error" className="form-field full text-danger" role="alert">金额需大于 0，最多两位小数。</p>}
            <div className="form-field full">
              <label htmlFor="tx-merchant">商户 / 对方</label>
              <input
                id="tx-merchant"
                required
                maxLength={150}
                placeholder="例如：楼下咖啡店"
                value={draft.merchant}
                onChange={(e) => {
                  const merchant = e.target.value;
                  const appliedKey = automaticMerchant.current || shortcutKey;
                  if (!explicitChoice && appliedKey && merchantKey(merchant) !== appliedKey) {
                    automaticMerchant.current = null;
                    setShortcutKey("");
                    setDraft({ ...draft, merchant, category: initial.category, subcategory: initial.subcategory });
                  } else setDraft({ ...draft, merchant });
                }}
                onBlur={() => { if (!shortcutKey) applyPersonalCategory(draft); }}
              />
              {shortcuts.length > 0 && draft.kind === "expense" && !explicitChoice && (!draft.merchant.trim() || shortcutKey) && (
                <div className="merchant-shortcuts" role="group" aria-label="常用商户">
                  {shortcuts.map(shortcut => (
                    <button type="button" key={shortcut.merchant} title={shortcut.merchant}
                      aria-current={draft.merchant === shortcut.merchant || undefined}
                      onClick={() => {
                        automaticMerchant.current = null;
                        setShortcutKey(merchantKey(shortcut.merchant));
                        setDraft(withPersonalCategory({ ...draft, ...shortcut }));
                      }}>
                      {shortcut.merchant}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="form-field full">
              <label htmlFor="tx-date">发生时间</label>
              <TransactionDateInput id="tx-date" value={draft.date} onChange={date => setDraft({ ...draft, date })} />
            </div>
            {draft.kind === "refund" && (
              <RefundOriginalField full value={draft.linkedTransactionId}
                other={transactions.filter(t => t.kind === "expense").sort((a, b) => b.date.localeCompare(a.date))}
                onChange={id => {
                  const original = transactions.find(t => t.id === id && t.kind === "expense");
                  setDraft({
                    ...draft,
                    linkedTransactionId: original?.id,
                    category: original?.category ?? draft.category,
                    subcategory: original ? original.subcategory : draft.subcategory,
                    platform: original ? original.platform : draft.platform,
                  });
                }}
              />
            )}
            {draft.kind === "income" ? <IncomeCategoryField full value={draft.subcategory} onChange={subcategory => {
              automaticMerchant.current = null;
              setDraft({ ...draft, category: "其他", subcategory });
            }} /> : draft.kind === "transfer" ? <TransferDetailsField full value={draft.subcategory} onChange={subcategory => {
              setDraft({ ...draft, subcategory });
            }} /> : categoryField}
            {draft.kind === "refund" && <p className="form-field full help-text">退款计入实际到账月份。</p>}
            {draft.kind === "transfer" && <p className="form-field full help-text">转账、充值和还款不计入消费。</p>}
          </div>
          <details className="transaction-editor-details">
            <summary>更多信息</summary>
            <div className="form-grid">
              <div className="form-field full">
                <label htmlFor="tx-note">备注（可选）</label>
                <textarea id="tx-note" rows={2} maxLength={1000} value={draft.note}
                  onChange={(e) => setDraft({ ...draft, note: e.target.value })} />
              </div>
              {draft.kind !== "income" && draft.platform && <p className="form-field full help-text">消费平台 {draft.platform}</p>}
            </div>
            {draft.smsEvidence && <SmsEvidenceDisclosure evidence={draft.smsEvidence} />}
          </details>
          {canRemember && <label className="sms-remember"><input type="checkbox" checked={remember} onChange={event => setRemember(event.target.checked)} />以后这家都这样分类</label>}
          {saveError && (
            <p className="notice warning" role="alert">
              {saveError}
            </p>
          )}
          {error && (
            <p className="notice error" role="alert">
              {error}
            </p>
          )}
        </div>
        <div className="modal-footer transaction-editor-footer">
          <button type="button" className="button secondary" onClick={onClose}>
            取消
          </button>
          <button className="button primary" type="submit">
            <Check size={17} />
            确认保存
          </button>
        </div>
      </form>
    </Modal>
  );
}

function TransactionRow({
  transaction: t,
  grouped,
  onEdit,
  onDelete,
}: {
  transaction: Transaction;
  grouped: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const { locked, requestUnlock } = useIncomePrivacy();
  if (locked && t.kind === "income") {
    return <button className="transaction-entry transaction-row private-income-row" type="button"
      aria-label="解锁查看收入明细" onClick={requestUnlock}>
      <span className="transaction-icon"><Wallet size={18} aria-hidden="true" /></span>
      <span className="transaction-main">收入已隐藏</span>
      <span className="transaction-amount">••••••</span>
      <LockKeyhole className="transaction-chevron" size={15} aria-hidden="true" />
    </button>;
  }
  const Icon =
    t.kind === "refund"
      ? ArrowDownLeft
      : t.kind === "transfer"
        ? CreditCard
        : t.kind === "income" ? Wallet
        : t.subcategory === "公益捐款" ? Heart : categoryIcons[t.category] ?? Wallet;
  const transfer = t.kind === "transfer" ? readTransferDetails(t.subcategory) : null;
  const direction = transfer?.direction ? transferDirectionLabel(transfer.direction, transfer.purpose) : undefined;
  const legacyTransferCategory = transfer && [t.category !== "待分类" && t.category,
    !transfer.purpose && !direction && t.subcategory !== "未细分" && t.subcategory].filter(Boolean).join(" · ");
  const detail = !transfer && t.kind !== "income" && t.subcategory && t.subcategory !== "未细分" ? t.subcategory : null;
  const category = t.kind === "income" ? incomeCategoryLabel(t.subcategory) : transfer ? [transfer.purpose || "转账", direction].filter(Boolean).join(" · ")
    : detail || t.category;
  const kind = t.kind === "refund" ? KIND_NAMES.refund : undefined;
  return (
    <details className="transaction-entry">
      <summary className="transaction-row">
        <span className="transaction-icon" data-kind={t.kind} data-category={t.category} aria-hidden="true"><Icon size={19} /></span>
        <span className="transaction-main">
          <span className="transaction-title">{t.merchant}</span>
          <span className="transaction-meta">
            {[grouped ? t.date.slice(11) : t.date.replace("T", " ").slice(5), kind].filter(Boolean).join(" · ")} · {detail && <span className="transaction-parent">{t.category} · </span>}{category}
          </span>
        </span>
        <span className={`transaction-amount ${t.kind === "refund" || t.kind === "income" ? "text-success" : t.kind === "transfer" ? "text-muted" : ""}`}>
          {amountText(t)}
        </span>
        <ChevronDown className="transaction-chevron" size={16} aria-hidden="true" />
      </summary>
      <div className="transaction-details">
        <dl>
          <div><dt>来源</dt><dd>{SOURCE_NAMES[t.source]}</dd></div>
          {transfer ? <>
            {transfer.purpose && <div><dt>转账用途</dt><dd>{transfer.purpose}</dd></div>}
            {direction && <div><dt>资金方向</dt><dd>{direction}</dd></div>}
            {legacyTransferCategory && <div><dt>分类</dt><dd>{legacyTransferCategory}</dd></div>}
          </> : t.kind !== "income" && <div><dt>分类</dt><dd>{t.category} · {t.subcategory || "未细分"}</dd></div>}
          {t.platform && <div><dt>平台</dt><dd>{t.platform}</dd></div>}
          {t.note && <div><dt>备注</dt><dd>{t.note}</dd></div>}
        </dl>
        {t.smsEvidence ? <SmsEvidenceDisclosure evidence={t.smsEvidence} /> : t.source === "sms" && <p className="help-text">此笔没有留存短信凭据。</p>}
        <div className="transaction-actions">
          <button className="button secondary small" type="button" aria-label={`编辑${t.merchant}`} onClick={onEdit}><Pencil size={16} aria-hidden="true" />编辑</button>
          <button className="button ghost small" type="button" aria-label={`删除${t.merchant}`} onClick={onDelete}><Trash2 size={16} aria-hidden="true" />删除</button>
        </div>
      </div>
    </details>
  );
}

export default function App({
  store = localLedgerStore,
  cloudMode = false,
  cloudProjectUrl,
  accountControls,
  accountPanel,
  onSmsAutomation,
  onPendingSms,
  pendingSmsCount = 0,
  merchantRules = [],
  merchantRulesNotice,
  syncNotice,
  merchantRulesLoading = false,
}: {
  store?: LedgerStore;
  cloudMode?: boolean;
  cloudProjectUrl?: string;
  accountControls?: ReactNode;
  accountPanel?: ReactNode;
  onSmsAutomation?: () => void;
  onPendingSms?: () => void;
  pendingSmsCount?: number;
  merchantRules?: MerchantRule[];
  merchantRulesNotice?: ReactNode;
  syncNotice?: ReactNode;
  merchantRulesLoading?: boolean;
}) {
  const privacy = useIncomePrivacy();
  const { requireUnlock } = privacy;
  const { loadData, saveData, restoreData, readStoredRaw } = store;
  const [initial] = useState(() => loadData());
  const [data, setData] = useState<AppData>(initial.data);
  const [recoveryError, setRecoveryError] = useState(initial.error ?? "");
  const [page, setPage] = useState<Page>("overview");
  const [month, setMonth] = useState(currentMonth);
  const calendarMonth = useRef(month);
  const [toast, setToast] = useState("");
  const [notice, setNotice] = useState("");
  const [filter, setFilter] = useState(initialFilter);
  useLayoutEffect(() => {
    if (privacy.locked) setFilter(prev => prev.query ? { ...prev, query: "", allMonths: false } : prev);
  }, [privacy.locked]);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [editor, setEditor] = useState<{
    draft: DraftTransaction;
    id?: string;
    previewKey?: string;
    onSaved?: (draft: DraftTransaction) => void;
  } | null>(null);
  const [budgetOpen, setBudgetOpen] = useState(false);
  const [reviewEditor, setReviewEditor] = useState<{ annualYear: number } | { baseMonth: string } | null>(null);
  const annualBudgets = data.annualBudgets ?? EMPTY_ANNUAL_BUDGETS;
  const [today, setToday] = useState(() => localNow().slice(0, 10));
  const [screenshotSetupOpen, setScreenshotSetupOpen] = useState(false);
  const [budgetInput, setBudgetInput] = useState("");
  const [captureMode, setCaptureMode] = useState<"sms" | "csv" | "screenshot">("sms");
  const [capturePreviewMode, setCapturePreviewMode] = useState<"sms" | "csv" | null>(null);
  const incomingScreenshot = useSyncExternalStore(subscribeScreenshotIntake, getScreenshotIntake, () => null);
  const [smsText, setSmsText] = useState("");
  const [previews, setPreviews] = useState<Preview[]>([]);
  const privatePreview = capturePreviewMode === "sms" ||
    previews.some(p => p.draft.kind === "income" || p.original.kind === "income");
  const previewLocked = privacy.locked && privatePreview;
  const [importMessages, setImportMessages] = useState<string[]>([]);
  const [importing, setImporting] = useState(false);
  const [previewLimit, setPreviewLimit] = useState(30);
  const csvRef = useRef<HTMLInputElement>(null);
  const backupRef = useRef<HTMLInputElement>(null);
  const [backupMetadata, setBackupMetadata] = useState(() => cloudMode ? null : readLocalBackupMetadata());
  const hashProcessed = useRef(false);
  useEffect(() => {
    if (!incomingScreenshot) return;
    setScreenshotSetupOpen(false);
    setPage("capture");
    setCaptureMode("screenshot");
  }, [incomingScreenshot]);
  useEffect(() => {
    if (cloudMode || !data.transactions.length || recoveryError) return;
    const refresh = () => setBackupMetadata(observeLocalLedger(Date.now()));
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [cloudMode, data.transactions.length, recoveryError]);
  const stats = useMemo(
    () => summarize(data.transactions, month, data.budgetCents),
    [data, month],
  );
  const budgetUsage = data.budgetCents > 0 ? Math.min(100, Math.max(0, stats.netCents / data.budgetCents * 100)) : 0;
  const classifiedCategories = stats.categories.filter(item => item.category !== "待分类");
  const unclassifiedNetCents = stats.categories.find(item => item.category === "待分类")?.amountCents ?? 0;
  const categoryScale = Math.max(1, ...classifiedCategories.map(item => Math.abs(item.amountCents)));
  const monthTransactions = useMemo(
    () =>
      data.transactions
        .filter((t) => t.date.startsWith(month))
        .sort((a, b) => b.date.localeCompare(a.date)),
    [data.transactions, month],
  );
  useEffect(() => {
    function followCalendarMonth() {
      const day = localNow().slice(0, 10);
      setToday(day);
      const next = day.slice(0, 7);
      const previous = calendarMonth.current;
      if (next === previous) return;
      calendarMonth.current = next;
      setMonth(selected => selected === previous ? next : selected);
    }
    followCalendarMonth();
    const timer = setInterval(followCalendarMonth, 60_000);
    window.addEventListener("focus", followCalendarMonth);
    document.addEventListener("visibilitychange", followCalendarMonth);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", followCalendarMonth);
      document.removeEventListener("visibilitychange", followCalendarMonth);
    };
  }, [data]);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(""), 4500);
    return () => clearTimeout(timer);
  }, [toast]);
  const editing = useRef(false);
  useEffect(() => {
    editing.current = Boolean(editor || budgetOpen || reviewEditor || previews.length || incomingScreenshot);
  }, [editor, budgetOpen, reviewEditor, previews.length, incomingScreenshot]);
  useEffect(() => {
    function sync() {
      const loaded = loadData();
      setData(loaded.data);
      setRecoveryError(loaded.error ?? "");
      if (editing.current) setNotice(cloudMode ? "账目已从云端或另一页面更新，请检查正在编辑的内容。" : "账目已与此设备的另一个页面同步，请检查正在编辑的内容。");
    }
    return store.subscribe(sync);
  }, [store, cloudMode]);
  useEffect(() => {
    if (hashProcessed.current) return;
    hashProcessed.current = true;
    const params = new URLSearchParams(location.hash.slice(1));
    const text = params.get("sms");
    if (text) {
      history.replaceState(null, "", location.pathname + location.search);
      setPage("capture");
      setCaptureMode("sms");
      if (text.length > 8000)
        setNotice("传入的短信过长，请仅粘贴一条消费短信。");
      else {
        setSmsText(text);
        setNotice("已收到短信内容，请识别并核对后保存。");
      }
    }
  }, []);
  function persist(next: AppData, success?: string, options?: LedgerSaveOptions) {
    if (recoveryError) {
      setNotice("当前数据需要恢复，请先导出原始数据或恢复备份。");
      return false;
    }
    if (next.transactions !== data.transactions) {
      const oldById = new Map(data.transactions.map((t) => [t.id, t]));
      const newById = new Map(next.transactions.map((t) => [t.id, t]));
      const changedMonths = new Set<string>();
      for (const id of new Set([...oldById.keys(), ...newById.keys()])) {
        const oldTx = oldById.get(id);
        const newTx = newById.get(id);
        if (JSON.stringify(oldTx) !== JSON.stringify(newTx)) {
          if (oldTx) changedMonths.add(oldTx.date.slice(0, 7));
          if (newTx) changedMonths.add(newTx.date.slice(0, 7));
        }
      }
      next = {
        ...next,
        billCheckedMonths: next.billCheckedMonths.filter(
          (m) => !changedMonths.has(m),
        ),
      };
    }
    const saved = saveData(next, data, options);
    if (!saved.ok) {
      if (saved.conflict) {
        const latest = loadData();
        setData(latest.data);
        setRecoveryError(latest.error ?? "");
      }
      setNotice(saved.error ?? "保存失败，账目未更改。");
      return false;
    }
    setData(next);
    if (success) setToast(success);
    return true;
  }
  function startBudget() {
    setBudgetInput(data.budgetCents ? (data.budgetCents / 100).toFixed(2) : "");
    setBudgetOpen(true);
  }
  function screenshotDraft(candidate: PaymentScreenshotCandidate): DraftTransaction {
    return {
      kind: candidate.kind, source: candidate.source, amountCents: candidate.amountCents,
      merchant: candidate.merchant.trim(), date: candidate.date ?? "", category: candidate.category,
      ...(candidate.subcategory ? { subcategory: candidate.subcategory } : {}),
      ...(candidate.platform ? { platform: candidate.platform } : {}),
      note: "截图识别",
    };
  }
  function reviewScreenshot(candidate: PaymentScreenshotCandidate, onSaved: (draft: DraftTransaction) => void) {
    setNotice("");
    setEditor({ draft: screenshotDraft(candidate), onSaved });
  }
  function saveScreenshot(candidate: PaymentScreenshotCandidate) {
    const draft = normalizeTransactionCategory(screenshotDraft(candidate));
    if (!validateTransaction({ ...draft, id: "validation" })) {
      setNotice("请检查金额、交易时间和商户后再保存。");
      return false;
    }
    return saveNewTransaction(draft, false);
  }
  function saveEditor(draft: DraftTransaction, remember: boolean, explicitChoice: boolean) {
    if (editor?.previewKey) {
      const others = previews
        .filter((p) => p.key !== editor.previewKey)
        .map((p) => ({ ...p.draft, id: p.key }));
      const duplicates = findDuplicates(draft, [
        ...data.transactions,
        ...others,
      ]);
      setPreviews((prev) =>
        prev.map((p) =>
          p.key === editor.previewKey
            ? {
                ...p,
                draft,
                duplicates,
                remember: canOfferMerchantMemory(p.original, draft, true) ? (explicitChoice ? remember : p.remember) : false,
                selected: duplicates.length ? false : p.selected,
              }
            : p,
        ),
      );
      return true;
    }
    if (editor?.id) {
      const editedId = editor.id;
      const current = data.transactions.find((t) => t.id === editedId);
      const fields = [
        "kind",
        "amountCents",
        "date",
        "merchant",
        "category",
        "source",
        "note",
        "sourceRef",
        "linkedTransactionId",
        "subcategory",
        "platform",
      ] as const;
      if (
        !current ||
        fields.some((field) => current[field] !== editor.draft[field]) ||
        (["text", "receivedAt", "classificationReason", "ruleVersion"] as const).some(field => current.smsEvidence?.[field] !== editor.draft.smsEvidence?.[field])
      ) {
        setNotice(
          "这笔记录已在其他页面修改或删除。本次内容尚未保存，请关闭弹窗并重新打开最新记录后修改。",
        );
        return false;
      }
      const transactions = data.transactions.map((t) => {
        if (t.id === editedId) return { ...draft, id: t.id };
        if (draft.kind !== "expense" && t.linkedTransactionId === editedId) {
          const next = { ...t };
          delete next.linkedTransactionId;
          return next;
        }
        return t;
      });
      return persist({ ...data, transactions }, "这笔账已更新", explicitChoice ? { forgetMerchantRulesFor: [editedId], merchantRules: remember ? [memoryIntent(draft, editedId)] : [] } : undefined);
    }
    const saved = saveNewTransaction(draft, remember);
    if (saved) editor?.onSaved?.(draft);
    return saved;
  }
  function saveNewTransaction(draft: DraftTransaction, remember: boolean) {
    const duplicates = findDuplicates(draft, data.transactions);
    if (
      duplicates.length &&
      !window.confirm(
        `发现 ${duplicates.length} 笔相近记录，可能重复。仍要保存为一笔新记录吗？`,
      )
    )
      return false;
    if (draft.kind === "income" && requireUnlock()) return false;
    const transactionId = uid();
    return persist(
      {
        ...data,
        transactions: [...data.transactions, { ...draft, id: transactionId }],
      },
      "已记下一笔",
      remember ? { merchantRules: [memoryIntent(draft, transactionId)] } : undefined,
    );
  }
  function deleteTransaction(t: Transaction) {
    if (t.kind === "income" && requireUnlock()) return;
    if (
      !window.confirm(
        t.kind === "income" && privacy.enabled ? "删除这笔收入？此操作无法直接撤销，可通过备份恢复。" :
        `删除「${t.merchant}」${formatMoney(t.amountCents)}？此操作无法直接撤销，可通过备份恢复。`,
      )
    )
      return;
    if (t.kind === "income" && requireUnlock()) return;
    const transactions = data.transactions
      .filter((x) => x.id !== t.id)
      .map((x) => {
        if (x.linkedTransactionId !== t.id) return x;
        const next = { ...x };
        delete next.linkedTransactionId;
        return next;
      });
    persist({ ...data, transactions }, "记录已删除");
  }
  function prepareDrafts(drafts: DraftTransaction[], warnings: string[] = []) {
    const known = new Set(
      data.transactions
        .filter((t) => t.sourceRef)
        .map((t) => `${t.source}:${t.kind}:${t.sourceRef}`),
    );
    const seen = new Set<string>();
    let skipped = 0;
    const pending: Preview[] = [];
    for (const draft of drafts) {
      const key = draft.sourceRef
        ? `${draft.source}:${draft.kind}:${draft.sourceRef}`
        : "";
      if (key && (known.has(key) || seen.has(key))) {
        skipped++;
        continue;
      }
      if (key) seen.add(key);
      // Also suggest matches within this import; never silently discard similar amounts.
      const prior = pending.map((p) => ({ ...p.draft, id: p.key }));
      const duplicates = findDuplicates(draft, [
        ...data.transactions,
        ...prior,
      ]);
      pending.push({
        key: uid(),
        draft,
        original: draft,
        selected: duplicates.length === 0,
        duplicates,
        warnings:
          draft.merchant === "待补充商户"
            ? ["短信未提供明确商户，请补充商户和分类。"]
            : [],
      });
    }
    setPreviews(pending);
    setPreviewLimit(30);
    setImportMessages([
      ...warnings,
      ...(skipped ? [`已跳过 ${skipped} 条具有相同来源交易编号的记录。`] : []),
    ]);
  }
  function parseMessage() {
    if (requireUnlock()) return;
    if (merchantRulesLoading) return;
    setCapturePreviewMode("sms");
    const result = parseSms(smsText, new Date(), merchantRules);
    if (!result.draft) {
      setPreviews([]);
      setImportMessages([
        result.error ?? "暂时无法识别，请改为手动记账。",
        ...result.warnings,
      ]);
      return;
    }
    prepareDrafts([result.draft], result.warnings);
    if (result.requiresReview) setPreviews(current => current.map(item => ({ ...item, selected: false, warnings: [...item.warnings, "请先判断实际用途，再选择是否作为支出保存。"] })));
  }
  async function readCsv(file?: File) {
    if (!file) return;
    setImporting(true);
    try {
      if (file.size > 5 * 1024 * 1024)
        throw new Error("文件超过 5 MB，请按月份拆分后导入。");
      if (!/\.csv$/i.test(file.name))
        throw new Error(
          "当前支持 CSV 文件，请先解压账单文件；Excel 文件请另存为 CSV。",
        );
      const bytes = await file.arrayBuffer();
      let text: string;
      let encodingNotice = "";
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        text = new TextDecoder("gb18030", { fatal: true }).decode(bytes);
        encodingNotice = "已按 GB18030 编码读取账单。";
      }
      const result = parseCsv(text);
      if (result.drafts.length > 2000)
        throw new Error("单次最多导入 2000 笔，请按月份拆分文件。");
      prepareDrafts(
        result.drafts,
        [
          encodingNotice,
          ...result.warnings,
          result.skipped
            ? `已跳过 ${result.skipped} 行非交易或未完成交易。`
            : "",
          ...result.errors.slice(0, 10),
          result.errors.length > 10
            ? `另有 ${result.errors.length - 10} 条错误，请检查原文件。`
            : "",
        ].filter(Boolean),
      );
      if (!result.drafts.length && !result.errors.length)
        setImportMessages([
          "没有找到可导入的人民币交易。请核对文件表头，或使用下方模板。",
        ]);
    } catch (error) {
      setImportMessages([messageOf(error)]);
      setPreviews([]);
    } finally {
      setCapturePreviewMode("csv");
      setImporting(false);
      if (csvRef.current) csvRef.current.value = "";
    }
  }
  function confirmPreview() {
    if (privatePreview && requireUnlock()) return;
    const selected = previews.filter((p) => p.selected);
    if (!selected.length) return;
    const refreshed = previews.map((p) => ({
      ...p,
      duplicates: findDuplicates(p.draft, [
        ...data.transactions,
        ...previews
          .filter((other) => other.key !== p.key)
          .map((other) => ({ ...other.draft, id: other.key })),
      ]),
    }));
    const newlyDuplicated = new Set(
      refreshed
        .filter(
          (p) =>
            p.selected &&
            p.duplicates.some(
              (t) =>
                !previews
                  .find((old) => old.key === p.key)!
                  .duplicates.some((old) => old.id === t.id),
            ),
        )
        .map((p) => p.key),
    );
    if (newlyDuplicated.size) {
      setPreviews(
        refreshed.map((p) =>
          newlyDuplicated.has(p.key) ? { ...p, selected: false } : p,
        ),
      );
      setNotice("发现新的疑似重复记录，已取消对应勾选。请核对后再选择保存。");
      return;
    }
    const tx = selected.map((p) => ({ ...p.draft, id: uid() }));
    if (tx.some((t) => !validateTransaction(t))) {
      setNotice("部分记录需要补充或修正，请编辑后再保存。");
      return;
    }
    if (
      persist(
        { ...data, transactions: [...data.transactions, ...tx] },
        `已保存 ${tx.length} 笔记录`,
        { merchantRules: tx.flatMap((transaction, index) => selected[index].remember && canOfferMerchantMemory(selected[index].original, transaction, true) ? [memoryIntent(transaction, transaction.id)] : []) },
      )
    ) {
      setPreviews((prev) => prev.filter((p) => !p.selected));
      setImportMessages([]);
      setSmsText("");
    }
  }
  async function restoreBackup(file?: File) {
    if (!file) return;
    try {
      if (file.size > 10 * 1024 * 1024)
        throw new Error("备份文件超过 10 MB，暂时无法导入。");
      const text = await file.text();
      if (requireUnlock()) return;
      const backup = importBackup(text);
      const restored = cloudMode && !backup.annualBudgets ? { ...backup, annualBudgets: [] } : backup;
      const rawBeforeRestore = readStoredRaw();
      if (
        !window.confirm(
          `备份包含 ${restored.transactions.length} 笔记录。恢复将替换当前 ${data.transactions.length} 笔记录、预算及核对状态${cloudMode ? "，并同步至当前账户的其他设备" : ""}。建议先导出当前备份，确定继续吗？`,
        )
      )
        return;
      if (requireUnlock()) return;
      // Recovery uses an explicit restore; preserve the damaged raw before clearing it.
      if (recoveryError && rawBeforeRestore)
        download(
          rawBeforeRestore,
          `moneytrail-recovery-${Date.now()}.txt`,
          "text/plain;charset=utf-8",
        );
      const saved = restoreData(restored, rawBeforeRestore);
      if (!saved.ok) throw new Error(saved.error);
      setData(restored);
      setRecoveryError("");
      setPreviews([]);
      setToast("备份已恢复");
    } catch (error) {
      setNotice(messageOf(error));
    } finally {
      if (backupRef.current) backupRef.current.value = "";
    }
  }
  function exportEntries(entries: Transaction[], filename: string) {
    if (requireUnlock()) return;
    download(exportCsv(entries), filename, "text/csv;charset=utf-8");
  }
  function exportFullBackup() {
    if (requireUnlock()) return;
    try {
      download(exportBackup(data), `moneytrail-backup-${localNow().slice(0, 10)}.json`);
      if (!cloudMode) setBackupMetadata(recordLocalBackupExport(Date.now()));
      setToast("备份下载已发起，请确认文件已保存。");
    } catch { setNotice("备份下载未能发起，请检查浏览器下载权限后重试。账目未修改。"); }
  }
  function clearAll() {
    if (requireUnlock()) return;
    try {
      const rawBeforeClear = readStoredRaw();
      if (
        !window.confirm(
          cloudMode ? "清空当前账户的全部账目、预算和核对状态？联网后会同步至其他设备。请先导出备份，此操作无法直接撤销。" : "清空当前设备的全部账目、预算和核对状态？请先导出备份。此操作无法直接撤销。",
        )
      )
        return;
      if (requireUnlock()) return;
      const cleared = cloudMode ? { ...emptyData(), annualBudgets: [] } : emptyData();
      const result = restoreData(cleared, rawBeforeClear);
      if (!result.ok) {
        setNotice(result.error ?? "清空失败");
        return;
      }
      setData(cleared);
      if (!cloudMode) { clearLocalBackupMetadata(); setBackupMetadata(null); }
      setRecoveryError("");
      setPreviews([]);
      setSmsText("");
      setToast(cloudMode ? "当前账户账本已清空，等待同步" : "当前设备的数据已清空");
    } catch (error) {
      setNotice(messageOf(error));
    }
  }
  function downloadRaw() {
    if (requireUnlock()) return;
    try {
      const raw = readStoredRaw();
      if (raw)
        download(raw, "moneytrail-recovery.txt", "text/plain;charset=utf-8");
      else setNotice("当前没有可下载的原始数据。");
    } catch {
      setNotice("浏览器阻止了读取，请先恢复本地存储权限。");
    }
  }
  function navigate(next: Page) {
    setPage(next);
    setNotice("");
    window.scrollTo({ top: 0, behavior: "instant" });
  }
  function openLedger(options: Partial<LedgerFilter> = {}) {
    setFilter({ ...initialFilter, ...options });
    setFiltersOpen(Boolean(options.category || options.kind));
    navigate("transactions");
  }
  function reviewUnclassified() {
    openLedger({ category: "待分类", kind: "spending" });
  }
  function chooseMonth(next: string) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(next) || next < FIRST_MONTH || next > LAST_MONTH) return;
    if (filter.allMonths) setFilter({ ...filter, allMonths: false });
    setMonth(next);
  }
  const row = (t: Transaction) => (
    <TransactionRow
      key={t.id}
      transaction={t}
      grouped={page === "transactions"}
      onEdit={() => {
        if (t.kind === "income" && requireUnlock()) return;
        setEditor({ draft: t, id: t.id });
      }}
      onDelete={() => deleteTransaction(t)}
    />
  );
  const selectedCount = previews.filter((p) => p.selected).length;
  const isChecked = data.billCheckedMonths.includes(month);
  const activeNavPage = page === "capture" ? "transactions" : page;

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <a
          href="#"
          className="brand"
          onClick={(e) => {
            e.preventDefault();
            navigate("overview");
          }}
        >
          <div className="brand-mark">
            <svg
              viewBox="120 140 272 240"
              width="25"
              height="25"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M150 334V178l106 114 106-114v156"
                stroke="currentColor"
                strokeWidth="27"
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            </svg>
          </div>
          <div className="brand-copy">
            <strong>Moneytrail</strong>
            <small>个人消费账本</small>
          </div>
        </a>
        <nav className="sidebar-nav" aria-label="主导航">
          {NAV.map(({ page: p, name, Icon }) => (
            <button
              key={p}
              className={`nav-button ${activeNavPage === p ? "active" : ""}`}
              onClick={() => navigate(p)}
              aria-current={activeNavPage === p ? "page" : undefined}
            >
              <Icon size={19} />
              {name}
            </button>
          ))}
        </nav>
      </aside>
      <main className="main-content">
        <header className="page-header" data-page={page}>
          <div className="page-label">
            <h1 className="page-title">{PAGE_TITLES[page]}</h1>
            {(page === "overview" || page === "transactions" || page === "review") && month !== today.slice(0, 7)
              && <button className="button small ghost reset-month" type="button" onClick={() => chooseMonth(today.slice(0, 7))}>回到本月</button>}
          </div>
          {(page === "overview" || page === "transactions" || page === "review") && (
            <div className="month-controls">
              <MonthPicker month={month} onChange={chooseMonth} />
              {page === "transactions" && !recoveryError && <LedgerActions hasEntries={monthTransactions.length > 0}
                onCapture={() => navigate("capture")}
                onExport={() => exportEntries(monthTransactions, `moneytrail-${month}.csv`)} />}
            </div>
          )}
          <div className="header-actions">
            {page === "capture" && (
              <button className="button secondary small" type="button" onClick={() => navigate("transactions")}>
                <ChevronLeft size={17} aria-hidden="true" />返回账目
              </button>
            )}
            {(page !== "settings" || accountPanel) && accountControls}
            <button
              className="button primary"
              disabled={!!recoveryError}
              onClick={() => setEditor({ draft: newDraft() })}
            >
              <Plus size={18} />
              记一笔
            </button>
          </div>
        </header>
        {merchantRulesNotice}
        {syncNotice}
        {notice && (
          <div className="notice warning" role="alert">
            <span>{notice}</span>
            <button
              className="button icon ghost"
              aria-label="关闭提示"
              onClick={() => setNotice("")}
            >
              <X size={17} />
            </button>
          </div>
        )}
        {!cloudMode && data.transactions.length > 0 && !editor && !incomingScreenshot && !recoveryError && localBackupReminderDue(backupMetadata, Date.now()) && <section className="notice warning" aria-label="本机备份提醒" role="status">
          <span>本机账本已满 30 天没有发起完整备份下载。请导出并确认文件已保存。</span>
          <button className="button secondary small" onClick={exportFullBackup}>现在备份</button>
          <button className="button ghost small" onClick={() => setBackupMetadata(dismissLocalBackupReminder(Date.now()))}>本月稍后</button>
        </section>}
        {recoveryError ? (
          <section className="panel">
            <h2>先保护你的原始账目</h2>
            <p className="notice error" role="alert">
              {recoveryError}
            </p>
            <p>
              当前数据无法安全读取，录入已暂停。请下载原始数据留存，或恢复之前的
              JSON 备份。
            </p>
            <div className="form-actions">
              <button className="button primary" onClick={downloadRaw}>
                下载原始数据
              </button>
              <button
                className="button secondary"
                onClick={() => { if (!requireUnlock()) backupRef.current?.click(); }}
              >
                恢复备份
              </button>
              <button className="button danger" onClick={clearAll}>
                清空后重新开始
              </button>
            </div>
          </section>
        ) : (
          <>
            {page === "overview" && (
              <div className="page dashboard-grid">
                <OverviewBill entries={data.transactions} month={month} today={today} checkedMonths={data.billCheckedMonths}
                  stats={stats} onReview={() => navigate("review")} onIncome={() => openLedger({ kind: "income" })} />
                {((onPendingSms && pendingSmsCount > 0) || stats.uncategorizedCount > 0) && (
                  <section className="overview-queue panel full-width" aria-label="待处理">
                    {onPendingSms && pendingSmsCount > 0 && <button className="category-pending" type="button" aria-label="去确认" aria-describedby="pending-sms-count" onClick={onPendingSms}>
                      <Inbox size={19} aria-hidden="true" />
                      <strong id="pending-sms-count">{pendingSmsCount} 条短信待确认</strong>
                      <span className="queue-link">去确认 <ArrowRight size={15} aria-hidden="true" /></span>
                    </button>}
                    {stats.uncategorizedCount > 0 && <button className="category-pending" type="button" aria-label="去整理" aria-describedby="pending-category-count" onClick={reviewUnclassified}>
                      <Tags size={19} aria-hidden="true" />
                      <span id="pending-category-count"><strong>{stats.uncategorizedCount} 笔待分类</strong>净支出 {formatMoney(unclassifiedNetCents)}</span>
                      <span className="queue-link">去整理 <ArrowRight size={15} aria-hidden="true" /></span>
                    </button>}
                  </section>
                )}
                <section className="panel overview-recent">
                  <div className="panel-heading">
                    <h2 className="panel-title">最近账目</h2>
                    <button className="button ghost small" type="button" onClick={() => openLedger()}>全部账目 <ArrowRight size={15} aria-hidden="true" /></button>
                  </div>
                  {monthTransactions.length ? <div className="transaction-list">{monthTransactions.slice(0, 5).map(row)}</div> : <div className="overview-empty">
                    <p>本月暂无账目</p>
                    <button className="button secondary small" onClick={() => navigate("capture")}>导入与补录</button>
                  </div>}
                </section>
                <div className="overview-side">
                  <section className="budget-card" aria-label="本月预算">
                    <div className="budget-top">
                      <h2 className="panel-title">本月预算</h2>
                      <button className="button ghost small" type="button" onClick={startBudget}>{data.budgetCents ? "调整预算" : "设置预算"}</button>
                    </div>
                    {data.budgetCents > 0 && <>
                      <div className="budget-value">{formatMoney(data.budgetCents)}</div>
                      <div className="progress-track" role="progressbar" aria-label="预算已使用比例" aria-valuemin={0} aria-valuemax={100}
                        aria-valuenow={Math.round(budgetUsage)}>
                        <div className={`progress-fill${stats.budgetRemainingCents < 0 ? " over-budget" : ""}`}
                          style={{ width: `${budgetUsage}%` }} />
                      </div>
                      <p className={`budget-note${stats.budgetRemainingCents < 0 ? " text-danger" : ""}`}>{stats.budgetRemainingCents >= 0
                        ? `还可以花 ${formatMoney(stats.budgetRemainingCents)}`
                        : `超预算 ${formatMoney(-stats.budgetRemainingCents)}`}</p>
                    </>}
                  </section>
                  {classifiedCategories.length > 0 && <details className="panel full-width overview-disclosure">
                    <summary><h2 className="panel-title">分类净支出</h2><ChevronRight size={17} aria-hidden="true" /></summary>
                    <p className="panel-subtitle">含本月到账退款</p>
                        <div className="category-list">
                          {classifiedCategories.map((item, index) => {
                            const color = COLORS[index % COLORS.length];
                            return (
                              <details className="category-group" key={item.category}>
                                <summary className="category-row" data-amount-cents={item.amountCents}>
                                  <span className="category-dot" style={{ background: color }} />
                                  <span className="category-name">
                                    {item.category}<ChevronRight size={11} aria-hidden="true" />
                                  </span>
                                  <span className="category-bar" aria-hidden="true">
                                    <span
                                      className="category-fill"
                                      style={{ width: `${(Math.abs(item.amountCents) / categoryScale) * 100}%`, background: color }}
                                    />
                                  </span>
                                  <span className="category-amount">{formatMoney(item.amountCents)}</span>
                                </summary>
                                <div className="subcategory-list">
                                  {item.subcategories.map(detail => (
                                    <div className="subcategory-row" data-amount-cents={detail.amountCents} key={detail.subcategory}>
                                      <span>{detail.subcategory}</span><span>{formatMoney(detail.amountCents)}</span>
                                    </div>
                                  ))}
                                </div>
                              </details>
                            );
                          })}
                        </div>
                  </details>}
                  <details className="panel full-width overview-disclosure">
                    <summary>
                      <h2 className="panel-title">账单核对</h2>
                      <span className="overview-disclosure-state">{isChecked ? "已核对" : "待核对"}</span>
                      <ChevronRight size={17} aria-hidden="true" />
                    </summary>
                    <p>对照银行卡和支付平台账单，补齐漏记的支出、退款，检查重复记录。</p>
                    <div className="form-actions">
                      <button className="button ghost small" type="button" onClick={() => navigate("capture")}>补录账目</button>
                      <button className="button secondary small" type="button" onClick={() => persist({
                        ...data,
                        billCheckedMonths: isChecked ? data.billCheckedMonths.filter(m => m !== month) : [...data.billCheckedMonths, month],
                      }, isChecked ? "已改为待核对" : "已标记本月核对完成")}>
                        {isChecked ? "改为待核对" : "我已核对本月账单"}
                      </button>
                    </div>
                  </details>
                </div>
              </div>
            )}
            {page === "review" && (
              <div className="page">
                <MonthlyReview
                  month={month}
                  today={today}
                  transactions={data.transactions}
                  budgets={annualBudgets}
                  checkedMonths={data.billCheckedMonths}
                  onReviewMonth={chooseMonth}
                  onReviewUnclassified={reviewUnclassified}
                  onEditAnnualBudget={annualYear => setReviewEditor({ annualYear })}
                  onEditNextMonth={baseMonth => setReviewEditor({ baseMonth })}
                  renderTransaction={row}
                />
              </div>
            )}
            {page === "transactions" && (
              <div className="page">
                <LedgerList key={month} allEntries={data.transactions} monthEntries={monthTransactions}
                  month={month} today={today} filter={filter} onFilter={setFilter}
                  expanded={filtersOpen} onExpand={setFiltersOpen} renderEntry={row} />
              </div>
            )}
              <div className="page" hidden={page !== "capture"}>
                <div className="capture-layout">
                  <section className="panel">
                    <div className="tabs screenshot-capture-tabs" role="tablist" aria-label="录入方式">
                      <button
                        id="sms-tab"
                        role="tab"
                        aria-selected={captureMode === "sms"}
                        aria-controls="sms-panel"
                        className={`tab ${captureMode === "sms" ? "active" : ""}`}
                        onClick={() => setCaptureMode("sms")}
                      >
                        粘贴银行短信
                      </button>
                      <button
                        id="screenshot-tab"
                        role="tab"
                        aria-selected={captureMode === "screenshot"}
                        aria-controls="screenshot-panel"
                        className={`tab ${captureMode === "screenshot" ? "active" : ""}`}
                        onClick={() => setCaptureMode("screenshot")}
                      >
                        截图记账
                      </button>
                      <button
                        id="csv-tab"
                        role="tab"
                        aria-selected={captureMode === "csv"}
                        aria-controls="csv-panel"
                        className={`tab ${captureMode === "csv" ? "active" : ""}`}
                        onClick={() => setCaptureMode("csv")}
                      >
                        导入账单
                      </button>
                    </div>
                    {captureMode === "sms" ? (
                      <div
                        id="sms-panel"
                        role="tabpanel"
                        aria-labelledby="sms-tab"
                      >
                        {privacy.locked ? (
                          <button className="button secondary" onClick={privacy.requestUnlock}>
                            <LockKeyhole size={16} />解锁后处理短信原文
                          </button>
                        ) : <>
                        <div className="form-field">
                          <label htmlFor="sms-text">银行消费短信</label>
                          <textarea
                            id="sms-text"
                            rows={7}
                            maxLength={8000}
                            placeholder={
                              "例如：【示例银行】您尾号1234的账户于10月22日12:30在某某餐厅消费人民币38.50元，余额1000.00元。"
                            }
                            value={smsText}
                            onChange={(e) => setSmsText(e.target.value)}
                          />
                          <p className="help-text">
                            每次识别一条。
                          </p>
                          {merchantRulesLoading && <p className="help-text" role="status">正在读取个人商户规则…</p>}
                        </div>
                        <div className="form-actions">
                          <button
                            className="button primary"
                            disabled={!smsText.trim() || merchantRulesLoading}
                            onClick={parseMessage}
                          >
                            <FileText size={17} />
                            识别短信
                          </button>
                        </div>
                        </>}
                      </div>
                    ) : captureMode === "csv" ? (
                      <div
                        id="csv-panel"
                        role="tabpanel"
                        aria-labelledby="csv-tab"
                      >
                        <button
                          className="upload-zone"
                          onClick={() => csvRef.current?.click()}
                          disabled={importing}
                        >
                          <Upload size={30} />
                          <strong>
                            {importing ? "正在读取账单…" : "选择一份 CSV 账单"}
                          </strong>
                          <span>支持微信、支付宝及通用表头 · 最大 5 MB</span>
                        </button>
                        <p className="help-text">
                          文件在当前设备解析。请先解压账单；Excel 文件需另存为
                          CSV。首版仅支持人民币交易。
                        </p>
                        <button
                          className="button ghost small"
                          onClick={() =>
                            download(
                              "\uFEFF日期,类型,金额,商户,分类,细类,备注,交易编号\r\n2026-10-22 12:30,支出,38.50,示例餐厅,食品酒水,堂食聚餐,午餐,example-001\r\n",
                              "moneytrail-导入模板.csv",
                              "text/csv;charset=utf-8",
                            )
                          }
                        >
                          <ArrowDownToLine size={16} />
                          下载通用导入模板
                        </button>
                      </div>
                    ) : null}
                    <div id="screenshot-panel" role="tabpanel" aria-labelledby="screenshot-tab" hidden={captureMode !== "screenshot"}>
                      <AlipayScreenshotCapture incoming={incomingScreenshot} rules={merchantRules} rulesLoading={merchantRulesLoading} onReview={reviewScreenshot} onSave={saveScreenshot} onConsumeIncoming={clearScreenshotIntake} />
                    </div>
                    {capturePreviewMode === "csv" && captureMode === "csv" && previewLocked && (
                      <button className="button secondary" onClick={privacy.requestUnlock}>
                        <LockKeyhole size={16} />解锁后核对含收入的账单
                      </button>
                    )}
                    {!previewLocked && capturePreviewMode === captureMode && importMessages.length > 0 && (
                      <div className="notice warning" role="status">
                        <ul>
                          {importMessages.map((m, i) => (
                            <li key={i}>{m}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </section>
                </div>
                {!previewLocked && capturePreviewMode === captureMode && previews.length > 0 && (
                  <section className="panel">
                    <div className="panel-heading">
                      <div>
                        <h2 className="panel-title">核对导入记录</h2>
                        <p className="panel-subtitle">
                          共 {previews.length} 笔，已选 {selectedCount} 笔
                        </p>
                      </div>
                      <button
                        className="button ghost small"
                        onClick={() => {
                          setPreviews([]);
                          setImportMessages([]);
                        }}
                      >
                        清空本次导入
                      </button>
                    </div>
                    <div className="preview-list">
                      {previews.slice(0, previewLimit).map((p) => (
                        <div className="preview-card" key={p.key}>
                          <div className="preview-card-header">
                            <label>
                              <input
                                type="checkbox"
                                checked={p.selected}
                                onChange={(e) =>
                                  setPreviews((prev) =>
                                    prev.map((x) =>
                                      x.key === p.key
                                        ? { ...x, selected: e.target.checked }
                                        : x,
                                    ),
                                  )
                                }
                              />{" "}
                              <strong>{p.draft.merchant}</strong>
                            </label>
                            <strong>{amountText(p.draft)}</strong>
                          </div>
                          <div className="preview-card-body">
                            <span>
                              {p.draft.date.replace("T", " ")} ·{" "}
                              {categoryText(p.draft)} · {KIND_NAMES[p.draft.kind]} ·{" "}
                              {SOURCE_NAMES[p.draft.source]}
                            </span>
                            {p.duplicates.length > 0 && (
                              <p className="text-danger">
                                疑似重复：{p.duplicates[0].merchant} ·{" "}
                                {p.duplicates[0].date.replace("T", " ")}
                                。确认是另一笔交易后再勾选。
                              </p>
                            )}
                            {p.warnings.map((w, i) => (
                              <p className="text-danger" key={i}>
                                {w}
                              </p>
                            ))}
                          </div>
                          <div className="preview-card-actions">
                            <button
                              className="button secondary small"
                              onClick={() =>
                                setEditor({ draft: p.draft, previewKey: p.key })
                              }
                            >
                              <Pencil size={14} />
                              修改信息
                            </button>
                            <button
                              className="button ghost small"
                              onClick={() =>
                                setPreviews((prev) =>
                                  prev.filter((x) => x.key !== p.key),
                                )
                              }
                            >
                              跳过
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                    {previews.length > previewLimit && (
                      <button
                        className="button secondary"
                        onClick={() => setPreviewLimit(previewLimit + 30)}
                      >
                        再显示 30 笔
                      </button>
                    )}
                    <div className="form-actions">
                      <button
                        className="button primary"
                        disabled={!selectedCount}
                        onClick={confirmPreview}
                      >
                        <Check size={17} />
                        确认保存 {selectedCount} 笔
                      </button>
                    </div>
                  </section>
                )}
              </div>
            {page === "settings" && (
              <div className="page settings-grid">
                <QuickStartSettings onSmsAutomation={onSmsAutomation} onScreenshotSetup={() => setScreenshotSetupOpen(true)} />
                {accountPanel ?? (accountControls && <section className="setting-card settings-account">
                  <div className="setting-heading"><h2>账户</h2></div>
                  {accountControls}
                </section>)}
                <IncomePrivacySettings />
                <AppUpdateSettings />
                <section className="setting-card data-location">
                  <div className="setting-heading">
                    <ShieldCheck size={23} />
                    <h2>账本与数据</h2>
                  </div>
                  <p><strong>{cloudMode ? "账号模式" : "仅在本机"}</strong> · 已保存 <strong>{data.transactions.length}</strong> 笔记录</p>
                  <p className="help-text">完整备份可恢复账本、预算和退款关联。CSV 用于表格查看。</p>
                  <div className="form-actions">
                    <button
                      className="button primary"
                      onClick={exportFullBackup}
                    >
                      <ArrowUpToLine size={17} />
                      导出完整备份
                    </button>
                    <button
                      className="button secondary"
                      onClick={() => { if (!requireUnlock()) backupRef.current?.click(); }}
                    >
                      <ArrowDownToLine size={17} />
                      恢复备份
                    </button>
                    <button
                      className="button secondary"
                      disabled={!data.transactions.length}
                      onClick={() => exportEntries(data.transactions, "moneytrail-全部账目.csv")}
                    >
                      导出全部 CSV
                    </button>
                  </div>
                  <details className="setting-details">
                    <summary>存储与隐私</summary>
                    <p>{cloudMode ? "账目按账户同步，浏览器保留离线副本。换设备前请确认已同步。恢复会替换当前账户账本并同步至其他设备。" : "账目仅存于当前设备和浏览器。换设备、清理浏览器数据前请先备份。主屏幕应用与浏览器可能使用独立存储，可通过备份转移。"}</p>
                    {cloudMode && <p>云端服务 <code>{cloudProjectUrl ? new URL(cloudProjectUrl).hostname : "当前连接的服务数据库"}</code>。本机离线副本和导出文件是明文。</p>}
                    <p>截图在手机上提取文字，图片留在手机。账单文件在本机解析。{cloudMode ? "短信自动记账会发送筛选后的短信正文，待确认期间保留原文，入账后仅保留脱敏凭据。" : "连接账户后，确认迁移才会上传本机账目。若要停止已配置的短信上传，请在账户短信设置停用接入，或关闭手机自动化。"}</p>
                    {!cloudMode && <p>{backupMetadata?.lastExportAt ? `上次发起完整备份下载 ${new Date(backupMetadata.lastExportAt).toLocaleString("zh-CN")}` : "尚无完整备份下载记录。备份提醒在打开应用时检查。"}</p>}
                  </details>
                </section>
                <details className="setting-card setting-disclosure">
                  <summary><CircleHelp size={18} aria-hidden="true" />记账规则</summary>
                  <p>
                    净支出 = 支出 −
                    退款。收入单独记录，转账、充值、信用卡还款不计消费；信用卡消费在购买时记录。
                  </p>
                  <p>
                    退款计入实际到账月份，当月净支出可能为负。
                  </p>
                  <p className="help-text">
                    相同来源交易编号会跳过重复导入；其他相近记录只给出提醒，不会自动删除。
                  </p>
                </details>
                <details className="setting-card setting-disclosure setting-danger">
                  <summary><Trash2 size={18} aria-hidden="true" />清空账本</summary>
                  <p className="help-text">
                    {cloudMode ? "清空会同步至当前账户的其他设备。建议先导出完整备份，已删除的数据无法直接撤销。" : "清空仅影响当前设备。建议先导出完整备份，已删除的数据无法直接撤销。"}
                  </p>
                  <button className="button danger" onClick={clearAll}>
                    {cloudMode ? "清空账户账本" : "清空本机数据"}
                  </button>
                </details>
              </div>
            )}
          </>
        )}
      </main>
      <nav className="mobile-nav" aria-label="移动端主导航">
        {NAV.map(({ page: p, name, Icon }) => (
          <button
            className={`nav-button ${activeNavPage === p ? "active" : ""}`}
            key={p}
            onClick={() => navigate(p)}
            aria-current={activeNavPage === p ? "page" : undefined}
          >
            <Icon size={21} />
            <span>{name}</span>
          </button>
        ))}
      </nav>
      <input
        ref={csvRef}
        type="file"
        accept=".csv,text/csv"
        className="sr-only"
        tabIndex={-1}
        aria-label="选择 CSV 账单文件"
        onChange={(e) => void readCsv(e.target.files?.[0])}
      />
      <input
        ref={backupRef}
        type="file"
        accept=".json,application/json"
        className="sr-only"
        tabIndex={-1}
        aria-label="选择 JSON 备份文件"
        onChange={(e) => void restoreBackup(e.target.files?.[0])}
      />
      {editor && (
        <TransactionEditor
          key={editor.id ?? editor.previewKey ?? "new"}
          initial={editor.draft}
          merchantRules={merchantRules}
          canLearn={cloudMode}
          isNew={!editor.id && !editor.previewKey}
          initialRemember={editor.previewKey ? previews.find(preview => preview.key === editor.previewKey)?.remember : undefined}
          memoryOriginal={editor.previewKey ? previews.find(preview => preview.key === editor.previewKey)?.original : editor.draft}
          transactions={data.transactions.filter((t) => t.id !== editor.id)}
          title={
            editor.previewKey
              ? "核对这笔记录"
              : editor.id
                ? "修改这笔记录"
                : "记下一笔"
          }
          onSave={saveEditor}
          saveError={notice}
          onClose={() => setEditor(null)}
        />
      )}
      {screenshotSetupOpen && (
        <Modal title="设置截图记账" onClose={() => setScreenshotSetupOpen(false)}>
          <div className="modal-body">
            <ScreenshotCaptureSettings onOpenCapture={() => { setScreenshotSetupOpen(false); navigate("capture"); setCaptureMode("screenshot"); }} />
          </div>
        </Modal>
      )}
      {reviewEditor && (
        <Modal title={"annualYear" in reviewEditor ? "年度分类预算" : "调整下月计划"} onClose={() => setReviewEditor(null)}>
          {"annualYear" in reviewEditor ? (
            <AnnualBudgetEditor
              month={`${reviewEditor.annualYear}-${reviewEditor.annualYear === Number(month.slice(0, 4)) ? month.slice(5) : "01"}`}
              today={today}
              transactions={data.transactions}
              budgets={annualBudgets}
              onSave={budgets => persist({ ...data, annualBudgets: budgets }, "年度分类预算已保存")}
              onClose={() => setReviewEditor(null)}
            />
          ) : (
            <NextMonthBudgetEditor
              month={reviewEditor.baseMonth}
              today={today}
              transactions={data.transactions}
              budgets={annualBudgets}
              onSave={budgets => persist({ ...data, annualBudgets: budgets }, "月度计划已保存")}
              onClose={() => setReviewEditor(null)}
              onEditAnnualBudget={annualYear => setReviewEditor({ annualYear })}
            />
          )}
        </Modal>
      )}
      {budgetOpen && (
        <Modal title="设置月预算" onClose={() => setBudgetOpen(false)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const amount =
                budgetInput.trim() === "" ||
                /^0(?:\.00?)?$/.test(budgetInput.trim())
                  ? 0
                  : parseAmount(budgetInput);
              if (amount === null) {
                setNotice("预算需为非负金额，最多两位小数。");
                return;
              }
              if (
                persist(
                  { ...data, budgetCents: amount },
                  amount ? "月预算已更新" : "已取消月预算",
                )
              )
                setBudgetOpen(false);
            }}
          >
            <div className="modal-body">
              {notice && (
                <p className="notice warning" role="alert">
                  {notice}
                </p>
              )}
              <div className="form-field">
                <label htmlFor="budget">每月计划花费（元）</label>
                <input
                  id="budget"
                  autoFocus
                  inputMode="decimal"
                  placeholder="例如：5000.00"
                  value={budgetInput}
                  onChange={(e) => setBudgetInput(e.target.value)}
                  maxLength={16}
                />
                <p className="help-text">
                  留空或填 0 可取消预算。该额度用于所有月份的对照。
                </p>
              </div>
            </div>
            <div className="modal-footer">
              <button
                type="button"
                className="button secondary"
                onClick={() => setBudgetOpen(false)}
              >
                取消
              </button>
              <button type="submit" className="button primary">
                保存预算
              </button>
            </div>
          </form>
        </Modal>
      )}
      {toast && (
        <div className="toast" role="status">
          <Check size={17} />
          {toast}
        </div>
      )}
    </div>
  );
}
