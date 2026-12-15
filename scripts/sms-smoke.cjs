/* Real SDK/browser integration with intercepted service fixtures.
 * This does not verify hosted authorization, a real iPhone, or bank SMS delivery.
 */
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { mkdir } = require("node:fs/promises");
const path = require("node:path");
const { chromium } = require("playwright");

const ROOT = path.resolve(__dirname, "..");
const PORT = Number(process.env.MONEYTRAIL_SMS_SMOKE_PORT || 5177);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const BASE = `${ORIGIN}/Moneytrail-/`;
const PROJECT = "https://sms-fixture.supabase.co";
const PUBLIC_KEY = "sb_publishable_sms_fixture";
const ARTIFACTS = path.join(ROOT, "test-results", "sms");
const OWNER = "11111111-1111-4111-8111-111111111111";
const MEMBER = "22222222-2222-4222-8222-222222222222";
const GROUP = "31111111-1111-4111-8111-111111111111";
const OTHER = "32222222-2222-4222-8222-222222222222";
const PASSWORD = "Fixture-password-123!";
const RAW = "尾号xxxx卡10月22日19:27支出(转账财付通-群收款)30.90元，余额8xxxx元。【工商银行】";
const clone = (value) => JSON.parse(JSON.stringify(value));
const empty = () => ({ version: 1, transactions: [], budgetCents: 0, billCheckedMonths: [] });
const manual = { id: "existing-manual", kind: "expense", amountCents: 5800, date: "2026-10-22T10:30", merchant: "已有消费", category: "食品酒水", subcategory: "堂食聚餐", source: "manual", note: "保留原账目" };
let checks = 0;
const passed = (message) => { checks += 1; process.stdout.write(`PASS ${message}\n`); };

function authUser(id) {
  return { id, aud: "authenticated", role: "authenticated", email: id === OWNER ? "owner@example.test" : "member@example.test", email_confirmed_at: "2026-10-01T00:00:00Z", phone: "", app_metadata: { provider: "email", providers: ["email"] }, user_metadata: {}, identities: [], created_at: "2026-10-01T00:00:00Z", updated_at: "2026-10-01T00:00:00Z" };
}
function token(id) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ sub: id, aud: "authenticated", role: "authenticated", iat: 1790000000, exp: 4102444800 })}.${Buffer.alloc(32, 3).toString("base64url")}`;
}
function session(id) { return { access_token: token(id), token_type: "bearer", expires_in: 3600 * 24 * 365 * 30, refresh_token: `fixture-refresh-${id}`, user: authUser(id) }; }
function identity(request) {
  try { return JSON.parse(Buffer.from((request.headers().authorization || "").split(".")[1], "base64url").toString()).sub; }
  catch { return null; }
}
function mockBackend({ missingSms = false, ordinaryPending = false, batchPending = false, missingReprocess = false, groupedBalancePending = false, incomePending = false, missingSummary = false, smsBeta = false } = {}) {
  const ledgers = new Map([[OWNER, { data: { ...empty(), budgetCents: 900000, transactions: [manual], billCheckedMonths: ["2026-09"] }, revision: 1, updated_at: "2026-10-22T11:00:00Z" }], [MEMBER, { data: empty(), revision: 1, updated_at: "2026-10-22T11:00:00Z" }]]);
  const inboxes = new Map([[OWNER, [
    { id: GROUP, received_at: "2026-10-22T11:27:00Z", status: "pending", raw_text: RAW, draft: { kind: "expense", amountCents: 3090, date: "2026-10-22T19:27", merchant: "财付通-群收款", category: "待分类", source: "sms", note: "" }, warnings: ["群收款需确认是消费还是转账。"], reason: null, transaction_id: null },
    { id: OTHER, received_at: "2026-10-22T11:20:00Z", status: "pending", raw_text: "您今日支出12元。【工商银行】", draft: null, warnings: [], reason: "未能识别完整交易，请手动核对。", transaction_id: null },
  ]], [MEMBER, []]]);
  const configs = new Map([OWNER, MEMBER].map((id) => [id, { enabled: false, mode: "auto", created_at: null, last_received_at: id === OWNER ? "2026-10-22T11:27:00Z" : null }]));
  const preferences = new Map();
  const merchantRules = new Map([[OWNER, []], [MEMBER, []]]);
  const ordinaryIds = new Set();
  const reprocessedDrafts = new Map();
  if (incomePending) {
    // Synthetic examples exercise display and confirmation, not bank parsing.
    const current = ledgers.get(OWNER);
    current.data.transactions.push(
      { ...manual, id: "existing-refund", kind: "refund", amountCents: 1800, date: "2026-10-22T11:00", merchant: "已有退款" },
      { ...manual, id: "existing-transfer", kind: "transfer", amountCents: 500000, date: "2026-10-22T12:00", merchant: "已有本人转账" },
      { ...manual, id: "previous-income", kind: "income", amountCents: 990000, date: "2026-09-30T14:50", merchant: "上月工资", category: "其他", subcategory: "工资" },
    );
    const drafts = [
      { kind: "income", amountCents: 1800000, date: "2026-10-22T14:50", merchant: "合成工资样例", category: "其他", subcategory: "工资", source: "sms", note: "" },
      { kind: "refund", amountCents: 1800, date: "2026-10-22T15:00", merchant: "合成退款候选", category: "其他", source: "sms", note: "" },
      { kind: "transfer", amountCents: 500000, date: "2026-10-22T15:10", merchant: "合成本人转账候选", category: "其他", source: "sms", note: "" },
    ];
    const records = drafts.map((draft, index) => ({
      id: `36000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
      received_at: "2026-10-22T07:30:00Z", status: "pending", raw_text: "合成收入、退款或本人转账提醒，仅供浏览器界面验证。",
      draft, warnings: ["请核对交易类型、金额与用途。"], reason: null, transaction_id: null,
    }));
    // The UI cannot infer a verified transaction type from raw text alone.
    const unknown = inboxes.get(OWNER).find(item => item.id === OTHER);
    unknown.raw_text = "【农业银行】合成工资收入提醒1000元，字段尚未验证。";
    inboxes.set(OWNER, [...records, ...inboxes.get(OWNER)]);
  }
  if (groupedBalancePending) {
    const id = "35000000-0000-4000-8000-000000000001";
    const draft = { kind: "expense", amountCents: 37500, date: "2026-10-23T09:47", merchant: "消费支付宝-阿里健康大药房医药连锁有限公", category: "医疗保健", source: "sms", note: "" };
    ordinaryIds.add(id); reprocessedDrafts.set(id, draft);
    inboxes.get(OWNER).unshift({ id, received_at: "2026-10-23T01:47:24Z", status: "pending", raw_text: "尾号xxxx卡10月23日09:47支出(消费支付宝-阿里健康大药房医药连锁有限公)375元，余额12,345.94元。【工商银行】", draft: null, warnings: [], reason: "暂不支持这条短信的格式，请手动核对后记账。", transaction_id: null });
    configs.set(OWNER, { ...configs.get(OWNER), enabled: true, created_at: "2026-10-22T11:00:00Z", last_received_at: "2026-10-23T01:47:24Z" });
    ledgers.get(OWNER).data.billCheckedMonths.push("2026-10");
  }
  if (ordinaryPending || batchPending) {
    const examples = batchPending ? [
      ["街角咖啡店", 1200, "食品酒水", "咖啡奶茶"],
      ["街角咖啡店", 1300, "食品酒水", "咖啡奶茶"],
      ["街角咖啡店", 1400, "食品酒水", "咖啡奶茶"],
      ["街角咖啡店", 1600, "食品酒水", "咖啡奶茶"],
      ["街角咖啡店", 1500, "食品酒水", "食品采购"],
      ["街角咖啡店", 1800, "食品酒水", "食品采购"],
      ["滴滴打车", 2350, "交通出行", "打车"],
      ["滴滴打车", 1950, "交通出行", "打车"],
      ["本人账户互转", 8000, "其他", undefined, "transfer"],
      ["未分类商户", 2750, "待分类"],
    ] : [["街角咖啡店", 1200, "食品酒水"], ["滴滴打车", 2350, "交通出行"], ["美团外卖", 880, "食品酒水"], ["社区日用品店", 1680, "居住与家用"]];
    const records = examples.map(([merchant, amountCents, category, subcategory, kind = "expense"], index) => {
      const id = `34000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`;
      ordinaryIds.add(id); reprocessedDrafts.set(id, { kind, amountCents, date: `2026-10-22T19:1${index}`, merchant, category, ...(subcategory ? { subcategory } : {}), source: "sms", note: "" });
      return { id, received_at: `2026-10-22T11:1${index}:00Z`, status: "pending", raw_text: `尾号xxxx卡10月22日19:1${index}支出(${merchant})${(amountCents / 100).toFixed(2)}元，余额8xxxx元。【工商银行】`, draft: { kind, amountCents, date: `2026-10-22T19:1${index}`, merchant, category: "待分类", source: "sms", note: "" }, warnings: ["交易用途尚不明确，请核对后确认。"], reason: null, transaction_id: null };
    });
    inboxes.set(OWNER, [...records, ...inboxes.get(OWNER)]);
    configs.set(OWNER, { ...configs.get(OWNER), enabled: true, created_at: "2026-10-22T11:00:00Z" });
    ledgers.get(OWNER).data.billCheckedMonths.push("2026-10");
  }
  const requests = []; const routeErrors = []; const secrets = []; const ledgerRead = { fail: false };
  const summaryRead = { fail: missingSummary };
  const config = (id) => ({ ...clone(configs.get(id)), pending_count: inboxes.get(id).filter((item) => item.status === "pending").length });
  function recordPendingReceipt(owner, item) {
    assert.equal(item.status, "pending");
    const draft = clone(reprocessedDrafts.get(item.id));
    const transaction = { ...draft, id: `sms-${item.id}`, sourceRef: `sms-${item.id}` };
    const current = ledgers.get(owner);
    ledgers.set(owner, {
      data: {
        ...current.data,
        transactions: [...current.data.transactions, transaction],
        billCheckedMonths: current.data.billCheckedMonths.filter(month => month !== transaction.date.slice(0, 7)),
      },
      revision: current.revision + 1,
      updated_at: "2026-10-22T11:40:00Z",
    });
    Object.assign(item, { status: "recorded", raw_text: null, draft, warnings: [], reason: null, transaction_id: transaction.id });
  }
  async function attach(context) {
    await context.route("**/*", async (route) => {
      try {
        const request = route.request(); const url = new URL(request.url());
        if (url.origin === ORIGIN) return route.continue();
        assert.equal(url.origin, PROJECT, `Unexpected external request ${url.origin}`);
        const headers = { "access-control-allow-origin": ORIGIN, "access-control-allow-headers": "*", "access-control-allow-methods": "GET,POST,PUT,DELETE,OPTIONS", "access-control-expose-headers": "x-supabase-api-version", "x-supabase-api-version": "2024-01-01", "content-type": "application/json" };
        const respond = (data, status = 200) => route.fulfill({ status, headers, body: status === 204 ? "" : JSON.stringify(data) });
        if (request.method() === "OPTIONS") return respond({}, 204);
        const id = identity(request); const body = request.postData() ? JSON.parse(request.postData()) : null;
        requests.push({ path: url.pathname, id, body: clone(body) });
        if (url.pathname === "/auth/v1/token") {
          if (body?.password !== PASSWORD) return respond({ code: "invalid_credentials", msg: "Invalid credentials" }, 400);
          return respond(session(body.email === "owner@example.test" ? OWNER : MEMBER));
        }
        if (url.pathname === "/auth/v1/user") return id ? respond(authUser(id)) : respond({ code: "bad_jwt" }, 401);
        if (url.pathname === "/auth/v1/logout") return respond({}, 204);
        if (!id || !ledgers.has(id)) return respond({ code: "42501", message: "Not authenticated" }, 403);
        if (url.pathname === "/rest/v1/rpc/moneytrail_is_admin") return respond(false);
        if (url.pathname === "/rest/v1/moneytrail_ledgers") {
          assert.equal(url.searchParams.get("user_id"), `eq.${id}`);
          if (ledgerRead.fail) return respond({ code: "42501", message: "Fixture ledger read unavailable" }, 403);
          return respond([{ user_id: id, ...clone(ledgers.get(id)) }]);
        }
        if (url.pathname === "/rest/v1/rpc/save_moneytrail_ledger") {
          const current = ledgers.get(id);
          if (body.p_expected_revision !== current.revision) return respond({ code: "40001", message: "Stale revision" }, 409);
          const updated = { data: clone(body.p_data), revision: current.revision + 1, updated_at: new Date().toISOString() };
          ledgers.set(id, updated); return respond([{ user_id: id, ...updated }]);
        }
        if (url.pathname.startsWith("/rest/v1/rpc/moneytrail_sms_")) {
          if (missingSms) return respond({ code: "PGRST202", message: "Function missing" }, 404);
          const action = url.pathname.split("moneytrail_sms_")[1];
          if (action === "category_rules") return respond({ rules: merchantRules.get(id).map(({ auto_record, ...rule }) => rule) });
          if (action.startsWith("beta_") && !smsBeta) return respond({ code: "PGRST202", message: "Beta function missing" }, 404);
          if (action === "beta_get_preferences") {
            assert.deepEqual(body, {});
            return respond(preferences.get(id) ?? { mode: configs.get(id).mode, category_depth: "primary" });
          }
          if (action === "beta_set_preferences") {
            assert.deepEqual(Object.keys(body).sort(), ["p_category_depth", "p_mode"]);
            assert(["auto", "review", "iphone"].includes(body.p_mode));
            assert(["primary", "secondary"].includes(body.p_category_depth));
            const next = { mode: body.p_mode, category_depth: body.p_category_depth };
            preferences.set(id, next);
            return respond(next);
          }
          if (action === "beta_list_rules") {
            assert.deepEqual(body, {});
            return respond({ rules: merchantRules.get(id) });
          }
          if (action === "beta_set_rule") {
            assert.deepEqual(Object.keys(body).sort(), ["p_auto_record", "p_category", "p_merchant", "p_subcategory"]);
            assert.equal(typeof body.p_auto_record, "boolean");
            const rules = merchantRules.get(id).filter(rule => rule.merchant !== body.p_merchant);
            if (body.p_category !== null) {
              rules.push({ merchant: body.p_merchant, category: body.p_category, ...(body.p_subcategory ? { subcategory: body.p_subcategory } : {}), auto_record: body.p_auto_record });
            }
            merchantRules.set(id, rules);
            return respond({ rules });
          }
          if (action === "activity_summary") {
            assert.deepEqual(body, {});
            if (summaryRead.fail) return respond({ code: "PGRST202", message: "Summary unavailable" }, 404);
            const end = Date.parse("2026-10-23T12:00:00Z"), start = end - 168 * 3600000;
            const items = inboxes.get(id).filter(item => Date.parse(item.received_at) >= start && Date.parse(item.received_at) < end);
            return respond({ period_start: new Date(start).toISOString(), period_end: new Date(end).toISOString(), time_zone: "Asia/Shanghai", received_count: items.length, recorded_count: items.filter(item => item.status === "recorded").length, pending_count: items.filter(item => item.status === "pending").length, dismissed_count: items.filter(item => item.status === "dismissed").length });
          }
          if (action === "config") return respond(config(id));
          if (action === "rotate") {
            assert.deepEqual(Object.keys(body), ["p_mode"]);
            assert(["auto", "review"].includes(body.p_mode));
            const secret = `mt_sms_${String(secrets.length + 1).padStart(64, "a")}`;
            secrets.push(secret); configs.set(id, { ...configs.get(id), enabled: true, mode: body.p_mode, created_at: "2026-10-22T11:30:00Z" });
            return respond({ token: secret, config: config(id) });
          }
          if (action === "set_mode") {
            assert.deepEqual(Object.keys(body), ["p_mode"]); assert(["auto", "review"].includes(body.p_mode));
            configs.set(id, { ...configs.get(id), mode: body.p_mode }); return respond(config(id));
          }
          if (action === "revoke") {
            configs.set(id, { ...configs.get(id), enabled: false, created_at: null }); return respond(config(id));
          }
          if (action === "inbox" || action === "pending_inbox") {
            assert.deepEqual(Object.keys(body).sort(), ["p_page", "p_page_size"]);
            const page = Number(body.p_page);
            const pageSize = Number(body.p_page_size);
            const items = action === "pending_inbox" ? inboxes.get(id).filter(item => item.status === "pending") : inboxes.get(id);
            return respond({ items: clone(items.slice((page - 1) * pageSize, page * pageSize)), total: items.length, page, page_size: pageSize });
          }
          if (action === "preview_pending") {
            if (missingReprocess) return respond({ code: "PGRST202", message: "Function missing" }, 404);
            assert.deepEqual(body, {});
            const items = inboxes.get(id).filter(item => item.status === "pending").map(item => ({ id: item.id, draft: clone(reprocessedDrafts.get(item.id) || item.draft), eligible: ordinaryIds.has(item.id), reason: ordinaryIds.has(item.id) ? "商户分类规则" : "需要确认用途" }));
            return respond({ items, recordable_count: items.filter(item => item.eligible).length, pending_count: items.length });
          }
          if (action === "apply_pending") {
            assert.deepEqual(Object.keys(body), ["p_items"]); assert.equal(configs.get(id).mode, "auto");
            let recorded = 0;
            for (const selected of body.p_items) {
              const item = inboxes.get(id).find(item => item.id === selected.id);
              assert(item && ordinaryIds.has(item.id), "only preview-eligible messages can be applied");
              if (item.status !== "pending") continue;
              assert.deepEqual(selected.draft, reprocessedDrafts.get(item.id));
              recordPendingReceipt(id, item);
              recorded++;
            }
            return respond({ recorded_count: recorded, pending_count: inboxes.get(id).filter(item => item.status === "pending").length });
          }
          if (action === "confirm" || action === "dismiss") {
            const item = inboxes.get(id).find((item) => item.id === body.p_id);
            if (!item) return respond({ code: "42501", message: "Message unavailable" }, 403);
            if (action === "confirm") {
              assert.equal(item.status, "pending");
              const current = ledgers.get(id);
              const draft = clone(body.p_draft);
              if (draft.linkedTransactionId) {
                const original = current.data.transactions.find(tx => tx.id === draft.linkedTransactionId);
                assert.equal(draft.kind, "refund");
                assert.equal(original?.kind, "expense");
                draft.category = original.category;
                for (const key of ["subcategory", "platform"]) {
                  if (original[key] === undefined) delete draft[key];
                  else draft[key] = original[key];
                }
              }
              const transaction = { ...draft, id: `sms-${item.id}`, source: "sms", sourceRef: `sms-${item.id}` };
              const month = transaction.date.slice(0, 7);
              ledgers.set(id, { data: { ...current.data, transactions: [...current.data.transactions, transaction], billCheckedMonths: current.data.billCheckedMonths.filter((checked) => checked !== month) }, revision: current.revision + 1, updated_at: "2026-10-22T11:35:00Z" });
              delete draft.linkedTransactionId;
              item.status = "recorded"; item.raw_text = null; item.transaction_id = transaction.id; item.draft = draft; item.reason = null;
              return respond({ status: "recorded", transaction_id: transaction.id });
            }
            item.status = "dismissed"; item.raw_text = null;
            return respond({ status: "dismissed" });
          }
        }
        throw Error(`Unexpected fixture endpoint ${request.method()} ${url.pathname}`);
      } catch (error) {
        if (/Target.*closed|Request.*already handled|Route.*already handled/.test(String(error))) return;
        routeErrors.push(String(error)); try { await route.abort(); } catch {}
      }
    });
  }
  return { attach, requests, routeErrors, ledgers, inboxes, configs, preferences, secrets, ledgerRead, summaryRead, recordPendingReceipt };
}
async function ready(server, output) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw Error(`SMS dev server exited: ${output()}`);
    try { if (/ready in/i.test(output()) && (await fetch(BASE)).ok) return; } catch {}
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw Error(`SMS dev server not ready: ${output()}`);
}
async function fixture(browser, backend, { width = 1440, sms = true, controlledClock = false } = {}) {
  const context = await browser.newContext({ viewport: { width, height: width <= 393 ? 852 : 1000 }, locale: "zh-CN", timezoneId: "Asia/Shanghai", ...(width <= 393 ? { isMobile: true, hasTouch: true } : {}) });
  await backend.attach(context);
  const page = await context.newPage(); const errors = [];
  page.on("pageerror", (error) => errors.push(error.message)); page.setDefaultTimeout(12000);
  if (controlledClock) await page.clock.install({ time: new Date("2026-10-22T11:30:00Z") });
  else await page.clock.setFixedTime(new Date("2026-10-22T11:30:00Z"));
  await page.goto(sms ? `${BASE}?view=sms` : BASE, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "登录我的账本", exact: true }).waitFor();
  return { page, context, errors };
}
async function login(page, email = "owner@example.test") {
  await page.getByLabel("邮箱", { exact: true }).fill(email); await page.getByLabel("密码", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "登录我的账本", exact: true }).click();
}
async function until(predicate, description) {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) { if (await predicate()) return; await new Promise((resolve) => setTimeout(resolve, 25)); }
  throw Error(`Timed out waiting for ${description}`);
}
async function noOverflow(page, description) {
  const dimensions = await page.evaluate(() => ({ actual: document.documentElement.scrollWidth, viewport: innerWidth }));
  assert(dimensions.actual <= dimensions.viewport + 1, `${description} overflow: ${JSON.stringify(dimensions)}`);
}
async function noSecretStorage(page, backend) {
  const stored = await page.evaluate(() => [...Object.values(localStorage), ...Object.values(sessionStorage)].join("\n"));
  for (const secret of backend.secrets) {
    assert(!stored.includes(secret), "SMS capability token must never be persisted to browser storage");
    assert(!page.url().includes(secret), "SMS capability token must never appear in the URL");
  }
}
async function noSecretDom(page, backend) {
  const rendered = await page.evaluate(() => [document.body.innerText, ...Array.from(document.querySelectorAll("input,textarea"), (element) => element.value)].join("\n"));
  for (const secret of backend.secrets) assert(!rendered.includes(secret), "a discarded one-time token must leave the DOM and form values");
}
async function openSms(page) {
  await page.getByRole("button", { name: "我的账户", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "我的账户", exact: true });
  await dialog.getByRole("button", { name: "短信自动记账", exact: true }).click();
}
async function openSmsDisclosure(page, name) {
  const summary = page.locator("summary").filter({ hasText: new RegExp(`^${name}`) });
  if (!await summary.evaluate(element => element.parentElement.open)) await summary.click();
}

async function overviewPendingSmsWorkflow(browser) {
  const backend = mockBackend();
  const book = backend.ledgers.get(OWNER);
  book.data.transactions[0] = { ...manual, category: "待分类", subcategory: "未细分" };
  const processed = Array.from({ length: 12 }, (_, index) => {
    const id = `37000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`;
    const draft = index === 0 ? {
      kind: "expense", amountCents: 5800, date: "2026-09-30T19:29", merchant: "较新的已入账短信",
      category: "食品酒水", subcategory: "堂食聚餐", source: "sms", note: "",
    } : null;
    const transactionId = draft ? `sms-${id}` : null;
    if (draft) book.data.transactions.push({ ...draft, id: transactionId, sourceRef: transactionId });
    return {
      id, received_at: `2026-10-22T11:29:${59 - index}Z`, status: draft ? "recorded" : "dismissed", raw_text: null,
      draft, warnings: [], reason: null, transaction_id: transactionId,
    };
  });
  backend.inboxes.set(OWNER, [...processed, ...backend.inboxes.get(OWNER)]);
  const { page, context, errors } = await fixture(browser, backend, { width: 393, sms: false });
  try {
    await login(page);
    const goConfirm = page.getByRole("button", { name: "去确认", exact: true });
    const fullInboxReads = () => backend.requests.filter(request => request.path.endsWith("/moneytrail_sms_inbox"));
    const pendingInboxReads = () => backend.requests.filter(request => request.path.endsWith("/moneytrail_sms_pending_inbox"));
    await page.getByText(/2\s*条短信待确认/).waitFor();
    assert(await page.getByText("1 笔待分类", { exact: true }).isVisible());
    assert(await page.getByRole("button", { name: "去整理", exact: true }).isVisible());
    assert.equal(await page.locator(".hero-amount").innerText(), "¥58.00");
    assert.equal(fullInboxReads().length + pendingInboxReads().length, 0, "the overview count must not fetch SMS contents");
    await noOverflow(page, "393px overview with SMS pending and transaction classification cards");

    await goConfirm.click();
    await page.getByRole("heading", { name: "待确认短信", exact: true }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get("view"), "sms-pending");
    const group = page.locator(".sms-message").filter({ has: page.getByRole("heading", { name: "财付通-群收款", exact: true }) });
    await group.waitFor();
    assert.equal(await page.locator(".sms-message.pending").count(), 2);
    assert.equal(await page.locator(".sms-message.recorded, .sms-message.dismissed").count(), 0);
    assert.equal(fullInboxReads().length, 0, "pending selection must not filter just the first page of full history");
    assert.equal(pendingInboxReads()[0]?.id, OWNER);
    await until(() => backend.requests.some(request => request.path.endsWith("/moneytrail_sms_preview_pending")), "read-only eligibility check");
    assert.equal(await page.getByRole("button", { name: /^批量核对/ }).count(), 0, "receipts requiring manual review must not expose a batch action");
    assert.equal(await page.getByRole("heading", { name: "接收与记录", exact: true }).count(), 0);
    await noOverflow(page, "393px focused SMS review");
    assert(await group.getByText("群收款需确认是消费还是转账。", { exact: true }).isVisible());
    assert(await group.getByText("2026-10-22 19:27", { exact: true }).isVisible());
    assert.equal(await group.getByRole("button", { name: "采用推荐" }).count(), 0);
    const original = group.getByText("查看短信原文", { exact: true });
    const toggle = group.getByRole("button", { name: "核对并记录", exact: true });
    const [rawBox, toggleBox] = await Promise.all([original.boundingBox(), toggle.boundingBox()]);
    assert(rawBox.height >= 44 && toggleBox.height >= 44 && Math.abs(rawBox.y - toggleBox.y) < 1 && rawBox.x + rawBox.width < toggleBox.x);
    assert.equal(await group.getByText(RAW, { exact: true }).isVisible(), false);
    await original.click();
    assert(await group.getByText(RAW, { exact: true }).isVisible());
    assert(await group.getByText(/接收于 .*北京时间/).isVisible());
    await original.click();
    await page.screenshot({ path: path.join(ARTIFACTS, "pending-393.png"), animations: "disabled" });

    await group.getByRole("button", { name: "核对并记录", exact: true }).click();
    const dateField = group.getByLabel("交易时间", { exact: true });
    const dateFrame = group.locator(".transaction-date-control");
    const merchantField = group.getByLabel("商户或用途", { exact: true });
    const reviewViewport = page.viewportSize();
    assert(reviewViewport);
    for (const width of [320, 390, 430]) {
      await page.setViewportSize({ ...reviewViewport, width });
      const [frame, nativeDate, merchant] = await Promise.all([
        dateFrame.boundingBox(),
        dateField.boundingBox(),
        merchantField.boundingBox(),
      ]);
      assert(frame && nativeDate && merchant, `${width}px SMS date and merchant controls are visible`);
      assert(
        Math.abs(frame.x - merchant.x) <= 1 && Math.abs(frame.x + frame.width - merchant.x - merchant.width) <= 1,
        `${width}px SMS date frame aligns with both merchant field edges`,
      );
      assert(
        nativeDate.x >= frame.x - 1 && nativeDate.y >= frame.y - 1
          && nativeDate.x + nativeDate.width <= frame.x + frame.width + 1
          && nativeDate.y + nativeDate.height <= frame.y + frame.height + 1,
        `${width}px native date input stays inside its frame`,
      );
      const innerBox = await dateField.evaluate(input => {
        const style = getComputedStyle(input);
        return [style.paddingLeft, style.paddingRight, style.borderLeftWidth, style.borderRightWidth];
      });
      assert.deepEqual(innerBox, ["0px", "0px", "0px", "0px"], `${width}px native date input has no horizontal padding or border`);
      await noOverflow(page, `${width}px expanded SMS review form`);
    }
    await page.setViewportSize(reviewViewport);
    const editedDate = "2026-10-22T19:26";
    await dateField.fill(editedDate);
    await group.getByRole("combobox", { name: /^分类/ }).selectOption("食品酒水");
    await group.getByRole("button", { name: "确认并记入账本", exact: true }).click();
    await until(() => backend.inboxes.get(OWNER).find(item => item.id === GROUP).status === "recorded", "pending SMS confirmation");
    await page.getByText(/共\s*1\s*条待确认短信/).waitFor();
    assert.equal(await group.count(), 0);
    const recorded = backend.ledgers.get(OWNER).data.transactions.filter(transaction => transaction.sourceRef === `sms-${GROUP}`);
    assert.equal(recorded.length, 1);
    assert.equal(recorded[0].amountCents, 3090);
    assert.equal(recorded[0].category, "食品酒水");
    assert.equal(recorded[0].date, editedDate);
    passed("SMS review date control aligns at 320px, 390px and 430px and saves the edited date");

    await page.getByRole("button", { name: "返回总览", exact: true }).click();
    await page.getByText(/1\s*条短信待确认/).waitFor();
    assert.equal(await page.locator(".hero-amount").innerText(), "¥88.90");
    await openSms(page);
    await page.getByRole("heading", { name: "短信自动记账", exact: true }).waitFor();
    await page.getByRole("heading", { name: "较新的已入账短信", exact: true }).waitFor();
    assert(fullInboxReads().length > 0);
    assert.equal(await page.locator(".sms-message.dismissed").count(), 9);
    assert.equal(await page.locator(".sms-message.pending").count(), 0);
    assert.deepEqual(errors, []);
    assert.deepEqual(backend.routeErrors, []);
    passed("overview pending count opens only pending SMS beyond newer history, confirmation updates the ledger and count, and full history remains accessible");
  } finally { await context.close(); }
}

async function pendingSuggestionWorkflow(browser) {
  const backend = mockBackend({ batchPending: true });
  const receipts = backend.inboxes.get(OWNER);
  // A newer parser returning a different amount must not populate a single receipt.
  receipts[1].draft.amountCents++;
  const { page, context, errors } = await fixture(browser, backend, { width: 393, sms: false });
  try {
    await login(page);
    await page.getByRole("button", { name: "去确认", exact: true }).click();
    const cards = page.locator(".sms-message.pending");
    const adopt = card => card.getByRole("button", { name: "采用推荐", exact: true });
    const first = cards.first();
    await first.getByText("推荐 食品酒水 · 咖啡奶茶", { exact: true }).waitFor();
    assert.equal(await adopt(cards.nth(1)).count(), 0);
    assert.equal(await adopt(cards.nth(8)).count(), 0, "transfers never get expense suggestions");
    assert.equal(await adopt(cards.nth(9)).count(), 0, "unclassified previews never become a recommendation");
    await page.screenshot({ path: path.join(ARTIFACTS, "pending-suggestions-393.png"), animations: "disabled" });
    await first.getByRole("button", { name: "核对并记录", exact: true }).click();
    const category = first.getByRole("combobox", { name: /^分类/ });
    assert.equal(await category.inputValue(), "待分类", "showing a suggestion cannot change the form");
    const merchant = first.getByLabel("商户或用途", { exact: true });
    await merchant.fill("改过的商户");
    assert.equal(await adopt(first).count(), 0);
    await category.selectOption("交通出行");
    await merchant.fill("街角咖啡店");
    assert.equal(await adopt(first).count(), 0);
    assert.equal(await category.inputValue(), "交通出行");
    await first.getByRole("button", { name: "收起核对", exact: true }).click();
    assert(await first.getByText("已修改，待确认", { exact: true }).isVisible());
    assert(await first.getByText("交通出行", { exact: true }).isVisible());

    const transfer = cards.nth(3);
    await transfer.getByRole("button", { name: "核对并记录", exact: true }).click();
    await transfer.getByLabel("金额（元）", { exact: true }).fill("99.50");
    await transfer.getByRole("combobox", { name: /^交易类型/ }).selectOption("transfer");
    await transfer.getByLabel("转账用途", { exact: true }).selectOption("代收代付");
    await transfer.getByLabel("资金方向", { exact: true }).selectOption("out");
    await transfer.getByRole("button", { name: "收起核对", exact: true }).click();
    assert(await transfer.getByText("¥99.50", { exact: true }).isVisible());
    assert(await transfer.getByText("代收代付 · 代付", { exact: true }).isVisible());
    assert(await transfer.getByText("转账，不计消费", { exact: true }).isVisible());
    assert.equal(await adopt(transfer).count(), 0);
    await page.getByRole("button", { name: "批量核对 6 笔", exact: true }).waitFor();
    const third = cards.nth(2);
    await adopt(third).click();
    assert(await third.getByText("食品酒水 · 咖啡奶茶", { exact: true }).isVisible());
    assert.equal(await third.getByRole("combobox", { name: /^分类/ }).inputValue(), "食品酒水");
    assert.equal(await third.getByLabel("二级分类（可选）", { exact: true }).inputValue(), "咖啡奶茶");
    assert.equal(await third.getByRole("checkbox", { name: "以后这家都这样分类", exact: true }).isChecked(), false);
    assert.equal(backend.requests.filter(request => /\/moneytrail_sms_(apply_pending|confirm|confirm_with_rule)$/.test(request.path)).length, 0);
    const receipt = receipts[2];
    const expected = { ...receipt.draft, category: "食品酒水", subcategory: "咖啡奶茶" };
    await third.getByRole("button", { name: "确认并记入账本", exact: true }).click();
    await until(() => receipt.status === "recorded", "explicitly adopted classification");
    assert.deepEqual(receipt.draft, expected);
    assert.equal(backend.ledgers.get(OWNER).data.transactions.length, 2);
    assert.deepEqual(errors, []); assert.deepEqual(backend.routeErrors, []);
    passed("matching pending classifications can be adopted without overwriting edits, saving merchant rules or writing before confirmation");

    const batch = count => page.getByRole("button", { name: `批量核对 ${count} 笔`, exact: true });
    await batch(5).waitFor();
    await first.getByRole("button", { name: "核对并记录", exact: true }).click();
    assert.equal(await category.inputValue(), "交通出行", "another confirmation preserves an unsaved classification");
    await first.getByRole("button", { name: "还原此条修改", exact: true }).click();
    assert.equal(await category.inputValue(), "待分类");
    await first.getByRole("button", { name: "收起核对", exact: true }).click();
    await batch(6).click();
    const dialog = page.getByRole("dialog", { name: "批量核对", exact: true });
    assert.equal(await dialog.locator(".sms-batch-total output").innerText(), "已选合计 ¥101.00");
    assert.equal(await dialog.locator(".sms-batch-items time").filter({ hasText: "19:13" }).count(), 0);
    await dialog.getByRole("button", { name: "确认入账 6 笔", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    const edited = cards.filter({ hasText: "代收代付 · 代付" });
    await edited.getByRole("button", { name: "核对并记录", exact: true }).click();
    assert.equal(await edited.getByLabel("金额（元）", { exact: true }).inputValue(), "99.50");
    assert.equal(await edited.getByRole("combobox", { name: /^交易类型/ }).inputValue(), "transfer");
    const applied = backend.requests.find(request => request.path.endsWith("/moneytrail_sms_apply_pending"));
    assert.equal(applied.body.p_items.length, 6);
    assert(!applied.body.p_items.some(item => item.id === receipts[3].id));
    assert.equal(receipts[3].status, "pending");
    assert.equal(receipts[3].draft.amountCents, 1600);
    assert.deepEqual(errors, []); assert.deepEqual(backend.routeErrors, []);
    passed("pending edits survive a single confirmation and cannot be overwritten by batch posting until explicitly restored");
  } finally { await context.close(); }
}

async function overviewPendingBatchWorkflow(browser) {
  const backend = mockBackend({ batchPending: true });
  const eligibleIds = backend.inboxes.get(OWNER).slice(0, 8).map(item => item.id);
  const { page, context, errors } = await fixture(browser, backend, { width: 320, sms: false });
  const pendingWrites = () => backend.requests.filter(request => /\/moneytrail_sms_(apply_pending|confirm)$/.test(request.path));
  try {
    await login(page);
    await page.getByText("12 条短信待确认", { exact: true }).waitFor();
    assert.equal(backend.requests.filter(request => request.path.endsWith("/moneytrail_sms_preview_pending")).length, 0);
    const goConfirm = page.getByRole("button", { name: "去确认", exact: true });
    await goConfirm.click();
    const batchButton = page.getByRole("button", { name: "批量核对 8 笔", exact: true });
    await batchButton.waitFor();
    const firstReceipt = page.locator(".sms-message.pending").first();
    const [batchBox, receiptBox] = await Promise.all([batchButton.boundingBox(), firstReceipt.boundingBox()]);
    assert(batchBox && receiptBox && batchBox.y < receiptBox.y, "batch review is above individual receipts");
    const dialog = page.getByRole("dialog", { name: "批量核对", exact: true });
    const confirm = (count) => dialog.getByRole("button", { name: `确认入账 ${count} 笔`, exact: true });

    await batchButton.click();
    await confirm(8).waitFor();
    assert.equal(pendingWrites().length, 0, "opening batch review must not write any receipts");
    assert.deepEqual(backend.ledgers.get(OWNER).data.transactions, [manual]);
    assert.equal(await dialog.locator(".sms-batch-group").count(), 3, "the same merchant can have separate expense subcategories");
    const selectedTotal = dialog.locator(".sms-batch-total output");
    assert.equal(await selectedTotal.innerText(), "已选合计 ¥131.00");
    await dialog.getByRole("button", { name: "清空选择", exact: true }).click();
    assert.equal(await selectedTotal.innerText(), "已选合计 ¥0.00");
    assert(await confirm(0).isDisabled());
    await dialog.getByRole("button", { name: "全选", exact: true }).click();
    assert.equal(await selectedTotal.innerText(), "已选合计 ¥131.00");
    assert(await confirm(8).isEnabled());
    assert.equal(pendingWrites().length, 0);
    await page.screenshot({ path: path.join(ARTIFACTS, "pending-batch-320.png"), animations: "disabled" });
    for (const merchant of ["财付通-群收款", "本人账户互转", "未分类商户"]) {
      assert.equal(await dialog.getByText(merchant, { exact: true }).count(), 0, `${merchant} must remain outside the batch`);
    }
    assert(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth + 1), "320px batch dialog must fit without horizontal scrolling");
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    assert.equal(pendingWrites().length, 0, "closing batch review must not write any receipts");

    await batchButton.click();
    const coffeeName = "选择整组 街角咖啡店 · 食品酒水 · 咖啡奶茶";
    const coffee = dialog.getByRole("checkbox", { name: coffeeName, exact: true });
    const groceries = dialog.getByRole("checkbox", { name: "选择整组 街角咖啡店 · 食品酒水 · 食品采购", exact: true });
    const taxi = dialog.getByRole("checkbox", { name: "选择整组 滴滴打车 · 交通出行 · 打车", exact: true });
    for (const checkbox of [coffee, groceries, taxi]) {
      assert(await checkbox.isChecked());
      await checkbox.uncheck();
    }
    assert(await confirm(0).isDisabled(), "an empty selection must not be submitted");
    await coffee.check();
    await taxi.check();
    const coffeeGroup = dialog.locator(".sms-batch-group").filter({ has: page.getByRole("checkbox", { name: coffeeName, exact: true }) });
    await coffeeGroup.getByText("查看明细", { exact: true }).click();
    const coffeeRows = coffeeGroup.locator(".sms-batch-items").getByRole("checkbox");
    assert.equal(await coffeeRows.count(), 4);
    await coffeeGroup.getByRole("checkbox", { name: /13\.00/ }).uncheck();
    assert(await coffee.evaluate(input => input.indeterminate || input.getAttribute("aria-checked") === "mixed"));
    assert.equal(pendingWrites().length, 0);

    assert.equal(await selectedTotal.innerText(), "已选合计 ¥85.00", "total follows partial merchant selections");
    await confirm(5).click();
    await dialog.waitFor({ state: "hidden" });
    await page.getByText("已入账 5 笔，剩余 7 条待确认。", { exact: true }).waitFor();
    await page.getByText("共 7 条待确认短信", { exact: true }).waitFor();
    await page.getByRole("button", { name: "批量核对 3 笔", exact: true }).waitFor();
    assert.equal(await page.locator(".sms-message.pending").count(), 7);
    assert.equal(pendingWrites().length, 1);
    const [request] = pendingWrites();
    assert(request.path.endsWith("/moneytrail_sms_apply_pending"));
    const selectedIds = [eligibleIds[0], eligibleIds[2], eligibleIds[3], eligibleIds[6], eligibleIds[7]];
    assert.deepEqual(request.body.p_items.map(item => item.id).sort(), [...selectedIds].sort());
    const book = backend.ledgers.get(OWNER).data;
    assert.deepEqual(book.transactions[0], manual);
    assert.equal(book.transactions.length, 6);
    assert.equal(book.budgetCents, 900000);
    assert.deepEqual(book.billCheckedMonths, ["2026-09"]);
    assert.deepEqual(book.transactions.slice(1).map(item => item.sourceRef).sort(), selectedIds.map(id => `sms-${id}`).sort());
    for (const item of backend.inboxes.get(OWNER)) {
      assert.equal(item.status, selectedIds.includes(item.id) ? "recorded" : "pending");
      if (item.status === "recorded") assert.equal(item.raw_text, null);
    }
    await page.getByRole("button", { name: "返回总览", exact: true }).click();
    await page.getByText("7 条短信待确认", { exact: true }).waitFor();
    assert.equal(await page.locator(".hero-amount").innerText(), "¥143.00");
    await noOverflow(page, "320px overview after applying batch");
    assert.deepEqual(errors, []);
    assert.deepEqual(backend.routeErrors, []);
    passed("320px pending batch preview separates category groups, preserves unselected receipts, and applies only the confirmed subset once");

    await goConfirm.click();
    await page.getByRole("button", { name: "批量核对 3 笔", exact: true }).click();
    await confirm(3).waitFor();
    const otherDeviceIds = eligibleIds.filter(id => !selectedIds.includes(id));
    for (const item of backend.inboxes.get(OWNER).filter(item => otherDeviceIds.includes(item.id))) {
      backend.recordPendingReceipt(OWNER, item);
    }
    const externallyUpdatedBook = clone(backend.ledgers.get(OWNER));
    await confirm(3).click();
    await dialog.waitFor({ state: "hidden" });
    await page.getByText("已入账 0 笔，剩余 4 条待确认。", { exact: true }).waitFor();
    await page.getByText("共 4 条待确认短信", { exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: /^批量核对/ }).count(), 0);
    assert.equal(pendingWrites().length, 2);
    assert.deepEqual(backend.ledgers.get(OWNER), externallyUpdatedBook, "already-recorded receipts must not produce a second ledger update");
    await page.getByRole("button", { name: "返回总览", exact: true }).click();
    await page.getByText("4 条短信待确认", { exact: true }).waitFor();
    assert.equal(await page.locator(".hero-amount").innerText(), "¥189.00", "an idempotent apply still refreshes entries from the other device");
    assert.deepEqual(errors, []);
    assert.deepEqual(backend.routeErrors, []);
    passed("already-recorded batch returns zero, refreshes the ledger and counts, and adds no duplicate transactions");
  } finally { await context.close(); }
}

async function receiptReviewWorkflow(browser) {
  const backend = mockBackend({ missingSummary: true });
  const { page, context, errors } = await fixture(browser, backend, { width: 320, sms: false });
  try {
    const key = `moneytrail:sms-review:v1:${PROJECT}|${OWNER}`;
    await page.evaluate(({ key }) => localStorage.setItem(key, JSON.stringify({ openedAt: Date.UTC(2026, 9, 14, 11, 30) })), { key });
    await login(page); await page.locator(".hero-amount").waitFor();
    const reminder = page.getByRole("status", { name: "每周短信核对提醒", exact: true });
    await reminder.waitFor();
    assert.equal(backend.requests.filter(request => request.path.includes("moneytrail_sms_") && !/\/(?:moneytrail_sms_config|moneytrail_sms_category_rules)$/.test(request.path)).length, 0, "the reminder must not read an unopened inbox");
    await noOverflow(page, "weekly SMS reminder at 320px");
    await reminder.getByRole("button", { name: "查看接收核对", exact: true }).click();
    const group = page.locator(".sms-message").filter({ hasText: "财付通-群收款" });
    await group.waitFor();
    const receipt = await group.boundingBox();
    assert(receipt && receipt.y >= 0 && receipt.y < 852, "the initial mobile history shows the receipt before diagnostics");
    assert(!backend.requests.some(request => request.path.endsWith("moneytrail_sms_activity_summary")), "history reads diagnostics only after explicit expansion");
    await openSmsDisclosure(page, "接收诊断");
    const summary = page.getByRole("region", { name: "近7天已接收短信", exact: true });
    await summary.getByText("统计暂不可用。短信收件箱仍可照常使用。", { exact: true }).waitFor();
    assert.equal(backend.ledgers.get(OWNER).data.transactions.length, 1);
    backend.summaryRead.fail = false;
    await summary.getByRole("button", { name: "重试统计", exact: true }).click();
    await until(async () => await summary.locator("dd").allTextContents().then(values => values.join(",") === "2条,0条,2条,0条"), "summary retry without changing the inbox");
    await group.getByRole("button", { name: "核对并记录", exact: true }).click();
    await group.getByRole("button", { name: "忽略此条", exact: true }).click();
    await until(async () => await summary.locator("dd").allTextContents().then(values => values.join(",") === "2条,0条,1条,1条"), "summary refresh after dismissal");
    await noOverflow(page, "seven-day received SMS counts at 320px");
    await page.getByText("未收到或未识别时，怎么核对与补录？", { exact: true }).click();
    await page.getByRole("button", { name: "返回账本补录", exact: true }).click();
    await page.locator(".hero-amount").waitFor();
    assert.equal(await reminder.count(), 0, "opening the inbox restarts the seven-day visit reminder without declaring reconciliation complete");
    assert.equal(backend.ledgers.get(OWNER).data.transactions.length, 1);
    assert.deepEqual(errors, []); assert.deepEqual(backend.routeErrors, []);
    passed("weekly review opens no inbox in the background; summary failure/retry and dismissal preserve ledger access and refresh exact received-state counts");
  } finally { await context.close(); }
}

// Workflow selectors are kept accessible so the test exercises the shipped UI.
async function ownerWorkflow(browser) {
  const backend = mockBackend(); const { page, context, errors } = await fixture(browser, backend, { sms: false });
  try {
    await login(page); await page.locator(".hero-amount").waitFor();
    assert.equal(backend.requests.filter(request => request.path.includes("moneytrail_sms_") && !/\/(?:moneytrail_sms_config|moneytrail_sms_category_rules)$/.test(request.path)).length, 0, "personal ledger must not fetch sensitive SMS inbox before it is opened");
    await openSms(page);
    await page.getByRole("heading", { name: "短信自动记账", exact: true }).waitFor();
    await page.getByText("财付通-群收款", { exact: true }).first().waitFor();
    assert.equal(backend.ledgers.get(OWNER).data.transactions.length, 1, "a pending group collection is not part of spending until confirmed");
    passed("SMS inbox opens only on request and group collection remains outside the ledger until review");

    await openSmsDisclosure(page, "接收与记录");
    await page.getByRole("button", { name: "同意转发并启用", exact: true }).click();
    await until(() => backend.secrets.length === 1, "token creation");
    assert.equal(backend.configs.get(OWNER).mode, "auto");
    const tokenDialog = page.getByRole("dialog", { name: "接入令牌，仅显示这一次", exact: true });
    await tokenDialog.waitFor();
    assert.equal(await tokenDialog.getByRole("link").count(), 0, "the one-time token dialog does not offer a second installer");
    await page.getByRole("button", { name: "显示令牌", exact: true }).click();
    await page.getByText(backend.secrets[0], { exact: true }).waitFor();
    await noSecretStorage(page, backend); await noOverflow(page, "desktop SMS panel");
    await page.screenshot({ path: path.join(ARTIFACTS, "desktop-token.png"), fullPage: true, animations: "disabled" });
    passed("explicit enable creates an account-bound token and leaves it out of URLs and browser storage");

    await page.goBack();
    await page.locator(".hero-amount").waitFor(); await openSms(page);
    await page.getByRole("heading", { name: "短信自动记账", exact: true }).waitFor();
    await noSecretDom(page, backend);
    assert.equal(backend.secrets.length, 1, "merely reopening must not silently rotate the token");
    passed("leaving the page clears the one-time token without rotating it on reopen");

    await openSmsDisclosure(page, "接收与记录");
    assert.equal(await page.getByRole("radio", { name: /在 iPhone 确认/ }).count(), 0, "legacy service exposes only supported recording modes");
    await page.getByRole("radio", { name: /到收件箱确认/ }).check();
    await page.getByRole("button", { name: "保存记录方式", exact: true }).click();
    await until(() => backend.configs.get(OWNER).mode === "review", "review-only mode save");
    await until(async () => (await page.getByRole("button", { name: "保存记录方式", exact: true }).isDisabled()), "review mode refresh");
    await page.getByRole("radio", { name: /自动记录明确消费/ }).check();
    await page.getByRole("button", { name: "保存记录方式", exact: true }).click();
    await until(() => backend.configs.get(OWNER).mode === "auto", "automatic mode save");
    await page.getByRole("button", { name: "刷新收件箱", exact: true }).waitFor();
    assert.equal(backend.ledgers.get(OWNER).data.transactions.length, 1, "changing future intake mode must not count existing pending messages");
    passed("recording mode changes explicitly save for future SMS and leave pending group collections unchanged");

    const group = page.locator(".sms-message").filter({ hasText: "财付通-群收款" });
    await group.getByRole("button", { name: "核对并记录", exact: true }).click();
    await page.screenshot({ path: path.join(ARTIFACTS, "desktop-sms.png"), fullPage: true, animations: "disabled" });
    await group.getByLabel("商户或用途", { exact: true }).fill("朋友聚餐AA");
    await group.getByRole("combobox", { name: /^分类/ }).selectOption("食品酒水");
    await group.getByRole("button", { name: "确认并记入账本", exact: true }).click();
    await until(() => backend.ledgers.get(OWNER).data.transactions.length === 2, "confirmed SMS append");
    assert.deepEqual(backend.ledgers.get(OWNER).data.transactions[0], manual);
    assert.equal(backend.ledgers.get(OWNER).data.transactions[1].merchant, "朋友聚餐AA");
    assert.equal(backend.ledgers.get(OWNER).data.transactions[1].amountCents, 3090);
    assert.equal(backend.ledgers.get(OWNER).data.budgetCents, 900000);
    assert.equal(backend.inboxes.get(OWNER)[0].raw_text, null);
    await noSecretStorage(page, backend);
    await page.getByRole("button", { name: "返回账本", exact: true }).click();
    await until(async () => (await page.locator(".hero-amount").innerText()).includes("88.90"), "refreshed account spending");
    passed("confirming an edited pending SMS appends to the current ledger, preserves its budget and refreshes spending");

    await openSms(page);
    const other = page.locator(".sms-message").filter({ hasText: "未能识别完整交易" });
    await other.getByRole("button", { name: "核对并记录", exact: true }).click();
    assert.equal(await other.getByLabel("交易时间", { exact: true }).inputValue(), "", "unparsed SMS must not invent transaction time from receipt time");
    await other.getByRole("button", { name: "忽略此条", exact: true }).click();
    await until(() => backend.inboxes.get(OWNER)[1].status === "dismissed", "dismissal");
    assert.equal(backend.ledgers.get(OWNER).data.transactions.length, 2);
    assert.equal(backend.inboxes.get(OWNER)[1].raw_text, null);
    passed("dismissing an unrecognized message removes its raw text without adding spending");

    const autoId = "33333333-3333-4333-8333-333333333333";
    const autoDraft = { kind: "expense", amountCents: 1200, date: "2026-10-22T19:36", merchant: "自动记录的便利店消费", category: "待分类", source: "sms", note: "" };
    const current = backend.ledgers.get(OWNER);
    backend.ledgers.set(OWNER, { data: { ...current.data, transactions: [...current.data.transactions, { ...autoDraft, id: `sms-${autoId}`, sourceRef: `sms-${autoId}` }] }, revision: current.revision + 1, updated_at: "2026-10-22T11:36:00Z" });
    backend.inboxes.get(OWNER).unshift({ id: autoId, received_at: "2026-10-22T11:36:00Z", status: "recorded", raw_text: null, draft: autoDraft, warnings: [], reason: null, transaction_id: `sms-${autoId}` });
    await page.getByRole("button", { name: "刷新收件箱", exact: true }).click();
    await page.getByRole("heading", { name: autoDraft.merchant, exact: true }).waitFor();
    await page.getByRole("button", { name: "返回账本", exact: true }).click();
    await until(async () => (await page.locator(".hero-amount").innerText()).includes("100.90"), "server-added automatic transaction refresh");
    passed("refreshing SMS also refreshes an automatically appended cloud transaction in the personal ledger");
    await openSms(page);
    await openSmsDisclosure(page, "接收与记录");
    await openSmsDisclosure(page, "管理接入");

    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "更换接入令牌", exact: true }).click();
    await until(() => backend.secrets.length === 2, "token rotation");
    await page.getByRole("dialog", { name: "接入令牌，仅显示这一次", exact: true }).waitFor();
    await noSecretStorage(page, backend);
    await page.getByRole("button", { name: "我已保存", exact: true }).click();
    await openSmsDisclosure(page, "管理接入");
    page.once("dialog", (dialog) => dialog.dismiss());
    await page.getByRole("button", { name: "停用接入", exact: true }).click();
    assert.equal(backend.configs.get(OWNER).enabled, true, "canceling stop preserves existing intake");
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "停用接入", exact: true }).click();
    await until(() => !backend.configs.get(OWNER).enabled, "token revocation");
    await noSecretDom(page, backend);
    passed("rotation and revocation are explicit, and revocation clears the one-time plaintext token");
    assert.deepEqual(errors, []); assert.deepEqual(backend.routeErrors, []);
  } finally { await context.close(); }
}
async function iphonePreferencesWorkflow(browser) {
  const backend = mockBackend({ smsBeta: true });
  Object.assign(backend.configs.get(OWNER), { enabled: true, created_at: "2026-10-22T11:00:00Z" });
  const { page, context, errors } = await fixture(browser, backend, { width: 393 });
  try {
    await login(page);
    await openSmsDisclosure(page, "接收与记录");
    const auto = page.getByRole("radio", { name: /自动记录明确消费/ });
    const iphone = page.getByRole("radio", { name: /在 iPhone 确认/ });
    const primary = page.getByRole("radio", { name: "只确认一级", exact: true });
    const secondary = page.getByRole("radio", { name: "也确认二级", exact: true });
    const save = page.getByRole("button", { name: "保存记录方式", exact: true });
    const writes = () => backend.requests.filter(request => request.path.endsWith("moneytrail_sms_beta_set_preferences"));
    const saved = () => until(() => save.isDisabled(), "preferences refreshed after save");

    await iphone.waitFor();
    assert(await auto.isChecked());
    assert(await save.isDisabled());
    assert.equal(await primary.count(), 0);
    await iphone.check();
    assert(await primary.isChecked());
    assert.equal(writes().length, 0, "choosing a mode must await an explicit save");
    await save.click();
    await until(() => backend.preferences.get(OWNER)?.mode === "iphone", "iPhone confirmation mode save");
    await saved();
    assert.deepEqual(writes().map(request => request.body), [{ p_mode: "iphone", p_category_depth: "primary" }]);

    await secondary.check();
    assert.equal(writes().length, 1, "choosing a category depth must await an explicit save");
    await save.click();
    await until(() => backend.preferences.get(OWNER)?.category_depth === "secondary", "secondary category save");
    await saved();
    assert.deepEqual(writes().at(-1).body, { p_mode: "iphone", p_category_depth: "secondary" });
    const preferenceReadCount = () => backend.requests.filter(request => request.path.endsWith("moneytrail_sms_beta_get_preferences")).length;
    const readsBeforeReload = preferenceReadCount();
    await page.reload();
    await openSmsDisclosure(page, "接收与记录");
    await secondary.waitFor();
    assert(preferenceReadCount() > readsBeforeReload);
    assert(await iphone.isChecked());
    assert(await secondary.isChecked());
    assert(await save.isDisabled());
    await noOverflow(page, "393px iPhone recording preferences");
    assert.equal(backend.configs.get(OWNER).mode, "auto");
    assert.equal(backend.ledgers.get(OWNER).data.transactions.length, 1);
    assert.deepEqual(errors, []);
    assert.deepEqual(backend.routeErrors, []);
    passed("iPhone confirmation and both category depths save explicitly, persist after reload and preserve the existing ledger and legacy intake");

    const editor = page.locator(".sms-rule-editor");
    const autoRecord = editor.getByRole("checkbox", { name: "iPhone 确认时，这家直接入账", exact: true });
    const saveRule = editor.getByRole("button", { name: "保存商户规则", exact: true });
    const editRule = editor.getByRole("button", { name: "编辑规则", exact: true });
    const ruleWrites = () => backend.requests.filter(request => request.path.endsWith("moneytrail_sms_beta_set_rule"));
    await openSmsDisclosure(page, "分类与历史整理");
    await editor.locator("summary").click();
    await editor.getByLabel("具体商户", { exact: true }).fill("巷口咖啡");
    await editor.getByRole("combobox", { name: /^分类/ }).selectOption("食品酒水");
    await editor.getByLabel("二级分类（可选）", { exact: true }).selectOption("堂食聚餐");
    await editor.getByRole("checkbox", { name: "以后这家都这样分类", exact: true }).check();
    assert.equal(await autoRecord.isChecked(), false, "remembering a category must not opt in to automatic posting");
    await saveRule.click();
    await editRule.waitFor();
    const rule = { p_merchant: "巷口咖啡", p_category: "食品酒水", p_subcategory: "堂食聚餐", p_auto_record: false };
    assert.deepEqual(ruleWrites().map(request => request.body), [rule]);
    await editRule.click();
    await autoRecord.check();
    assert.equal(ruleWrites().length, 1);
    await saveRule.click();
    await editor.getByText("iPhone 直接入账", { exact: true }).waitFor();
    assert.deepEqual(ruleWrites().at(-1).body, { ...rule, p_auto_record: true });

    await page.reload();
    await openSmsDisclosure(page, "分类与历史整理");
    await editor.locator("summary").click();
    await editor.getByRole("button", { name: "读取个人规则", exact: true }).click();
    await editor.getByText("iPhone 直接入账", { exact: true }).waitFor();
    await editRule.click();
    assert(await autoRecord.isChecked());
    assert.equal(backend.ledgers.get(OWNER).data.transactions.length, 1);
    assert.deepEqual(errors, []);
    assert.deepEqual(backend.routeErrors, []);
    passed("remembered merchant category and optional iPhone automatic posting each save explicitly and reload from the account");
  } finally { await context.close(); }
}
async function entryWorkflow(browser) {
  for (const width of [393, 320]) {
    const backend = mockBackend(); const { page, context, errors } = await fixture(browser, backend, { width, sms: false });
    try {
      await login(page); await page.locator(".hero-amount").waitFor();
      await noOverflow(page, `${width}px overview with SMS entry`);
      await page.getByRole("button", { name: "设置", exact: true }).click();
      const firstCard = page.locator(".settings-grid > section").first();
      await firstCard.getByRole("heading", { name: "快速上手", exact: true }).waitFor();
      const entry = firstCard.getByRole("button", { name: "开通短信自动记账", exact: true });
      await entry.scrollIntoViewIfNeeded();
      assert(await entry.isVisible(), "SMS setup entry remains reachable inside quick start alongside the screenshot flow");
      await noOverflow(page, `${width}px settings with first SMS card`);
      if (width === 393) await page.screenshot({ path: path.join(ARTIFACTS, "mobile-settings-entry-393.png"), animations: "disabled" });
      await entry.click();
      await page.getByRole("heading", { name: "短信自动记账", exact: true }).waitFor();
      assert.equal(new URL(page.url()).searchParams.get("view"), "sms-setup");
      await page.getByRole("button", { name: "同意转发并启用", exact: true }).waitFor();
      await page.getByRole("button", { name: "查看收件箱", exact: true }).click();
      assert.equal(await page.getByRole("region", { name: "短信收件箱", exact: true }).evaluate(element => document.activeElement === element), true);
      assert.deepEqual(errors, []); assert.deepEqual(backend.routeErrors, []);
      passed(`${width}px settings open SMS setup directly, with the inbox one supported action away`);
    } finally { await context.close(); }
  }
}
async function missingMigrationWorkflow(browser) {
  const backend = mockBackend({ missingSms: true }); const { page, context, errors } = await fixture(browser, backend);
  try {
    await login(page); await page.getByText(/短信自动记账尚未开通|短信自动化尚未开通|短信接收尚未开通|短信服务尚未开通/).first().waitFor();
    assert.equal(backend.secrets.length, 0);
    await page.getByRole("button", { name: "返回账本", exact: true }).click();
    await page.locator(".hero-amount").waitFor();
    passed("an unapplied SMS migration gives setup guidance while the existing personal ledger remains usable");
    assert.deepEqual(errors, []); assert.deepEqual(backend.routeErrors, []);
  } finally { await context.close(); }
}
async function accountSwitchWorkflow(browser) {
  const backend = mockBackend(); const { page, context, errors } = await fixture(browser, backend);
  try {
    await login(page); await openSmsDisclosure(page, "接收与记录"); await page.getByRole("button", { name: "同意转发并启用", exact: true }).click();
    await until(() => backend.secrets.length === 1, "owner token creation before logout");
    await page.getByRole("button", { name: "我已保存", exact: true }).click();
    await page.getByRole("button", { name: "返回账本", exact: true }).click();
    await page.getByRole("button", { name: "我的账户", exact: true }).click();
    const account = page.getByRole("dialog", { name: "我的账户", exact: true });
    await account.getByRole("button", { name: "退出登录并清除本机副本", exact: true }).click();
    await page.getByRole("button", { name: "登录我的账本", exact: true }).waitFor();
    await login(page, "member@example.test"); await page.locator(".hero-amount").waitFor();
    await openSms(page);
    await until(() => backend.requests.some((request) => request.path.endsWith("moneytrail_sms_inbox") && request.id === MEMBER), "member-owned SMS inbox");
    await openSmsDisclosure(page, "接收与记录");
    await page.getByRole("button", { name: "同意转发并启用", exact: true }).waitFor();
    assert.equal(await page.getByText("财付通-群收款", { exact: true }).count(), 0);
    assert.equal((await page.locator("body").innerText()).includes(RAW), false);
    await noSecretDom(page, backend); await noSecretStorage(page, backend);
    assert.equal(backend.configs.get(MEMBER).enabled, false);
    passed("logout and a different account cannot recover the previous account token or SMS inbox");
    assert.deepEqual(errors, []); assert.deepEqual(backend.routeErrors, []);
  } finally { await context.close(); }
}
async function mobileWorkflow(browser) {
  const backend = mockBackend(); const { page, context, errors } = await fixture(browser, backend, { width: 393 });
  try {
    await login(page); await page.getByText("财付通-群收款", { exact: true }).first().waitFor();
    await noOverflow(page, "393px SMS inbox");
    await openSmsDisclosure(page, "接收与记录");
    await page.locator("summary").filter({ hasText: "iPhone 配置步骤" }).click();
    await page.locator(".sms-message").first().getByRole("button", { name: "核对并记录", exact: true }).click();
    await noOverflow(page, "393px expanded guide and review form");
    await page.getByRole("button", { name: "同意转发并启用", exact: true }).click();
    await until(() => backend.secrets.length === 1, "mobile token creation");
    await page.getByRole("button", { name: "显示令牌", exact: true }).click();
    await page.getByText(backend.secrets[0], { exact: true }).waitFor();
    await noOverflow(page, "393px token and iPhone instructions"); await noSecretStorage(page, backend);
    await page.screenshot({ path: path.join(ARTIFACTS, "mobile-token-393.png"), fullPage: true, animations: "disabled" });
    await page.getByRole("button", { name: "我已保存", exact: true }).click();
    await page.screenshot({ path: path.join(ARTIFACTS, "mobile-sms-393.png"), fullPage: true, animations: "disabled" });
    passed("iPhone-sized inbox, one-time token and setup instructions fit without horizontal overflow");
    assert.deepEqual(errors, []); assert.deepEqual(backend.routeErrors, []);
  } finally { await context.close(); }
}
async function reprocessWorkflow(browser) {
  const backend = mockBackend({ ordinaryPending: true }); const { page, context, errors } = await fixture(browser, backend, { width: 393 });
  try {
    await login(page); await openSmsDisclosure(page, "分类与历史整理"); const preview = page.getByRole("button", { name: "预览待确认短信", exact: true });
    const applyCount = () => backend.requests.filter(request => request.path.endsWith("moneytrail_sms_apply_pending")).length;
    await preview.click(); await page.getByText("待确认预览：可入账 4 笔，保留确认 2 笔").waitFor();
    assert.equal(backend.ledgers.get(OWNER).data.transactions.length, 1);
    await page.getByRole("button", { name: "关闭预览", exact: true }).click();
    assert.equal(applyCount(), 0); assert.equal(backend.inboxes.get(OWNER).filter(item => item.status === "pending").length, 6);
    passed("closing read-only pending preview leaves ledger and inbox unchanged");
    await preview.click(); await page.getByRole("button", { name: "确认应用可入账记录", exact: true }).click();
    await until(async () => /已入账 4 笔，仍有 2 笔待确认/.test(await page.locator(".sms-notice").innerText()), "apply result");
    await until(async () => await page.locator(".sms-message.recorded").count() === 4, "refreshed inbox");
    const book = backend.ledgers.get(OWNER).data;
    assert.deepEqual(book.transactions[0], manual); assert.equal(book.transactions.length, 5); assert.equal(book.budgetCents, 900000); assert.deepEqual(book.billCheckedMonths, ["2026-09"]);
    assert.deepEqual(book.transactions.slice(1).map(t => t.category), ["食品酒水", "交通出行", "食品酒水", "居住与家用"]);
    assert.equal(backend.inboxes.get(OWNER).find(item => item.id === GROUP).status, "pending"); assert.equal(backend.inboxes.get(OWNER).find(item => item.id === OTHER).status, "pending");
    const request = backend.requests.find(request => request.path.endsWith("moneytrail_sms_apply_pending")); assert.equal(request.body.p_items.length, 4);
    assert(backend.inboxes.get(OWNER).filter(item => item.status === "recorded").every(item => item.raw_text === null));
    await noOverflow(page, "393px preview/apply result"); await page.screenshot({ path: path.join(ARTIFACTS, "mobile-reprocessed-393.png"), fullPage: true, animations: "disabled" });
    await preview.click(); await page.getByText("待确认预览：可入账 0 笔，保留确认 2 笔").waitFor(); assert.equal(await page.getByRole("button", { name: "确认应用可入账记录", exact: true }).isEnabled(), false);
    assert.equal(applyCount(), 1); assert.equal(book.transactions.length, 5);
    await page.getByRole("button", { name: "返回账本", exact: true }).click(); await until(async () => (await page.locator(".hero-amount").innerText()).includes("119.10"), "applied spending refresh");
    assert.deepEqual(errors, []); assert.deepEqual(backend.routeErrors, []);
    passed("exact preview apply classifies four clear merchants, preserves group/unknown and prevents repeated application");
  } finally { await context.close(); }
}
async function groupedBalanceReprocessWorkflow(browser) {
  const backend = mockBackend({ groupedBalancePending: true }); const { page, context, errors } = await fixture(browser, backend, { width: 393 });
  try {
    await login(page); const pharmacyId = "35000000-0000-4000-8000-000000000001";
    await page.getByText("暂不支持这条短信的格式，请手动核对后记账。", { exact: true }).waitFor(); assert.equal(backend.inboxes.get(OWNER).find(item => item.id === pharmacyId).draft, null);
    await openSmsDisclosure(page, "分类与历史整理");
    await page.getByRole("button", { name: "预览待确认短信", exact: true }).click();
    const view = page.locator(".sms-classification-preview"); await view.getByText(/医疗/).waitFor(); assert.equal(backend.ledgers.get(OWNER).data.transactions.length, 1);
    await page.getByRole("button", { name: "确认应用可入账记录", exact: true }).click();
    await until(async () => /已入账 1 笔，仍有 2 笔待确认/.test(await page.locator(".sms-notice").innerText()), "pharmacy apply");
    const recorded = page.locator(".sms-message.recorded").filter({ hasText: "阿里健康大药房" }); await recorded.waitFor(); assert((await recorded.innerText()).includes("375.00"));
    const book = backend.ledgers.get(OWNER).data; assert.deepEqual(book.transactions[0], manual); assert.equal(book.transactions.length, 2); assert.equal(book.budgetCents, 900000); assert.deepEqual(book.billCheckedMonths, ["2026-09"]); assert.equal(book.transactions[1].category, "医疗保健"); assert.equal(book.transactions[1].amountCents, 37500);
    const item = backend.inboxes.get(OWNER).find(item => item.id === pharmacyId); assert.equal(item.raw_text, null); assert.equal(item.draft.category, "医疗保健");
    assert.equal(backend.inboxes.get(OWNER).find(item => item.id === GROUP).status, "pending"); assert.equal(backend.requests.filter(r => r.path.endsWith("moneytrail_sms_confirm")).length, 0);
    await page.getByRole("button", { name: "预览待确认短信", exact: true }).click(); await page.getByText("待确认预览：可入账 0 笔，保留确认 2 笔").waitFor(); assert.equal(await page.getByRole("button", { name: "确认应用可入账记录", exact: true }).isEnabled(), false);
    await noOverflow(page, "393px grouped balance preview"); await page.screenshot({ path: path.join(ARTIFACTS, "mobile-pharmacy-reprocessed-393.png"), fullPage: true, animations: "disabled" });
    await page.getByRole("button", { name: "返回账本", exact: true }).click(); await until(async () => (await page.locator(".hero-amount").innerText()).includes("433.00"), "pharmacy spending");
    await page.locator(".mobile-nav").getByRole("button", { name: "账目", exact: true }).click(); const row = page.locator(".transaction-row").filter({ hasText: "阿里健康大药房" }); await row.waitFor(); assert((await row.innerText()).includes("医疗"));
    assert.deepEqual(errors, []); assert.deepEqual(backend.routeErrors, []); passed("legacy null draft previews medical category then applies once without treating balance as spending");
  } finally { await context.close(); }
}
async function missingReprocessWorkflow(browser) {
  const backend = mockBackend({ ordinaryPending: true, missingReprocess: true }); const { page, context, errors } = await fixture(browser, backend);
  try {
    await login(page); await openSmsDisclosure(page, "分类与历史整理"); await page.getByRole("button", { name: "预览待确认短信", exact: true }).click(); await until(async () => /自动入账规则尚未升级/.test(await page.locator(".sms-notice").innerText()), "missing preview upgrade");
    assert.equal(backend.ledgers.get(OWNER).data.transactions.length, 1); assert.equal(backend.inboxes.get(OWNER).filter(item => item.status === "pending").length, 6); assert.deepEqual(errors, []); assert.deepEqual(backend.routeErrors, []);
    passed("missing preview migration explains upgrade without changing pending receipts");
  } finally { await context.close(); }
}
async function reprocessLayoutWorkflow(browser) {
  const backend = mockBackend({ ordinaryPending: true }); const { page, context, errors } = await fixture(browser, backend, { width: 320 });
  try {
    await login(page); await openSmsDisclosure(page, "分类与历史整理"); await page.getByRole("button", { name: "预览待确认短信", exact: true }).click(); await page.getByText("待确认预览：可入账 4 笔，保留确认 2 笔").waitFor();
    await noOverflow(page, "320px pending preview controls"); assert.equal(await page.getByRole("button", { name: "确认应用可入账记录", exact: true }).isEnabled(), true); assert.equal(backend.ledgers.get(OWNER).data.transactions.length, 1);
    assert.deepEqual(errors, []); assert.deepEqual(backend.routeErrors, []); passed("320px preview fits without overflow or silently processing receipts");
  } finally { await context.close(); }
}

async function smsPrivacyWorkflow(browser) {
  const backend = mockBackend({ incomePending: true, ordinaryPending: true });
  const receipts = backend.inboxes.get(OWNER);
  const salary = receipts.find(item => item.draft?.kind === "income");
  const id = "36000000-0000-4000-8000-000000000009";
  receipts.push({ ...salary, id, status: "recorded", transaction_id: `sms-${id}`, raw_text: null,
    draft: { ...salary.draft, merchant: "已记工资样例" } });
  const { page, context, errors } = await fixture(browser, backend, { width: 320, sms: false });
  const pin = "324716";
  const button = (name, scope = page) => scope.getByRole("button", { name, exact: true });
  const card = merchant => page.locator(".sms-message").filter({ has: page.getByRole("heading", { name: merchant, exact: true }) });
  const unlock = page.getByRole("dialog", { name: "查看收入与结余", exact: true });
  const writes = () => backend.requests.filter(r => /moneytrail_sms_(confirm|apply_pending|dismiss)$/.test(r.path));
  async function verifyHidden() {
    const rendered = await page.locator(".sms-shell").evaluate(root =>
      [root.innerHTML, ...Array.from(root.querySelectorAll("input,textarea"), field => field.value)].join("\n"));
    assert.doesNotMatch(rendered, /合成工资|已记工资|18,?000\.00|薪资备注|8xxxx元|尚未验证|合成收入/);
    assert.equal(await page.locator(".sms-original, .sms-private form").count(), 0);
  }
  async function enterPin() {
    await unlock.waitFor();
    await page.keyboard.type(pin);
    await unlock.waitFor({ state: "hidden" });
  }
  try {
    await login(page);
    await button("设置收入隐私锁", page.locator(".hero-income")).click();
    const setup = page.getByRole("dialog", { name: "设置收入隐私锁", exact: true });
    await setup.waitFor();
    await page.keyboard.type(pin + pin);
    await setup.waitFor({ state: "hidden" });

    await button("去确认").click();
    await button("批量核对 4 笔").click();
    const batch = page.getByRole("dialog", { name: "批量核对", exact: true });
    await button("确认入账 4 笔", batch).waitFor();
    await verifyHidden();
    await button("取消", batch).click();
    await page.locator(".sms-message.sms-private").first().waitFor();
    assert.equal(await page.locator(".sms-message.sms-private").count(), 2);
    const expense = card("财付通-群收款");
    await button("核对并记录", expense).click();
    const type = expense.getByRole("combobox", { name: /^交易类型/ });
    await type.selectOption("income");
    await unlock.waitFor();
    await button("取消", unlock).click();
    assert.equal(await type.inputValue(), "expense", "cancelled unlock must leave the original type unchanged");
    await button("查看短信原文", expense).click();
    await enterPin();
    await expense.locator(".sms-original summary").click();
    await expense.getByText(RAW, { exact: true }).waitFor();
    await type.selectOption("income");
    await expense.getByLabel("备注", { exact: true }).fill("薪资备注");
    const income = card("合成工资样例");
    await button("核对并记录", income).click();
    await income.getByRole("combobox", { name: /^交易类型/ }).selectOption("expense");
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    await verifyHidden();
    assert.equal(await page.locator(".sms-message.sms-private").count(), 3);
    await button("查看收入", page.locator(".sms-message.sms-private").first()).click();
    await enterPin();
    assert.equal(await expense.getByLabel("备注", { exact: true }).inputValue(), "薪资备注");
    assert.equal(await type.inputValue(), "income");
    assert.equal(await income.getByRole("combobox", { name: /^交易类型/ }).inputValue(), "expense");
    await button("隐藏收入", page.locator(".sms-inbox")).click();
    await verifyHidden();
    assert.equal(writes().length, 0, "unlock, relock and draft changes must not write receipts");
    const coffee = card("街角咖啡店");
    await button("采用推荐", coffee).click();
    await button("确认并记入账本", coffee).click();
    await until(() => writes().length === 1, "ordinary expense confirmation while locked");
    assert.equal(writes()[0].body.p_draft.kind, "expense");
    await button("批量核对 3 笔").waitFor();
    await verifyHidden();
    await noOverflow(page, "320px private SMS review");
    await page.screenshot({ path: path.join(ARTIFACTS, "pending-private-320.png"), fullPage: true, animations: "disabled" });
    passed("locked pending receipts hide salaries, unknown SMS and raw balances, preserve both types of edit and allow expenses");

    await button("返回总览").click();
    await openSms(page);
    await page.locator(".sms-message.recorded.sms-private").getByText("已入账", { exact: true }).waitFor();
    await openSmsDisclosure(page, "分类与历史整理");
    await button("预览待确认短信").click();
    const preview = page.locator(".sms-classification-preview");
    await preview.getByText("滴滴打车", { exact: true }).waitFor();
    await verifyHidden();
    await button("查看收入", preview).first().click();
    await enterPin();
    await preview.getByText("合成工资样例", { exact: true }).waitFor();
    await card("已记工资样例").waitFor();
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    await verifyHidden();
    assert.equal(writes().length, 1);
    await noOverflow(page, "320px locked inbox and history preview");
    await page.screenshot({ path: path.join(ARTIFACTS, "inbox-private-320.png"), fullPage: true, animations: "disabled" });
    assert.deepEqual(errors, []); assert.deepEqual(backend.routeErrors, []);
    passed("inbox history and open classification preview re-lock without applying or recording any income");
  } finally { await context.close(); }
}

async function incomeWorkflow(browser, width) {
  const backend = mockBackend({ incomePending: true }); const { page, context, errors } = await fixture(browser, backend, { width, sms: false });
  try {
    await login(page); await page.locator(".hero-amount").waitFor();
    assert.equal(await page.locator(".hero-income dt").innerText(), "本月收入");
    assert.equal(await page.locator(".hero-income dd").innerText(), "¥0.00", "pending salary, refunds, transfers and another month's salary are not current income");
    assert.equal(await page.locator(".hero-amount").innerText(), "¥40.00");
    assert.match(await page.locator(".budget-note").innerText(), /8,960\.00/);
    await noOverflow(page, `${width}px income summary before confirmation`);
    await openSms(page);
    const salary = page.locator(".sms-message").filter({ has: page.getByRole("heading", { name: "合成工资样例", exact: true }) });
    await salary.waitFor();
    const summaries = [
      ["合成工资样例", "收入", "+¥18,000.00"],
      ["合成退款候选", "退款", "+¥18.00"],
      ["合成本人转账候选", "转账，不计消费", "¥5,000.00"],
      ["财付通-群收款", "消费支出", "−¥30.90"],
    ];
    for (const [merchant, kind, amount] of summaries) {
      const card = page.locator(".sms-message").filter({ has: page.getByRole("heading", { name: merchant, exact: true }) });
      assert.equal(await card.locator(".sms-message-kind").innerText(), kind);
      assert.equal(await card.locator(".sms-message-summary > strong").innerText(), amount);
    }
    await page.getByText("尚未识别交易时间", { exact: true }).waitFor();
    await salary.getByRole("button", { name: "核对并记录", exact: true }).click();
    assert.equal(await salary.getByRole("combobox", { name: /^交易类型/ }).inputValue(), "income");
    const salaryCategory = salary.getByRole("combobox", { name: /^收入类别/ });
    assert.deepEqual(await salaryCategory.locator("option").allTextContents(), ["工资", "亲友赠与", "交易收入", "其他收入"]);
    assert.equal(await salaryCategory.inputValue(), "工资");
    assert.equal(await salary.getByRole("combobox", { name: /^(分类|一级分类|二级分类)/ }).count(), 0, "income uses only the income category selector");
    const remember = salary.getByRole("checkbox", { name: "以后这家都这样分类", exact: true });
    assert(await remember.isVisible() && await remember.isDisabled() && !await remember.isChecked(), "income cannot teach an expense merchant rule");
    await noOverflow(page, `${width}px income candidate and confirmation form`);
    if (width === 320) await salary.screenshot({ path: path.join(ARTIFACTS, "income-candidate-320.png"), animations: "disabled" });
    const original = clone(backend.ledgers.get(OWNER).data);
    const unknown = page.locator(".sms-message.pending").filter({ hasText: "未能识别完整交易，请手动核对。" });
    assert(await unknown.getByRole("heading", { name: "需要手动核对的银行短信", exact: true }).isVisible());
    await unknown.getByRole("button", { name: "核对并记录", exact: true }).click();
    const unknownType = unknown.getByRole("combobox", { name: /^交易类型/ });
    assert.equal(await unknownType.inputValue(), "", "unverified raw income must not default to an expense or infer its type");
    assert.equal(await unknown.getByLabel("交易时间", { exact: true }).inputValue(), "", "receipt time is not a verified transaction time");
    await unknown.getByLabel("金额（元）", { exact: true }).fill("1000.00");
    await unknown.getByLabel("交易时间", { exact: true }).fill("2026-10-22T15:20");
    await unknown.getByLabel("商户或用途", { exact: true }).fill("人工核对的收入");
    assert(await unknown.getByRole("heading", { name: "人工核对的收入", exact: true }).isVisible());
    await unknown.getByRole("button", { name: "确认并记入账本", exact: true }).click();
    assert.equal(await unknownType.evaluate(element => element.validity.valueMissing), true);
    assert.equal(backend.requests.filter(request => request.path.endsWith("moneytrail_sms_confirm")).length, 0, "the type must be selected before confirmation can send a request");
    assert.equal(backend.ledgers.get(OWNER).data.transactions.length, original.transactions.length);
    await unknownType.selectOption("income");
    const unknownIncomeCategory = unknown.getByRole("combobox", { name: /^收入类别/ });
    assert.equal(await unknownIncomeCategory.inputValue(), "其他收入");
    await unknownIncomeCategory.selectOption("交易收入");
    await unknown.getByRole("button", { name: "确认并记入账本", exact: true }).click();
    await until(() => backend.ledgers.get(OWNER).data.transactions.length === original.transactions.length + 1, "explicitly typed manual income confirmation");
    const manualIncome = backend.ledgers.get(OWNER).data.transactions.at(-1);
    assert.equal(manualIncome.kind, "income");
    assert.equal(manualIncome.category, "其他");
    assert.equal(manualIncome.subcategory, "交易收入");
    await page.locator(".sms-message.recorded").getByRole("heading", { name: "人工核对的收入", exact: true }).waitFor();
    await salary.getByRole("button", { name: "核对并记录", exact: true }).click();
    await salary.getByRole("button", { name: "确认并记入账本", exact: true }).click();
    await until(() => backend.ledgers.get(OWNER).data.transactions.length === original.transactions.length + 2, "salary confirmation");
    const book = backend.ledgers.get(OWNER).data;
    assert.deepEqual(book.transactions.slice(0, original.transactions.length), original.transactions);
    assert.equal(book.budgetCents, original.budgetCents);
    assert.equal(book.transactions.at(-1).kind, "income");
    assert.equal(book.transactions.at(-1).amountCents, 1800000);
    assert.equal(book.transactions.at(-1).category, "其他");
    assert.equal(book.transactions.at(-1).subcategory, "工资");
    assert.equal(backend.requests.filter(request => request.path.endsWith("moneytrail_sms_confirm")).length, 2);
    assert.equal(backend.requests.filter(request => request.path.endsWith("save_moneytrail_ledger")).length, 0);
    await page.getByRole("button", { name: "返回账本", exact: true }).click();
    await until(async () => await page.locator(".hero-income dd").innerText() === "¥19,000.00", "confirmed income summary");
    assert.equal(await page.locator(".hero-amount").innerText(), "¥40.00", "income does not reduce consumption");
    assert.match(await page.locator(".budget-note").innerText(), /8,960\.00/, "income does not increase the consumption budget");
    const row = page.locator(".transaction-row").filter({ hasText: "合成工资样例" });
    assert.equal(await row.locator(".transaction-meta").innerText(), "10-22 14:50 · 工资");
    assert.equal(await row.locator(".transaction-amount").innerText(), "+¥18,000.00");
    await noOverflow(page, `${width}px confirmed income summary`);
    await page.screenshot({ path: path.join(ARTIFACTS, `income-summary-${width}.png`), animations: "disabled" });
    await page.locator("#month").fill("2026-09");
    assert.equal(await page.locator(".hero-income dd").innerText(), "¥9,900.00", "income follows the selected transaction month");
    assert.equal(await page.locator(".hero-amount").innerText(), "¥0.00");
    assert.deepEqual(errors, []); assert.deepEqual(backend.routeErrors, []);
    passed(`${width}px income confirmation updates income only; unverified SMS requires an explicit type and transaction time`);
  } finally { await context.close(); }
}

async function refundLinkWorkflow(browser) {
  const backend = mockBackend({ incomePending: true });
  const book = backend.ledgers.get(OWNER);
  const original = {
    ...manual, id: "refund-original", amountCents: 1800, date: "2026-10-20T09:00", merchant: "样例咖啡店",
    category: "食品酒水", subcategory: "咖啡奶茶", platform: "美团",
  };
  const unrelated = {
    ...original, id: "refund-unrelated", date: "2026-10-22T11:20", merchant: "等金额的其他店铺",
    category: "居住与家用", subcategory: "日用品",
  };
  book.data.transactions.push(original, unrelated);
  const refundItem = backend.inboxes.get(OWNER).find(item => item.draft?.kind === "refund");
  Object.assign(refundItem.draft, { merchant: original.merchant, category: "其他" });
  const { page, context, errors } = await fixture(browser, backend, { width: 393, sms: false });
  try {
    await login(page);
    await page.getByRole("button", { name: "去确认", exact: true }).click();
    const refund = page.locator(".sms-message").filter({ has: page.getByRole("heading", { name: original.merchant, exact: true }) });
    await refund.getByRole("button", { name: "核对并记录", exact: true }).click();
    assert.equal(await refund.getByRole("combobox", { name: /^交易类型/ }).inputValue(), "refund");
    const originalExpense = refund.getByRole("combobox", { name: /^关联原消费/ });
    assert.equal(await originalExpense.inputValue(), "", "a suggestion must not link a refund without user selection");
    const suggestions = originalExpense.locator('optgroup[label="建议关联"] option');
    await suggestions.first().waitFor({ state: "attached" });
    assert.deepEqual(await suggestions.evaluateAll(options => options.map(option => option.value)), [original.id], "an unrelated purchase of exactly the same amount must not be recommended");
    assert.equal(await originalExpense.locator('optgroup[label="其他支出"] option').filter({ hasText: unrelated.merchant }).count(), 1);
    await noOverflow(page, "393px pending refund review");

    await originalExpense.selectOption(original.id);
    assert.equal(backend.ledgers.get(OWNER).data.transactions.some(tx => tx.sourceRef === `sms-${refundItem.id}`), false);
    await refund.getByRole("button", { name: "确认并记入账本", exact: true }).click();
    await page.getByText("已确认并记入云端账本。", { exact: true }).waitFor();
    await refund.waitFor({ state: "hidden" });
    const confirmations = backend.requests.filter(request => request.path.endsWith("/moneytrail_sms_confirm") && request.body?.p_id === refundItem.id);
    assert.equal(confirmations.length, 1);
    assert.equal(confirmations[0].body.p_draft.linkedTransactionId, original.id);
    const saved = backend.ledgers.get(OWNER).data.transactions.filter(tx => tx.sourceRef === `sms-${refundItem.id}`);
    assert.equal(saved.length, 1);
    assert.equal(saved[0].kind, "refund");
    assert.equal(saved[0].amountCents, original.amountCents);
    assert.equal(saved[0].linkedTransactionId, original.id);
    assert.equal(saved[0].category, original.category);
    assert.equal(saved[0].subcategory, original.subcategory);
    assert.equal(saved[0].platform, original.platform);
    assert.deepEqual(backend.ledgers.get(OWNER).data.transactions.find(tx => tx.id === original.id), original);
    assert.deepEqual(errors, []);
    assert.deepEqual(backend.routeErrors, []);
    passed("pending refunds suggest only matching merchants and link the selected expense once while inheriting its classification");
  } finally { await context.close(); }
}

async function monthRolloverWorkflow(browser) {
  const backend = mockBackend(); const { page, context, errors } = await fixture(browser, backend, { sms: false });
  try {
    await page.clock.setFixedTime(new Date("2026-10-31T15:59:00Z"));
    await login(page); await page.locator(".hero-amount").waitFor();
    assert.equal(await page.locator("#month").inputValue(), "2026-10");
    await openSms(page);
    await page.clock.setFixedTime(new Date("2026-10-31T16:01:00Z"));
    const current = backend.ledgers.get(OWNER);
    const transaction = { ...manual, id: "november-expense", amountCents: 2500, date: "2026-11-01T00:01" };
    backend.ledgers.set(OWNER, { ...current, data: { ...current.data, transactions: [...current.data.transactions, transaction] }, revision: current.revision + 1 });
    await page.getByRole("button", { name: "刷新收件箱", exact: true }).click();
    await page.getByRole("button", { name: "刷新收件箱", exact: true }).waitFor();
    await page.getByRole("button", { name: "返回账本", exact: true }).click();
    await until(async () => (await page.locator("#month").inputValue()) === "2026-11", "calendar month rollover while SMS panel is open");
    assert((await page.locator(".hero-amount").innerText()).includes("25.00"));
    passed("current-month dashboard follows Shanghai midnight and includes a new month's server-added expense");

    await page.locator("#month").fill("2026-09");
    await openSms(page);
    await page.clock.setFixedTime(new Date("2026-11-30T16:01:00Z"));
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.getByRole("button", { name: "返回账本", exact: true }).click();
    assert.equal(await page.locator("#month").inputValue(), "2026-09", "rollover preserves an explicitly selected historical month");
    assert.deepEqual(errors, []); assert.deepEqual(backend.routeErrors, []);
    passed("calendar rollover preserves a deliberately selected historical month");
  } finally { await context.close(); }
}

async function automaticLedgerRefreshWorkflow(browser) {
  const backend = mockBackend(); const { page, context, errors } = await fixture(browser, backend, { sms: false, controlledClock: true });
  try {
    await login(page); await page.locator(".hero-amount").waitFor();
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
    assert((await page.locator(".hero-amount").innerText()).includes("58.00"));
    const appendSms = (id, amountCents, merchant) => {
      const current = backend.ledgers.get(OWNER);
      const transaction = { ...manual, id, amountCents, merchant, source: "sms", sourceRef: id, date: "2026-10-22T19:31", note: "" };
      backend.ledgers.set(OWNER, { ...current, data: { ...current.data, transactions: [...current.data.transactions, transaction] }, revision: current.revision + 1 });
    };
    appendSms("sms-visible-poll", 1200, "自动记录的便利店消费");
    const readCount = () => backend.requests.filter(request => request.path.endsWith("moneytrail_ledgers")).length;
    const initialReads = readCount();
    await page.clock.fastForward(30_000);
    await until(async () => (await page.locator(".hero-amount").innerText()).includes("70.00"), "visible polling updates homepage spending without a click");
    await page.getByText("自动记录的便利店消费", { exact: true }).waitFor();
    assert.equal(readCount(), initialReads + 1);
    passed("a visible homepage automatically displays a new server-recorded SMS transaction on its 30-second poll");

    await page.evaluate(() => { Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" }); document.dispatchEvent(new Event("visibilitychange")); });
    appendSms("sms-foreground-wake", 500, "返回前台后的自动消费");
    const readsBeforeHidden = readCount();
    await page.clock.fastForward(30_000);
    assert.equal(readCount(), readsBeforeHidden, "hidden pages skip ledger polling");
    assert((await page.locator(".hero-amount").innerText()).includes("70.00"));
    await page.evaluate(() => { Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" }); document.dispatchEvent(new Event("visibilitychange")); });
    await until(async () => (await page.locator(".hero-amount").innerText()).includes("75.00"), "visibility return updates homepage without focus or manual sync");
    await page.getByText("返回前台后的自动消费", { exact: true }).waitFor();
    assert.equal(readCount(), readsBeforeHidden + 1);
    assert.equal(backend.requests.filter(request => request.path.endsWith("save_moneytrail_ledger")).length, 0);
    assert.deepEqual(errors, []); assert.deepEqual(backend.routeErrors, []);
    passed("returning to a visible homepage immediately fetches SMS spending without a focus event or sync button");
  } finally { await context.close(); }
}

async function ledgerRefreshFailureWorkflow(browser, batch = false) {
  const backend = mockBackend({ ordinaryPending: batch }); const { page, context, errors } = await fixture(browser, backend);
  try {
    await login(page);
    if (batch) {
      await openSmsDisclosure(page, "分类与历史整理");
      await page.getByRole("button", { name: "预览待确认短信", exact: true }).click();
      await page.getByText("待确认预览：可入账 4 笔，保留确认 2 笔").waitFor();
      backend.ledgerRead.fail = true;
      await page.getByRole("button", { name: "确认应用可入账记录", exact: true }).click();
    } else {
      const group = page.locator(".sms-message").filter({ hasText: "财付通-群收款" });
      await group.getByRole("button", { name: "核对并记录", exact: true }).click();
      await group.getByLabel("商户或用途", { exact: true }).fill("核对后的消费");
      await group.getByRole("combobox", { name: /^分类/ }).selectOption("居住与家用");
      backend.ledgerRead.fail = true;
      await group.getByRole("button", { name: "确认并记入账本", exact: true }).click();
    }
    await until(async () => /已入账 4 笔|已确认并记入云端账本/.test(await page.locator(".sms-notice").innerText()), "successful SMS write despite failed ledger read");
    assert((await page.locator(".sms-notice").innerText()).includes("首页账目尚未刷新"), "successful server write must explain that the homepage still shows stale spending");
    assert.equal(backend.ledgers.get(OWNER).data.transactions.length, batch ? 5 : 2);
    assert((await page.locator(".hero-amount").textContent()).includes("58.00"));
    const endpoint = batch ? "moneytrail_sms_apply_pending" : "moneytrail_sms_confirm";
    backend.ledgerRead.fail = false;
    await page.getByRole("button", { name: "重试账本同步", exact: true }).click();
    await until(async () => (await page.locator(".hero-amount").textContent()).includes(batch ? "119.10" : "88.90"), "retry refresh updates spending without resubmitting the SMS");
    assert.equal(backend.requests.filter(request => request.path.endsWith(endpoint)).length, 1);
    assert.deepEqual(errors, []); assert.deepEqual(backend.routeErrors, []);
    passed(`${batch ? "batch" : "single"} SMS success explains stale homepage after a failed refresh and offers a read-only retry`);
  } finally { await context.close(); }
}

(async () => {
  await mkdir(ARTIFACTS, { recursive: true });
  let output = "";
  const server = spawn(process.execPath, [path.join(ROOT, "node_modules", "vite", "bin", "vite.js"), "--host", "127.0.0.1", "--port", String(PORT)], { cwd: ROOT, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, MONEYTRAIL_BASE_PATH: "/Moneytrail-/", VITE_SUPABASE_URL: PROJECT, VITE_SUPABASE_PUBLISHABLE_KEY: PUBLIC_KEY, VITE_SUPABASE_ANON_KEY: "" } });
  server.stdout.on("data", (chunk) => { output += chunk; }); server.stderr.on("data", (chunk) => { output += chunk; });
  let browser;
  try {
    await ready(server, () => output);
    browser = await chromium.launch({ headless: true, ...(process.env.MONEYTRAIL_CHROMIUM_PATH ? { executablePath: process.env.MONEYTRAIL_CHROMIUM_PATH } : {}), args: ["--no-sandbox"] });
    const suite = process.env.MONEYTRAIL_SMS_SMOKE_SUITE;
    if (suite === "privacy") {
      await smsPrivacyWorkflow(browser);
    } else if (suite === "batch-review") {
      await pendingSuggestionWorkflow(browser);
      await overviewPendingBatchWorkflow(browser);
    } else {
      for (const width of [320, 393, 1440]) await incomeWorkflow(browser, width);
      await smsPrivacyWorkflow(browser);
      await refundLinkWorkflow(browser);
      if (suite !== "income") {
        await overviewPendingSmsWorkflow(browser);
        await pendingSuggestionWorkflow(browser);
        await overviewPendingBatchWorkflow(browser);
        await receiptReviewWorkflow(browser);
        await iphonePreferencesWorkflow(browser);
        await automaticLedgerRefreshWorkflow(browser); await monthRolloverWorkflow(browser); await ledgerRefreshFailureWorkflow(browser); await ledgerRefreshFailureWorkflow(browser, true); await entryWorkflow(browser); await ownerWorkflow(browser); await missingMigrationWorkflow(browser); await accountSwitchWorkflow(browser); await mobileWorkflow(browser); await reprocessWorkflow(browser); await groupedBalanceReprocessWorkflow(browser); await missingReprocessWorkflow(browser); await reprocessLayoutWorkflow(browser);
      }
    }
    process.stdout.write(`\n${checks} SMS browser checks passed using intercepted service fixtures. Live SMS forwarding and iOS execution still require phone verification.\n`);
  } catch (error) { process.stderr.write(`${error.stack || error}\n`); process.exitCode = 1; }
  finally { if (browser) await browser.close(); server.kill(); }
})();
