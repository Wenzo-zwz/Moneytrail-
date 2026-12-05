import { isStoredExpenseCategory } from "./expenseCategories";
import type { SupabaseClient } from "@supabase/supabase-js";
import { captureAccountBearer } from "./cloudClient";
import { CATEGORIES, isValidLocalDateTime, normalizeTransactionCategory, type TransactionKind, type DraftTransaction } from "./ledger";
import { canRememberMerchant, isPlatformOnlyMerchant, merchantKey, type MerchantRule } from "./merchantClassification";
import { isDonationExpense, outgoingTransferPayee } from "./smsDonations";

export type SmsMode = "review" | "auto";
export type SmsPreferences = {
  mode: SmsMode | "iphone";
  category_depth: "primary" | "secondary";
};
export type SmsConfig = {
  enabled: boolean;
  mode: SmsMode;
  created_at: string | null;
  last_received_at: string | null;
  pending_count: number;
};
export type SmsDraft = {
  kind: TransactionKind;
  amountCents: number;
  date: string;
  merchant: string;
  category: string;
  source: "sms";
  note: string;
} & Pick<DraftTransaction, "subcategory" | "platform" | "smsEvidence" | "linkedTransactionId">;
export type SmsInboxItem = {
  id: string;
  received_at: string;
  status: "pending" | "recorded" | "dismissed";
  raw_text: string | null;
  draft: SmsDraft | null;
  warnings: string[];
  reason: string | null;
  transaction_id: string | null;
};
export type SmsInbox = { items: SmsInboxItem[]; total: number; page: number; page_size: number };
export type SmsInboxOptions = { page: number; pageSize: number };
export type SmsReprocessResult = { recorded_count: number; pending_count: number };
export type SmsActivitySummary = {
  period_start: string;
  period_end: string;
  time_zone: "Asia/Shanghai";
  received_count: number;
  recorded_count: number;
  pending_count: number;
  dismissed_count: number;
};

export class SmsUpgradeError extends Error {
  constructor() {
    super("自动入账规则尚未升级，请联系应用维护者。现有短信接收功能仍可使用。");
    this.name = "SmsUpgradeError";
  }
}

export class SmsSetupError extends Error {
  constructor() {
    super("短信自动化尚未开通，请联系应用维护者。已有账本仍可正常使用。");
    this.name = "SmsSetupError";
  }
}

class SmsRpcUnavailableError extends SmsSetupError {}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CAPABILITY = /^mt_sms_[0-9a-f]{64}$/;
const KINDS = ["expense", "refund", "transfer", "income"];
const DRAFT_KEYS = ["kind", "amountCents", "date", "merchant", "category", "source", "note"];
const CONFIG_KEYS = ["enabled", "mode", "created_at", "last_received_at", "pending_count"];
const ITEM_KEYS = ["id", "received_at", "status", "raw_text", "draft", "warnings", "reason", "transaction_id"];

function failFormat(): never {
  throw new Error("短信服务返回的内容格式不正确，请刷新后重试。");
}

function record(value: unknown, keys: string[], optional: string[] = []): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return failFormat();
  const data = value as Record<string, unknown>;
  if (Object.keys(data).some(key => !keys.includes(key) && !optional.includes(key)) || keys.some(key => !Object.hasOwn(data, key))) return failFormat();
  return data;
}

function count(value: unknown, max = Number.MAX_SAFE_INTEGER): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0 || (value as number) > max) return failFormat();
  return value as number;
}

function timestamp(value: unknown): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:[0-5]\d(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    || !isValidLocalDateTime(value.slice(0, 16)) || !Number.isFinite(Date.parse(value))) return failFormat();
  return value;
}

function nullableTimestamp(value: unknown): string | null {
  return value === null ? null : timestamp(value);
}

function text(value: unknown, max: number, nonempty = false): string {
  if (typeof value !== "string" || value.length > max || value.includes("\u0000") || (nonempty && !value.trim())) return failFormat();
  return value;
}

function readDraft(value: unknown): SmsDraft {
  const draft = record(value, DRAFT_KEYS, ["subcategory", "platform", "smsEvidence", "linkedTransactionId"]);
  if (typeof draft.kind !== "string" || !KINDS.includes(draft.kind)
    || !Number.isSafeInteger(draft.amountCents) || (draft.amountCents as number) <= 0 || (draft.amountCents as number) > 1_000_000_000_000
    || !isValidLocalDateTime(draft.date) || !validReadCategory(draft.category) || draft.source !== "sms") return failFormat();
  const metadata: Pick<SmsDraft, "subcategory" | "platform" | "smsEvidence" | "linkedTransactionId"> = {};
  if (Object.hasOwn(draft, "linkedTransactionId")) {
    if (draft.kind !== "refund") return failFormat();
    metadata.linkedTransactionId = text(draft.linkedTransactionId, 128, true);
  }
  if (Object.hasOwn(draft, "subcategory")) metadata.subcategory = text(draft.subcategory, 40, true);
  if (Object.hasOwn(draft, "platform")) {
    if (!["美团", "京东", "淘宝", "天猫", "拼多多", "滴滴"].includes(draft.platform as string)) return failFormat();
    metadata.platform = draft.platform as SmsDraft["platform"];
  }
  if (Object.hasOwn(draft, "smsEvidence")) {
    const evidence = record(draft.smsEvidence, ["text"], ["receivedAt", "classificationReason", "ruleVersion"]);
    metadata.smsEvidence = { text: text(evidence.text, 3000, true) };
    if (Object.hasOwn(evidence, "receivedAt")) metadata.smsEvidence.receivedAt = timestamp(evidence.receivedAt);
    if (Object.hasOwn(evidence, "classificationReason")) metadata.smsEvidence.classificationReason = text(evidence.classificationReason, 200);
    if (Object.hasOwn(evidence, "ruleVersion")) metadata.smsEvidence.ruleVersion = text(evidence.ruleVersion, 64);
  }
  return normalizeTransactionCategory({
    kind: draft.kind as TransactionKind, amountCents: draft.amountCents as number, date: draft.date,
    merchant: text(draft.merchant, 200, true), category: draft.category as string, source: "sms" as const, note: text(draft.note, 2000), ...metadata,
  });
}

function validReadCategory(category: unknown): boolean {
  return isStoredExpenseCategory(category);
}

function readConfig(value: unknown): SmsConfig {
  const config = record(value, CONFIG_KEYS);
  if (typeof config.enabled !== "boolean" || !["review", "auto"].includes(config.mode as string)) return failFormat();
  const result = {
    enabled: config.enabled, mode: config.mode as SmsMode,
    created_at: nullableTimestamp(config.created_at), last_received_at: nullableTimestamp(config.last_received_at),
    pending_count: count(config.pending_count, 200),
  };
  if (result.enabled && result.created_at === null) return failFormat();
  return result;
}

function readPreferences(value: unknown): SmsPreferences {
  const { mode, category_depth } = record(value, ["mode", "category_depth"]);
  if ((mode !== "auto" && mode !== "review" && mode !== "iphone")
    || (category_depth !== "primary" && category_depth !== "secondary")) return failFormat();
  return { mode, category_depth };
}

function readInbox(value: unknown, options: SmsInboxOptions): SmsInbox {
  const data = record(value, ["items", "total", "page", "page_size"]);
  const total = count(data.total), page = count(data.page), pageSize = count(data.page_size);
  if (page !== options.page || pageSize !== options.pageSize || !Array.isArray(data.items)
    || data.items.length > pageSize || data.items.length > total || ((page - 1) * pageSize >= total && data.items.length !== 0)) return failFormat();
  const ids = new Set<string>();
  const items = data.items.map((entry): SmsInboxItem => {
    const item = record(entry, ITEM_KEYS);
    if (typeof item.id !== "string" || !UUID.test(item.id) || ids.has(item.id.toLowerCase())
      || !["pending", "recorded", "dismissed"].includes(item.status as string)
      || !Array.isArray(item.warnings) || item.warnings.length > 20) return failFormat();
    ids.add(item.id.toLowerCase());
    const transactionId = item.transaction_id === null ? null : text(item.transaction_id, 128, true);
    if (transactionId !== null && transactionId !== `sms-${item.id.toLowerCase()}`) return failFormat();
    if ((item.status === "recorded") !== (transactionId !== null) || (item.status !== "pending" && item.raw_text !== null)) return failFormat();
    return {
      id: item.id, received_at: timestamp(item.received_at), status: item.status as SmsInboxItem["status"],
      raw_text: item.raw_text === null ? null : text(item.raw_text, 2000),
      draft: item.draft === null ? null : readDraft(item.draft),
      warnings: item.warnings.map(warning => text(warning, 500, true)),
      reason: item.reason === null ? null : text(item.reason, 1000), transaction_id: transactionId,
    };
  });
  return { items, total, page, page_size: pageSize };
}

function readActivitySummary(value: unknown): SmsActivitySummary {
  const data = record(value, ["period_start", "period_end", "time_zone", "received_count", "recorded_count", "pending_count", "dismissed_count"]);
  const periodStart = timestamp(data.period_start), periodEnd = timestamp(data.period_end);
  const received = count(data.received_count), recorded = count(data.recorded_count);
  const pending = count(data.pending_count), dismissed = count(data.dismissed_count);
  const classified = recorded + pending + dismissed;
  if (data.time_zone !== "Asia/Shanghai" || Date.parse(periodEnd) - Date.parse(periodStart) !== 168 * 60 * 60 * 1000
    || !Number.isSafeInteger(classified) || received !== classified) return failFormat();
  return { period_start: periodStart, period_end: periodEnd, time_zone: "Asia/Shanghai",
    received_count: received, recorded_count: recorded, pending_count: pending, dismissed_count: dismissed };
}

function checkMode(mode: SmsMode): void {
  if (mode !== "review" && mode !== "auto") throw new Error("请选择有效的短信记账方式。");
}

function checkId(id: string): void {
  if (typeof id !== "string" || !UUID.test(id)) throw new Error("短信记录编号无效，请刷新列表。");
}

function checkAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException("请求已取消。", "AbortError");
}

function throwSmsError(error: unknown, status?: number): never {
  const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
  if (code === "PGRST202") throw new SmsRpcUnavailableError();
  if (["42883", "42P01", "PGRST205"].includes(code)) throw new SmsSetupError();
  if (status === 401 || ["PGRST301", "PGRST302", "28000"].includes(code)) throw new Error("登录状态已过期，请重新登录后配置短信自动化。");
  if (status === 403 || code === "42501") throw new Error("当前账户无法操作此短信记录，请确认邮箱已验证并重新登录。");
  if (code === "54000") throw new Error("商户规则已达上限（200 条）。请删除不再使用的规则，或取消本次记住商户后重试；账目尚未新增。");
  if (["22023", "23514", "22P02", "22001"].includes(code)) throw new Error("短信记录或设置无效，请核对金额、日期和其他内容后重试。");
  if (code === "P0002") throw new Error("这条短信记录已不存在，请刷新列表。");
  if (["PT409", "40001", "23505"].includes(code)) throw new Error("短信记录已发生变化，请刷新列表后再操作。");
  throw new Error("暂时无法连接短信服务，请检查网络后重试。");
}

async function rpc(client: SupabaseClient, userId: string, name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
  const token = await captureAccountBearer(client, userId, signal);
  checkAborted(signal);
  let result;
  try {
    const query = client.rpc(name, args).setHeader("Authorization", `Bearer ${token}`);
    if (signal) query.abortSignal(signal);
    result = await query;
  } catch (error) { checkAborted(signal); return throwSmsError(error); }
  checkAborted(signal);
  if (result.error) return throwSmsError(result.error, result.status);
  return result.data;
}

export async function fetchSmsConfig(client: SupabaseClient, userId: string, signal?: AbortSignal): Promise<SmsConfig> {
  return readConfig(await rpc(client, userId, "moneytrail_sms_config", {}, signal));
}

export async function fetchSmsPreferences(client: SupabaseClient, userId: string, signal?: AbortSignal): Promise<SmsPreferences | null> {
  try { return readPreferences(await rpc(client, userId, "moneytrail_sms_beta_get_preferences", {}, signal)); }
  catch (error) { if (error instanceof SmsRpcUnavailableError) return null; throw error; }
}

export async function setSmsPreferences(client: SupabaseClient, userId: string, preferences: SmsPreferences, signal?: AbortSignal): Promise<SmsPreferences> {
  const { mode, category_depth } = readPreferences(preferences);
  const saved = readPreferences(await classificationRpc(client, userId, "moneytrail_sms_beta_set_preferences", {
    p_mode: mode, p_category_depth: category_depth,
  }, signal));
  if (saved.mode !== mode || saved.category_depth !== category_depth) return failFormat();
  return saved;
}

export async function fetchSmsActivitySummary(client: SupabaseClient, userId: string, signal?: AbortSignal): Promise<SmsActivitySummary> {
  return readActivitySummary(await rpc(client, userId, "moneytrail_sms_activity_summary", {}, signal));
}

/** A new capability is returned exactly once; callers keep it in component memory only. */
export async function rotateSmsToken(client: SupabaseClient, userId: string, mode: SmsMode, signal?: AbortSignal): Promise<{ token: string; config: SmsConfig }> {
  checkMode(mode);
  const data = record(await rpc(client, userId, "moneytrail_sms_rotate", { p_mode: mode }, signal), ["token", "config"]);
  if (typeof data.token !== "string" || !CAPABILITY.test(data.token)) return failFormat();
  const config = readConfig(data.config);
  if (!config.enabled || config.mode !== mode) return failFormat();
  return { token: data.token, config };
}

export async function setSmsMode(client: SupabaseClient, userId: string, mode: SmsMode, signal?: AbortSignal): Promise<SmsConfig> {
  checkMode(mode);
  const config = readConfig(await rpc(client, userId, "moneytrail_sms_set_mode", { p_mode: mode }, signal));
  if (config.mode !== mode) return failFormat();
  return config;
}

export async function revokeSmsToken(client: SupabaseClient, userId: string, signal?: AbortSignal): Promise<SmsConfig> {
  const config = readConfig(await rpc(client, userId, "moneytrail_sms_revoke", {}, signal));
  if (config.enabled) return failFormat();
  return config;
}

async function fetchInbox(client: SupabaseClient, userId: string, options: SmsInboxOptions, pendingOnly: boolean, signal?: AbortSignal): Promise<SmsInbox> {
  if (!options || !Number.isSafeInteger(options.page) || options.page < 1 || options.page > 1_000_000
    || !Number.isSafeInteger(options.pageSize) || options.pageSize < 1 || options.pageSize > 50) throw new Error("短信列表页码无效，请重新选择。");
  const safe = { page: options.page, pageSize: options.pageSize };
  const endpoint = pendingOnly ? "moneytrail_sms_pending_inbox" : "moneytrail_sms_inbox";
  const inbox = readInbox(await rpc(client, userId, endpoint, { p_page: safe.page, p_page_size: safe.pageSize }, signal), safe);
  if (pendingOnly && inbox.items.some(item => item.status !== "pending")) return failFormat();
  return inbox;
}

export function fetchSmsInbox(client: SupabaseClient, userId: string, options: SmsInboxOptions, signal?: AbortSignal): Promise<SmsInbox> {
  return fetchInbox(client, userId, options, false, signal);
}

export function fetchPendingSmsInbox(client: SupabaseClient, userId: string, options: SmsInboxOptions, signal?: AbortSignal): Promise<SmsInbox> {
  return fetchInbox(client, userId, options, true, signal);
}

export async function confirmSms(client: SupabaseClient, userId: string, id: string, draft: SmsDraft, signal?: AbortSignal, remember = false): Promise<{ status: "recorded"; transaction_id: string }> {
  checkId(id);
  let clean: SmsDraft;
  try { clean = readDraft(draft); }
  catch { throw new Error("请填写有效的短信金额、日期、交易对象和分类。"); }
  const rememberDonation = isDonationExpense(clean) && Boolean(outgoingTransferPayee(clean.merchant));
  if (remember && (clean.kind !== "expense" || clean.category === "待分类" || (!canRememberMerchant(clean.merchant) && !rememberDonation))) throw new Error("请选择具体消费商户和有效分类；渠道、群收款及不明转账不能保存规则。");
  const response = remember
    ? await classificationRpc(client, userId, "moneytrail_sms_confirm_with_rule", { p_id: id, p_draft: clean, p_remember: true }, signal)
    : await rpc(client, userId, "moneytrail_sms_confirm", { p_id: id, p_draft: clean }, signal);
  const data = record(response, ["status", "transaction_id"]);
  if (data.status !== "recorded" || data.transaction_id !== `sms-${id.toLowerCase()}`) return failFormat();
  return { status: "recorded", transaction_id: data.transaction_id as string };
}

export async function dismissSms(client: SupabaseClient, userId: string, id: string, signal?: AbortSignal): Promise<{ status: "dismissed" }> {
  checkId(id);
  const data = record(await rpc(client, userId, "moneytrail_sms_dismiss", { p_id: id }, signal), ["status"]);
  if (data.status !== "dismissed") return failFormat();
  return { status: "dismissed" };
}

export async function reprocessPendingSms(client: SupabaseClient, userId: string, signal?: AbortSignal): Promise<SmsReprocessResult> {
  let response: unknown;
  try { response = await rpc(client, userId, "moneytrail_sms_reprocess_pending", {}, signal); }
  catch (error) { if (error instanceof SmsSetupError) throw new SmsUpgradeError(); throw error; }
  const data = record(response, ["recorded_count", "pending_count"]);
  return { recorded_count: count(data.recorded_count, 200), pending_count: count(data.pending_count, 200) };
}

export type SmsCategoryRule = MerchantRule;
export type SmsMerchantRule = SmsCategoryRule & { auto_record: boolean };
export type SmsPendingPreview = { items: { id: string; draft: SmsDraft | null; eligible: boolean; reason: string }[]; recordable_count: number; pending_count: number };
async function classificationRpc(client: SupabaseClient, userId: string, name: string, args: Record<string, unknown>, signal?: AbortSignal) {
  try { return await rpc(client, userId, name, args, signal); }
  catch (error) { if (error instanceof SmsSetupError) throw new SmsUpgradeError(); throw error; }
}
function readRules(value: unknown): SmsCategoryRule[];
function readRules(value: unknown, beta: true): SmsMerchantRule[];
function readRules(value: unknown, beta = false): (SmsCategoryRule | SmsMerchantRule)[] {
  const data = record(value, ["rules"]);
  if (!Array.isArray(data.rules) || data.rules.length > 200) return failFormat();
  const seen = new Set<string>();
  return data.rules.map(value => {
    const rule = record(value, beta ? ["merchant", "category", "auto_record"] : ["merchant", "category"], ["subcategory"]);
    const merchant = text(rule.merchant, 200, true);
    if (seen.has(merchant) || !validReadCategory(rule.category) || rule.category === "待分类") return failFormat();
    const detail = Object.hasOwn(rule, "subcategory") ? { subcategory: text(rule.subcategory, 40, true) } : {};
    const normalized = normalizeTransactionCategory({ merchant, category: rule.category as string, ...detail });
    seen.add(merchant);
    if (!beta) return normalized;
    if (typeof rule.auto_record !== "boolean") return failFormat();
    return { ...normalized, auto_record: rule.auto_record };
  });
}
export async function fetchSmsCategoryRules(client: SupabaseClient, userId: string, signal?: AbortSignal): Promise<SmsCategoryRule[]> {
  return readRules(await classificationRpc(client, userId, "moneytrail_sms_category_rules", {}, signal));
}

export async function fetchSmsMerchantRules(client: SupabaseClient, userId: string, signal?: AbortSignal): Promise<SmsMerchantRule[] | null> {
  try { return readRules(await rpc(client, userId, "moneytrail_sms_beta_list_rules", {}, signal), true); }
  catch (error) { if (error instanceof SmsRpcUnavailableError) return null; throw error; }
}

function checkRule(merchant: string, category: string | null, subcategory?: string) {
  const platformOnly = typeof merchant === "string" && isPlatformOnlyMerchant(merchant);
  if (category !== null && platformOnly) throw new Error("仅显示美团平台，实际用途待确认；请填写具体门店再保存规则。");
  if (typeof merchant !== "string" || merchant.length > 200 || (!merchantKey(merchant) && !(category === null && platformOnly)) || (category !== null && (!canRememberMerchant(merchant) || !CATEGORIES.includes(category as typeof CATEGORIES[number]) || category === "待分类"))) throw new Error("请选择具体商户和有效分类；渠道、群收款及不明转账不能保存规则。");
  if (subcategory !== undefined && (typeof subcategory !== "string" || !subcategory.trim() || subcategory.length > 40 || subcategory.includes("\u0000"))) throw new Error("请填写有效的细分类，最多 40 字。");
}

export async function setSmsCategoryRule(client: SupabaseClient, userId: string, merchant: string, category: string | null, signal?: AbortSignal, subcategory?: string): Promise<SmsCategoryRule[]> {
  checkRule(merchant, category, subcategory);
  const response = subcategory !== undefined
    ? await classificationRpc(client, userId, "moneytrail_sms_set_merchant_rule", { p_merchant: merchant, p_category: category, p_subcategory: subcategory }, signal)
    : await classificationRpc(client, userId, "moneytrail_sms_set_category_rule", { p_merchant: merchant, p_category: category }, signal);
  return readRules(response);
}

export async function setSmsMerchantRule(client: SupabaseClient, userId: string, merchant: string, category: string | null, subcategory: string | undefined, autoRecord: boolean, signal?: AbortSignal): Promise<SmsMerchantRule[]> {
  checkRule(merchant, category, subcategory);
  if (typeof autoRecord !== "boolean" || (autoRecord && category === null)) throw new Error("请选择有效的商户自动入账设置。");
  return readRules(await classificationRpc(client, userId, "moneytrail_sms_beta_set_rule", {
    p_merchant: merchant, p_category: category, p_subcategory: subcategory ?? null, p_auto_record: autoRecord,
  }, signal), true);
}
export async function previewPendingSms(client: SupabaseClient, userId: string, signal?: AbortSignal): Promise<SmsPendingPreview> {
  const data = record(await classificationRpc(client, userId, "moneytrail_sms_preview_pending", {}, signal), ["items", "recordable_count", "pending_count"]);
  const pending_count = count(data.pending_count, 200), recordable_count = count(data.recordable_count, 200);
  if (!Array.isArray(data.items) || data.items.length !== pending_count) return failFormat();
  const ids = new Set<string>();
  const items = data.items.map(value => {
    const item = record(value, ["id", "draft", "eligible", "reason"]);
    if (typeof item.id !== "string" || !UUID.test(item.id) || ids.has(item.id.toLowerCase()) || typeof item.eligible !== "boolean") return failFormat();
    ids.add(item.id.toLowerCase());
    const draft = item.draft === null ? null : readDraft(item.draft);
    if (item.eligible && !draft) return failFormat();
    return { id: item.id, draft, eligible: item.eligible, reason: text(item.reason, 1000, true) };
  });
  if (items.filter(item => item.eligible).length !== recordable_count) return failFormat();
  return { items, pending_count, recordable_count };
}
export async function applyPendingSms(client: SupabaseClient, userId: string, items: { id: string; draft: SmsDraft }[], signal?: AbortSignal): Promise<SmsReprocessResult> {
  if (!Array.isArray(items) || !items.length || items.length > 200) throw new Error("请先预览并选择可入账短信。");
  const ids = new Set<string>();
  const clean = items.map(value => {
    const item = record(value, ["id", "draft"]); checkId(item.id as string);
    const id = item.id as string;
    if (ids.has(id.toLowerCase())) throw new Error("不能重复选择同一短信。");
    ids.add(id.toLowerCase()); return { id, draft: readDraft(item.draft) };
  });
  const data = record(await classificationRpc(client, userId, "moneytrail_sms_apply_pending", { p_items: clean }, signal), ["recorded_count", "pending_count"]);
  return { recorded_count: count(data.recorded_count, clean.length), pending_count: count(data.pending_count, 200) };
}
