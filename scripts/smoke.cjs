/* Production-browser smoke checks. Build first: npm run build && npm run test:e2e. */
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { readFile, readdir, mkdir } = require("node:fs/promises");
const path = require("node:path");
const { chromium } = require("playwright");

const ROOT = path.resolve(__dirname, "..");
const PORT = Number(process.env.MONEYTRAIL_SMOKE_PORT || 4183);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const baseSegments = (process.env.MONEYTRAIL_BASE_PATH || "/")
  .split("/")
  .filter(Boolean);
const BASE_PATH = baseSegments.length ? `/${baseSegments.join("/")}/` : "/";
const BASE = new URL(BASE_PATH, ORIGIN).href;
const KEY = "moneytrail:v1";
const ARTIFACTS = path.join(ROOT, "test-results");
let checks = 0;
const passed = (name) => {
  checks++;
  process.stdout.write(`PASS ${name}\n`);
};

async function ready(server, output) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null)
      throw new Error(`Preview process exited: ${output()}`);
    try {
      const response = await fetch(BASE);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`Preview server did not become ready: ${output()}`);
}

async function data(page) {
  return page.evaluate(
    (key) => JSON.parse(localStorage.getItem(key) || '{"transactions":[]}'),
    KEY,
  );
}

async function countIs(page, expected) {
  await page.waitForFunction(
    ({ key, count }) => {
      try {
        return (
          JSON.parse(localStorage.getItem(key) || '{"transactions":[]}')
            .transactions.length === count
        );
      } catch {
        return false;
      }
    },
    { key: KEY, count: expected },
  );
}

async function go(page, label, mobile = false) {
  const nav = page.locator(mobile ? ".mobile-nav" : ".sidebar-nav");
  await nav.getByRole("button", { name: new RegExp(`^${label}`) }).click();
}

async function openCapture(page, mobile = false) {
  await go(page, "账目", mobile);
  await page.getByRole("button", { name: "导入与补录", exact: true }).click();
}

async function expandDetails(scope, title) {
  const summary = scope.getByText(title, { exact: true });
  if (!await summary.evaluate(element => element.closest("details").open)) await summary.click();
}

function transactionEntry(page, merchant) {
  return page.locator(".transaction-entry").filter({ has: page.getByText(merchant, { exact: true }) });
}

async function transactionAction(page, merchant, action = "编辑") {
  const entry = transactionEntry(page, merchant);
  if (await entry.getAttribute("open") === null) await entry.locator("summary.transaction-row").click();
  await entry.getByRole("button", { name: `${action}${merchant}`, exact: true }).click();
}

async function noOverflow(page, where) {
  const dimensions = await page.evaluate(() => ({
    body: document.documentElement.scrollWidth,
    viewport: innerWidth,
  }));
  assert(
    dimensions.body <= dimensions.viewport + 1,
    `${where}: horizontal overflow ${JSON.stringify(dimensions)}`,
  );
}

async function money(page, selector, expected) {
  const value = await page.locator(selector).textContent();
  const parsed = Number(
    value
      .replaceAll(",", "")
      .replaceAll("−", "-")
      .replace(/[^\d.-]/g, ""),
  );
  assert.equal(parsed, expected, `${selector}: ${value}`);
}

async function addManual(page, values = {}) {
  await page.getByRole("button", { name: "记一笔", exact: true }).click();
  const modal = page.getByRole("dialog");
  await modal
    .getByLabel("类型", { exact: true })
    .selectOption(values.kind || "expense");
  await modal
    .getByLabel("金额（元）", { exact: true })
    .fill(values.amount || "38.50");
  await modal
    .getByLabel("商户 / 对方", { exact: true })
    .fill(values.merchant || "测试餐厅");
  await modal
    .getByLabel("发生时间", { exact: true })
    .fill(values.date || "2026-10-22T12:30");
  if (values.kind === "transfer") {
    if (values.purpose) await modal.getByLabel("转账用途", { exact: true }).selectOption(values.purpose);
    if (values.direction) await modal.getByLabel("资金方向", { exact: true }).selectOption(values.direction);
  } else if (values.kind === "income") {
    if (values.subcategory) await modal.getByLabel("收入类别", { exact: true }).selectOption(values.subcategory);
  } else {
    await modal.getByLabel("一级分类", { exact: true }).selectOption(values.category || "食品酒水");
  }
  if (values.note || (values.kind !== "income" && values.subcategory)) {
    await expandDetails(modal, "更多信息");
    if (values.note) await modal.getByLabel("备注（可选）", { exact: true }).fill(values.note);
    if (values.kind !== "income" && values.subcategory) {
      await modal.getByLabel("二级分类（可选）", { exact: true }).selectOption(values.subcategory);
    }
  }
  if (values.linkedTransactionId)
    await modal
      .getByLabel("关联原消费（可选）")
      .selectOption(values.linkedTransactionId);
  await modal.getByRole("button", { name: "确认保存", exact: true }).click();
  await modal.waitFor({ state: "detached" });
}

async function fixture(browser, mobile = false) {
  const context = await browser.newContext({
    viewport: mobile
      ? { width: 390, height: 844 }
      : { width: 1440, height: 1000 },
    locale: "zh-CN",
    timezoneId: "Asia/Shanghai",
    ...(mobile ? { isMobile: true, hasTouch: true, deviceScaleFactor: 1 } : {}),
    acceptDownloads: true,
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(10000);
  await page.clock.setFixedTime(new Date("2026-10-22T04:30:00Z"));
  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.getByRole("heading", { level: 1 }).waitFor();
  await page.locator("#month").fill("2026-10");
  return { page, context, errors };
}

async function monthHeaderWorkflow(browser) {
  const { page, context, errors } = await fixture(browser, true);
  try {
    const bar = page.locator(".month-picker");
    const month = bar.locator("#month");
    const prev = bar.getByRole("button", { name: "上个月" });
    const next = bar.getByRole("button", { name: "下个月" });
    await month.fill("2026-12");
    for (const width of [320, 375, 390, 430]) {
      await page.setViewportSize({ width, height: 900 });
      let first;
      for (const section of ["总览", "账目", "复盘"]) {
        await go(page, section, true);
        assert.equal(await bar.locator(".month-field > span").innerText(), "2026年12月");
        const initial = await bar.boundingBox();
        first ??= initial;
        assert.deepEqual(initial, first, "monthly controls should stay in place across tabs");
        await month.focus();
        assert.deepEqual(await bar.boundingBox(), initial);
        const aligned = await bar.evaluate(picker => {
          const bounds = selector => picker.closest("header").querySelector(selector).getBoundingClientRect();
          const row = picker.getBoundingClientRect();
          const centered = box => Math.abs((box.top + box.bottom) - (row.top + row.bottom)) < 2;
          const input = picker.querySelector("#month");
          const hit = input.getBoundingClientRect();
          const label = bounds(".month-field > span");
          const actions = picker.closest("header").querySelector(".transaction-list-actions")?.getBoundingClientRect();
          return getComputedStyle(input).opacity === "0" && label.width > 0 && centered(label)
            && centered(hit) && hit.height >= 44 && hit.width >= label.width - 1
            && document.elementFromPoint(hit.left + hit.width / 2, hit.top + hit.height / 2) === input
            && [...picker.querySelectorAll(".month-step")].every(button => {
              const box = button.getBoundingClientRect();
              return box.width >= 44 && box.height >= 44 && centered(box);
            })
            && row.top - bounds(".header-actions").bottom >= 12
            && (!actions || (centered(actions) && actions.left >= row.right && actions.right <= innerWidth));
        });
        assert(aligned, width + "px " + section + " calendar label, tap targets and header spacing");
      }
    }
    await next.click();
    assert.equal(await month.inputValue(), "2027-01");
    await prev.click();
    assert.equal(await month.inputValue(), "2026-12");
    await month.fill("2000-01");
    assert(await prev.isDisabled());
    await month.fill("2199-12");
    assert(await next.isDisabled());
    await page.getByRole("button", { name: "回到本月" }).click();
    assert.equal(await month.inputValue(), "2026-10");
    assert.deepEqual(errors, []);
    passed("monthly navigation stays aligned on three mobile pages, supports year rollover and date limits");

    // Simulate desktop engines that treat a month input as plain text.
    await page.addInitScript(() => {
      const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "type");
      Object.defineProperty(HTMLInputElement.prototype, "type", { ...descriptor,
        get() { const type = descriptor.get.call(this); return type === "month" ? "text" : type; },
      });
    });
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.reload({ waitUntil: "networkidle" });
    const trigger = bar.locator("button.month-field");
    const dialog = page.getByRole("dialog", { name: "选择月份" });
    const year = dialog.getByLabel("年份");
    await trigger.press("Enter");
    await year.selectOption("2025");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.equal(await trigger.innerText(), "2026年10月");
    await trigger.press("Space");
    assert.equal(await year.inputValue(), "2026");
    await year.selectOption("2024");
    await dialog.getByRole("button", { name: "2 月", exact: true }).press("Enter");
    await dialog.waitFor({ state: "hidden" });
    assert.equal(await trigger.innerText(), "2024年2月");
    assert(await trigger.evaluate(el => el === document.activeElement));
    assert.deepEqual(errors, []);
    passed("month dialog supports keyboard selection and cancellation without a native month input");
  } finally {
    await context.close();
  }
}

function dailyEntries() {
  return [
    ["22T11:50", "桥边小馆", 3680, "食品酒水", "堂食聚餐"],
    ["22T09:08", "北京轨道交通", 400, "交通出行", "公共交通"],
    ["22T08:30", "街角咖啡", 1800, "食品酒水", "咖啡奶茶"],
    ["21T19:30", "生活超市", 6850, "食品酒水", "食品采购"],
    ["21T14:00", "周末书店", 7990, "学习培训", "教材"],
    ["21T11:30", "上海联劝公益基金会", 100, "其他", "公益捐款"],
    ["20T17:40", "街角咖啡", 2200, "食品酒水", "咖啡奶茶"],
    ["18T10:20", "出行平台", 4270, "待分类"],
    ["16T13:30", "房间收纳", 12800, "居住与家用", "日用品"],
    ["14T13:30", "居家用品退款", 5600, "居住与家用", "日用品", "refund"],
    ["13T10:20", "移动话费", 10000, "通讯", "手机话费与流量"],
    ["11T10:30", "商场购物", 32500, "衣着与美妆", "衣物"],
    ["10T12:20", "薪资到账", 1200000, "其他", "工资", "income"],
    ["08T13:20", "本人转账", 550000, "待分类", "储蓄与投资 · 存入", "transfer"],
    ["07T15:30", "社区超市", 18300, "食品酒水", "食品采购"],
    ["06T20:15", "小城影院", 12500, "休闲娱乐", "电影演出"],
    ["03T16:35", "朋友聚会", 28660, "食品酒水", "堂食聚餐"],
    ["01T12:00", "出行平台", 5960, "交通出行", "打车"],
    ["2026-09-19T13:20", "街角咖啡", 1500, "食品酒水", "咖啡奶茶"],
    ["2026-09-17T08:00", "出差住宿", 135000, "居住与家用", "住宿"],
    ["2026-09-13T09:30", "海边餐厅", 41200, "食品酒水", "堂食聚餐"],
    ["2026-09-28T20:00", "酒店", 80000, "居住与家用", "住宿"],
  ].map(([when, merchant, amountCents, category, subcategory, kind = "expense"], i) => ({
    id: "daily-" + i, kind, date: when.length === 8 ? "2026-10-" + when : when, merchant, category, amountCents,
    subcategory, source: "manual", note: "",
  }));
}

async function incomePrivacyWorkflow(browser) {
  const { page, context, errors } = await fixture(browser, true);
  try {
    const entries = dailyEntries();
    entries[0].smsEvidence = { text: "原始脱敏凭据" };
    Object.assign(entries.find(item => item.kind === "income"), { date: "2026-10-22T12:15", note: "保密备注" });
    await page.evaluate(({ key, entries }) => localStorage.setItem(key, JSON.stringify({
      version: 1, transactions: entries, billCheckedMonths: [], budgetCents: 0,
    })), { key: KEY, entries });
    await page.reload({ waitUntil: "networkidle" });
    const button = name => page.getByRole("button", { name, exact: true });
    const before = await data(page);
    const prompt = page.locator("dialog.income-pin");
    const enter = async (code = "563927") => {
      await prompt.waitFor();
      await page.keyboard.type(code);
      await prompt.waitFor({ state: "detached" });
    };
    const hide = () => page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
    const privateData = /薪资到账|保密备注|原始脱敏凭据|12,?000\.00|10,?575\.90|8,?513\.90/;
    const redacted = async () => {
      // Check attributes and collapsed content too, not only rendered text.
      assert.equal((await page.locator("body").innerHTML()).match(privateData)?.[0], undefined);
      assert.doesNotMatch((await page.locator("input,textarea").evaluateAll(nodes => nodes.map(x => x.value))).join(" "), privateData);
    };
    await button("设置收入隐私锁").click();
    await enter("563927563927");
    await page.reload({ waitUntil: "networkidle" });
    await button("查看收入").waitFor();
    await redacted();
    assert.deepEqual(await page.locator(".hero-bottom dd").allTextContents(), ["••••••", "••••••"]);
    await page.screenshot({ path: path.join(ARTIFACTS, "privacy-390.png") });
    await page.setViewportSize({ width: 320, height: 740 });
    assert(await page.locator(".hero-bottom dd").evaluateAll(nodes => nodes.every(node =>
      node.scrollWidth <= node.clientWidth + 1 && node.clientHeight <= parseFloat(getComputedStyle(node).lineHeight) + 1
    )), "masked totals fit on one line");
    await page.setViewportSize({ width: 390, height: 844 });
    await button("查看收入").click();
    await page.keyboard.type("000000");
    await prompt.getByText("密码错误，请重试。").waitFor();
    await redacted();
    await enter();
    await money(page, ".hero-income dd", 12000);
    await money(page, ".hero-balance dd", 10575.9);
    await go(page, "账目", true);
    assert.match(await page.locator(".ledger-day-heading").first().innerText(), /12,000/);
    await transactionAction(page, "薪资到账");
    await page.locator("#tx-amount").fill("11234.56");
    await hide();
    await button("解锁后继续编辑").waitFor();
    await redacted();
    assert.equal(await page.locator("#tx-amount").count(), 0);
    await button("解锁后继续编辑").click();
    await enter();
    assert.equal(await page.locator("#tx-amount").inputValue(), "11234.56", "an interrupted draft survives re-locking");
    await button("关闭弹窗").click();
    const search = page.getByLabel("搜索商户、金额或备注", { exact: true });
    await search.fill("薪资到账");
    await button("隐藏收入").click();
    assert.equal(await search.inputValue(), "");
    await redacted();
    for (const word of ["薪资到账", "12000", "保密备注"]) {
      await search.fill(word);
      await button("全部月份").click();
      assert.equal(await page.locator(".transaction-entry").count(), 0);
    }
    await search.fill("街角咖啡");
    assert.equal(await page.locator(".transaction-entry").count(), 3);
    await button("清空搜索").click();
    const downloads = [];
    page.on("download", file => downloads.push(file));
    await page.locator(".transaction-list-more > summary").click();
    await button("导出本月").click();
    await prompt.getByRole("button", { name: "取消" }).click();
    await go(page, "复盘", true);
    await redacted();
    assert.deepEqual(await page.locator(".review-bill-balance span").allTextContents(), ["••••••", "••••••"]);
    assert.equal(await page.locator(".review-income-values").count(), 0);
    const trend = page.locator(".review-trend");
    const readout = trend.locator(".review-day-readout");
    assert.match(await readout.innerText(), /58\.80/);
    await readout.click();
    await redacted();
    assert.equal(await trend.locator(".transaction-entry").count(), 3);
    await trend.screenshot({ path: path.join(ARTIFACTS, "review-daily-390.png"), animations: "disabled" });
    await page.setViewportSize({ width: 320, height: 740 });
    await noOverflow(page, "locked daily trend at 320px");
    await button("查看收入").click();
    await noOverflow(page, "PIN at 320px");
    await enter();
    await money(page, ".review-bill:first-child .review-bill-balance span", 10575.9);
    // Simulate resuming after the deadline before a delayed timer has fired.
    await page.clock.setFixedTime(new Date("2026-10-22T04:31:01Z"));
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await redacted();
    await openCapture(page, true);
    await page.getByRole("tab", { name: "导入账单", exact: true }).click();
    await page.getByLabel("选择 CSV 账单文件", { exact: true }).setInputFiles({
      name: "mixed.csv", mimeType: "text/csv",
      buffer: Buffer.from("日期,类型,金额,商户,分类,备注,交易编号\n2026-10-22 12:15,收入,12000.00,薪资到账,其他,保密备注,mixed-1\n2026-10-20 15:30,支出,38.55,测试店,其他,,mixed-2\n"),
    });
    await button("解锁后核对含收入的账单").waitFor();
    await redacted();
    await go(page, "设置", true);
    for (const name of ["导出完整备份", "导出全部 CSV"]) {
      await button(name).click();
      await prompt.getByRole("button", { name: "取消" }).click();
    }
    assert.equal(downloads.length, 0);
    await button("查看收入").click();
    await enter();
    const download = page.waitForEvent("download");
    await button("导出全部 CSV").click();
    assert.match(await readFile(await (await download).path(), "utf8"), /薪资到账/);
    await button("更改密码").click();
    await page.keyboard.type("563927");
    await prompt.getByText("输入新的 6 位数字密码").waitFor();
    await enter("938721938721");
    await redacted();
    await button("关闭隐私锁").click();
    await page.keyboard.type("563927");
    await prompt.getByText("密码错误，请重试。").waitFor();
    await enter("938721");
    await go(page, "总览", true);
    await money(page, ".hero-income dd", 12000);
    assert.deepEqual(await data(page), before);
    assert.deepEqual(errors, []);
    passed("income lock redacts balances, searches, previews and interrupted edits, protects exports and preserves the ledger");
  } finally {
    await context.close();
  }
}

async function dailyWorkflow(browser) {
  const { page, context, errors } = await fixture(browser, true);
  try {
    const entries = dailyEntries();
    await page.evaluate(({key, entries}) => localStorage.setItem(key, JSON.stringify({
      version: 1, transactions: entries, billCheckedMonths: [], budgetCents: 450000,
    })), {key: KEY, entries});
    await page.reload({ waitUntil: "networkidle" });
    const capture = async label => {
      await noOverflow(page, label);
      await page.screenshot({ path: path.join(ARTIFACTS, label + ".png"), animations: "disabled" });
    };
    const button = name => page.getByRole("button", { name, exact: true });
    assert.match(await page.locator(".hero-change").innerText(), /较上月同期\s*少花\s*¥352\.90/);
    assert.equal(await page.locator(".hero-balance dd").innerText(), "¥10,575.90");
    await capture("overview-390");
    await page.setViewportSize({ width: 1440, height: 950 });
    await capture("overview-1440");
    await page.setViewportSize({ width: 320, height: 740 });
    await capture("overview-320");
    await button("上个月").click();
    await noOverflow(page, "320px month controls");
    await button("回到本月").click();
    assert.equal(await page.locator("#month").inputValue(), "2026-10");
    await page.setViewportSize({ width: 390, height: 844 });
    await button("查看本月收入明细").click();
    assert.equal(await page.locator(".transaction-entry").count(), 1);
    await button("清除筛选").click();
    await capture("ledger-390");
    const search = page.getByLabel("搜索商户、金额或备注", {exact:true});
    await search.fill("街角咖啡");
    const summary = page.locator(".ledger-summary");
    assert.match(await summary.innerText(), /40\.00/);
    await button("全部月份").click();
    assert.match(await summary.innerText(), /55\.00/);
    assert.equal(await page.locator(".transaction-entry").count(), 3);
    await capture("search-390");
    await search.fill("68.50");
    assert.equal(await page.locator(".transaction-entry").count(), 1);
    await button("清空搜索").click();
    assert.equal(await page.locator(".transaction-entry").count(), 18);
    await go(page, "总览", true);
    await button("查看复盘").click();
    await capture("review-390");
    await button("本月节省在哪？").click();
    const periods = page.locator(".review-periods button");
    assert.equal(await periods.count(), 2);
    await periods.nth(1).click();
    const receipts = page.locator(".review-periods + .transaction-list");
    assert.match(await receipts.innerText(), /出差住宿/);
    assert.doesNotMatch(await receipts.innerText(), /酒店/, "exclude receipts after the comparison cutoff");
    await periods.first().click();
    assert.match(await receipts.innerText(), /房间收纳/);
    await go(page, "设置", true);
    await capture("settings-390");
    await button("记一笔").click();
    const editor = page.getByRole("dialog");
    await editor.getByLabel("金额（元）").fill("15.90");
    await editor.getByRole("button", {name:"街角咖啡"}).click();
    assert.equal(await editor.getByLabel("二级分类（可选）").inputValue(), "咖啡奶茶");
    assert.equal(await editor.getByLabel("金额（元）").inputValue(), "15.90");
    await capture("entry-390");
    await button("取消").click();
    assert.equal((await data(page)).transactions.length, entries.length);
    await page.setViewportSize({ width: 320, height: 740 });
    await page.evaluate(key => {
      const ledger = JSON.parse(localStorage.getItem(key));
      ledger.transactions.find(entry => entry.kind === "income").amountCents = 1_000_000_000_000;
      ledger.transactions[0].amountCents = 99_999_999_999;
      localStorage.setItem(key, JSON.stringify(ledger));
    }, KEY);
    await page.reload({ waitUntil: "networkidle" });
    await noOverflow(page, "320px large ledger balances");
    const amounts = page.locator(".hero-amount, .hero-bottom dd");
    assert.equal(await amounts.count(), 3);
    assert(await amounts.evaluateAll(nodes => nodes.every(node => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return range.getClientRects().length === 1;
    })), "Keep large net spending, income and balance on one line each.");
    assert.deepEqual(errors, []);
    passed("daily views link to income and review, search across months and reuse a merchant without posting");
  } finally {
    await context.close();
  }
}

async function transferPurposeAndDonationWorkflow(browser) {
  const { page, context, errors } = await fixture(browser, true);
  try {
    const legacy = {
      id: "legacy-bank-transfer", kind: "transfer", amountCents: 2300,
      date: "2026-10-20T12:30", merchant: "旧转账记录", source: "manual",
      category: "其他", subcategory: "旧转账归类", note: "旧备注",
    };
    await page.evaluate(({ key, legacy }) => {
      localStorage.setItem(key, JSON.stringify({ version: 1, budgetCents: 0, billCheckedMonths: [], transactions: [legacy] }));
    }, { key: KEY, legacy });
    await page.reload({ waitUntil: "networkidle" });

    const transfers = [
      { merchant: "项目经费到账", amount: "600", date: "2026-10-10T10:00", purpose: "代收代付", direction: "in", directionLabel: "代收", note: "报销批次 MT-02" },
      { merchant: "项目垫付材料", amount: "300", date: "2026-10-11T10:00", purpose: "代收代付", direction: "out", directionLabel: "代付" },
      { merchant: "钱包充值", amount: "150", date: "2026-10-19T10:00", purpose: "本人账户划转", direction: "out", directionLabel: "转出" },
      { merchant: "转入储蓄", amount: "800", date: "2026-10-02T10:00", purpose: "储蓄与投资", direction: "out", directionLabel: "存入" },
      { merchant: "收回投资本金", amount: "800", date: "2026-10-21T10:00", purpose: "储蓄与投资", direction: "in", directionLabel: "转回" },
    ];
    for (const transfer of transfers) await addManual(page, { ...transfer, kind: "transfer" });
    await addManual(page, { merchant: "充值后实际消费", amount: "38.50" });
    await addManual(page, { kind: "income", merchant: "理财利息到账", amount: "4.25", subcategory: "其他收入" });
    await addManual(page, { merchant: "公益机构捐款", amount: "12.34", category: "其他", subcategory: "公益捐款" });
    await countIs(page, 9);

    const { transactions } = await data(page);
    for (const transfer of transfers) {
      const item = transactions.find(t => t.merchant === transfer.merchant);
      assert.equal(item.kind, "transfer");
      assert.equal(item.subcategory, `${transfer.purpose} · ${transfer.directionLabel}`);
      assert.equal(item.note, transfer.note || "");
    }
    assert.equal(transactions.find(t => t.merchant === "理财利息到账").subcategory, "其他收入");
    const donation = transactions.find(t => t.merchant === "公益机构捐款");
    assert.deepEqual({ kind: donation.kind, category: donation.category, subcategory: donation.subcategory },
      { kind: "expense", category: "其他", subcategory: "公益捐款" });
    await money(page, ".hero-amount", 50.84);
    await money(page, ".hero-income dd", 4.25);

    await go(page, "复盘", true);
    await money(page, ".review-bill:not(.review-bill--annual) .review-bill-amount", 50.84);
    await money(page, ".review-bill--annual .review-bill-amount", 50.84);
    await money(page, ".review-bill--annual .review-bill-balance", -46.59);
    const details = page.getByRole("region", { name: "分类明细", exact: true });
    await details.getByRole("button", { name: "其他", exact: true }).click();
    const donationDetail = details.locator(".review-detail").filter({ has: page.getByRole("button", { name: "公益捐款", exact: true }) });
    assert.match(await donationDetail.innerText(), /¥12[.]34/);

    await go(page, "账目", true);
    const search = page.getByLabel("搜索商户、金额或备注", { exact: true });
    for (const [query, expected] of [["代收代付", 2], ["储蓄与投资", 2], ["转回", 1], ["报销批次 MT-02", 1], ["旧转账归类", 1], ["公益捐款", 1]]) {
      await search.fill(query);
      assert.equal(await page.locator(".transaction-entry").count(), expected, query);
    }
    await search.clear();
    const edited = transfers[0];
    await transactionAction(page, edited.merchant);
    const modal = page.getByRole("dialog");
    assert.equal(await modal.getByLabel("转账用途", { exact: true }).inputValue(), edited.purpose);
    assert.equal(await modal.getByLabel("资金方向", { exact: true }).inputValue(), edited.direction);
    await noOverflow(page, "390px transfer-purpose editor");
    await modal.getByRole("button", { name: "取消", exact: true }).click();

    await transactionAction(page, legacy.merchant);
    assert.equal(await modal.getByLabel("转账用途", { exact: true }).inputValue(), "");
    await expandDetails(modal, "更多信息");
    await modal.getByLabel("备注（可选）", { exact: true }).fill("补充旧转账备注");
    await modal.getByRole("button", { name: "确认保存", exact: true }).click();
    await modal.waitFor({ state: "detached" });
    assert.deepEqual((await data(page)).transactions.find(t => t.id === legacy.id), { ...legacy, note: "补充旧转账备注" });
    passed("company funds, wallet top-up and savings principal are organized without affecting income or spending, and donations count as expenses");

    await go(page, "设置", true);
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "导出完整备份", exact: true }).click();
    const downloaded = await downloadPromise;
    const backupText = await readFile(await downloaded.path(), "utf8");
    const backup = JSON.parse(backupText);
    assert.deepEqual(backup.transactions, (await data(page)).transactions);
    await addManual(page, { merchant: "恢复前的测试记录", amount: "2.34" });
    await countIs(page, 10);
    page.once("dialog", dialog => dialog.accept());
    await page.getByLabel("选择 JSON 备份文件", { exact: true }).setInputFiles({
      name: "transfer-backup.json", mimeType: "application/json", buffer: Buffer.from(backupText),
    });
    await countIs(page, 9);
    assert.deepEqual(await data(page), backup);
    assert.deepEqual(errors, []);
    passed("editing an older transfer and restoring a backup preserve both legacy and new transfer metadata");
  } finally {
    await context.close();
  }
}

async function visualReviewWorkflow(browser) {
  const { page, context, errors } = await fixture(browser, true);
  try {
    await page.evaluate(key => {
      const base = { kind: "expense", category: "食品酒水", source: "manual", note: "" };
      localStorage.setItem(key, JSON.stringify({
        version: 1, budgetCents: 0, billCheckedMonths: [], transactions: [
          { ...base, id: "oct-food", date: "2026-10-05T12:30", merchant: "本月外卖明细", amountCents: 120000, subcategory: "外卖" },
          { ...base, id: "oct-refund", date: "2026-10-16T12:30", merchant: "本月外卖退款", amountCents: 70000, kind: "refund", subcategory: "外卖" },
          { ...base, id: "oct-housing", date: "2026-10-01T12:30", merchant: "本月房租明细", amountCents: 100000, category: "居住与家用" },
          { ...base, id: "oct-transit", date: "2026-10-12T12:30", merchant: "本月交通明细", amountCents: 8000, category: "交通出行" },
          { ...base, id: "oct-income", date: "2026-10-15T12:30", merchant: "本月工资", amountCents: 260000, kind: "income", category: "其他", subcategory: "工资" },
          { ...base, id: "oct-future", date: "2026-10-28T12:30", merchant: "月内未来预记", amountCents: 999900 },
          { ...base, id: "oct-future-income", date: "2026-10-29T12:30", merchant: "未到日期工资", amountCents: 400000, kind: "income", category: "其他", subcategory: "工资" },
          { ...base, id: "sep-food", date: "2026-09-05T12:30", merchant: "上月同期外卖", amountCents: 30000, subcategory: "外卖" },
          { ...base, id: "sep-late", date: "2026-09-27T12:30", merchant: "上月月底外卖", amountCents: 80000 },
          { ...base, id: "sep-housing", date: "2026-09-01T12:30", merchant: "上月同期房租", amountCents: 100000, category: "居住与家用" },
          { ...base, id: "sep-transit", date: "2026-09-12T12:30", merchant: "上月同期交通", amountCents: 4000, category: "交通出行" },
          { ...base, id: "sep-income", date: "2026-09-15T12:30", merchant: "上月工资", amountCents: 240000, kind: "income", category: "其他", subcategory: "工资" },
          { ...base, id: "aug-food", date: "2026-08-31T12:30", merchant: "八月月底外卖", amountCents: 20000 },
          { ...base, id: "may-food", date: "2026-05-31T12:30", merchant: "五月底外卖", amountCents: 7000, subcategory: "外卖" },
          { ...base, id: "may-home", date: "2026-05-18T12:30", merchant: "五月家用明细", amountCents: 1000, category: "居住与家用" },
          { ...base, id: "apr-food", date: "2026-04-11T12:30", merchant: "四月外卖", amountCents: 8000 },
          { ...base, id: "apr-home", date: "2026-04-18T12:30", merchant: "四月家用明细", amountCents: 4000, category: "居住与家用" },
          { ...base, id: "jan-food", date: "2026-01-11T12:30", merchant: "一月趋势明细", amountCents: 45000 },
          { ...base, id: "dec-food", date: "2025-12-11T12:30", merchant: "跨年趋势明细", amountCents: 25000 },
          { ...base, id: "dec-income", date: "2025-12-15T12:30", merchant: "往年十二月工资", amountCents: 60000, kind: "income", category: "其他", subcategory: "工资" },
          { ...base, id: "prior-year-food", date: "2024-12-21T12:30", merchant: "更早一年年底外卖", amountCents: 10000 },
        ],
      }));
    }, KEY);
    await page.reload({ waitUntil: "networkidle" });
    await go(page, "复盘", true);
    const report = page.locator(".review-card");
    const bills = report.getByRole("region", { name: "月度和年度账单", exact: true });
    const monthlyBill = bills.locator(".review-bill:not(.review-bill--annual)");
    const annualBill = bills.locator(".review-bill--annual");
    await monthlyBill.getByRole("heading", { name: "10月账单", exact: true }).waitFor();
    await annualBill.getByRole("heading", { name: "2026 年度账单", exact: true }).waitFor();
    const monthlyText = (await monthlyBill.innerText()).replace(/\s+/g, " ");
    assert.match(monthlyText, /¥1,580[.]00/);
    assert.match(monthlyText, /较上月同期 多花 17[.]91% ↑/, "active October compares only through the 22nd in both months");
    assert.match(monthlyText, /结余\s*¥1,020[.]00/);
    const annualText = (await annualBill.innerText()).replace(/\s+/g, " ");
    assert.match(annualText, /¥4,570[.]00/);
    assert.match(annualText, /去年同期暂无账单/, "December entries in the prior year are outside October's year-to-date comparison");
    assert.match(annualText, /结余\s*¥430[.]00/);
    const [monthlyBox, annualBox] = await Promise.all([monthlyBill.boundingBox(), annualBill.boundingBox()]);
    assert(monthlyBox && annualBox && monthlyBox.x + monthlyBox.width <= annualBox.x + 1, "monthly and annual bills are side by side on mobile");
    const donut = report.getByRole("region", { name: "支出构成", exact: true });
    const trend = report.getByRole("region", { name: "支出趋势", exact: true });
    const details = report.getByRole("region", { name: "分类明细", exact: true });
    assert.equal(await details.locator(".review-detail").count(), 0, "details are hidden until a primary group opens");
    const income = details.locator(".review-income-details");
    assert.equal(await income.getByText("已记录收入", { exact: true }).isVisible(), false);
    await expandDetails(details, "收入与收支对比");
    assert.match((await income.innerText()).replace(/\s+/g, " "), /已记录收入\s*¥2,600[.]00.*较上月同期 \+¥200[.]00/);
    const summary = await bills.boundingBox();
    assert(summary, "monthly and annual bills are visible");
    for (const region of [donut, trend, details]) {
      const box = await region.boundingBox();
      assert(box && summary.y + summary.height < box.y, "charts and details sit below the bill summary");
    }
    const wedge = donut.locator(".review-donut-wedge[data-category='食品酒水']");
    await wedge.scrollIntoViewIfNeeded();
    const restTransform = await wedge.evaluate(element => element.style.transform);
    const point = await wedge.evaluate(element => {
      const bounds = element.getBoundingClientRect();
      for (let y = Math.ceil(bounds.top); y < bounds.bottom; y += 4) {
        for (let x = Math.ceil(bounds.left); x < bounds.right; x += 4) {
          const target = document.elementFromPoint(x, y);
          if (target === element || (target && element.contains(target))) return { x, y };
        }
      }
      throw new Error("the food wedge has no visible tap target");
    });
    await page.touchscreen.tap(point.x, point.y);
    assert.equal(await wedge.getAttribute("aria-pressed"), "true");
    assert.notEqual(await wedge.evaluate(element => element.style.transform), restTransform, "tapping the wedge translates the selected slice");
    assert.match(await donut.innerText(), /¥1,200[.]00/, "composition uses gross spending before the ¥700 refund");
    await details.getByText("本月外卖明细", { exact: true }).waitFor();
    assert.equal(await details.getByText("本月房租明细", { exact: true }).count(), 0);
    assert.doesNotMatch(await details.innerText(), /9 月 1–30 日/, "active month detail must not compare against all of September");
    assert.equal(await trend.getByRole("combobox", { name: "趋势分类", exact: true }).inputValue(), "食品酒水");
    const plot = trend.getByRole("slider", { name: "每日净支出" });
    assert.equal(await trend.getByRole("button", { name: "按日", exact: true }).getAttribute("aria-pressed"), "true");
    assert.equal(await plot.getAttribute("aria-valuemax"), "22");
    assert.equal(await plot.getAttribute("aria-valuenow"), "16");
    assert.match(await plot.getAttribute("aria-valuetext"), /[-−]¥700[.]00/);
    const readout = trend.locator(".review-day-readout");
    await readout.click();
    const receipts = trend.locator(".review-day-receipts");
    await receipts.getByText("本月外卖退款", { exact: true }).waitFor();
    await plot.press("ArrowLeft");
    assert.equal(await plot.getAttribute("aria-valuenow"), "15");
    assert.equal(await readout.isDisabled(), true, "income-only day has no expenses");
    await plot.press("Home");
    assert.equal(await readout.isDisabled(), true, "housing is excluded by the food filter");
    await plot.press("End");
    assert.equal(await plot.getAttribute("aria-valuenow"), "22");
    await plot.scrollIntoViewIfNeeded();
    const box = await plot.boundingBox();
    const xFor = day => box.x + box.width * (56 + (day - 1) * 322 / 21) / 400;
    const y = box.y + box.height / 2;
    await page.touchscreen.tap(xFor(5), y);
    assert.equal(await plot.getAttribute("aria-valuenow"), "5");
    assert.match(await readout.innerText(), /1,200[.]00/);
    await page.mouse.move(xFor(5), y);
    await page.mouse.down();
    await page.mouse.move(xFor(16), y, { steps: 5 });
    await page.mouse.up();
    assert.equal(await plot.getAttribute("aria-valuenow"), "16");
    await trend.getByRole("button", { name: "按月", exact: true }).click();
    assert.equal(await trend.locator(".review-trend-point[data-month='2026-10']").getAttribute("data-amount-cents"), "50000", "trend uses net spending and excludes future receipts");
    assert.equal(await trend.getByLabel("起始月份", { exact: true }).isVisible(), false);
    await trend.getByRole("button", { name: "筛选", exact: true }).click();
    await trend.getByLabel("起始月份", { exact: true }).fill("2025-12");
    await trend.getByLabel("结束月份", { exact: true }).fill("2026-10");
    await trend.getByRole("button", { name: "应用区间", exact: true }).click();
    assert.equal(await trend.locator(".review-trend-point[data-month='2025-12']").getAttribute("data-amount-cents"), "25000");
    const january = trend.locator(".review-trend-point[data-month='2026-01']");
    assert.equal(await january.getAttribute("data-amount-cents"), "45000");
    await january.press("Enter");
    await trend.getByRole("button", { name: "查看该月复盘", exact: true }).waitFor();
    assert.equal(await page.locator("#month").inputValue(), "2026-10", "inspecting a point keeps the selected review month");
    await donut.getByRole("button", { name: "查看食品酒水", exact: true }).click();
    assert.equal(await wedge.getAttribute("aria-pressed"), "false");
    assert.equal(await wedge.evaluate(element => element.style.transform), restTransform);
    assert.equal(await trend.getByRole("combobox", { name: "趋势分类", exact: true }).inputValue(), "");
    assert.equal(await trend.locator(".review-trend-point[data-month='2026-10']").getAttribute("data-amount-cents"), "158000", "clearing selection restores the full trend");

    const reviewUrl = page.url();
    await bills.getByRole("button", { name: "本月多花在哪？", exact: true }).click();
    assert.equal(page.url(), reviewUrl);
    assert.equal(await page.locator("#month").inputValue(), "2026-10");
    await details.getByRole("heading", { name: "分类明细", exact: true }).waitFor();
    assert(await details.evaluate(element => document.activeElement === element), "the details action moves focus to the category section");
    const mainRows = details.locator(".review-spend-entry:not(.review-detail) > .review-spend-heading > button");
    assert.deepEqual((await mainRows.allTextContents()).map(label => label.trim()), ["食品酒水", "交通出行", "居住与家用"]);
    assert.equal(await mainRows.first().getAttribute("aria-expanded"), "true");
    await details.getByText("本月外卖明细", { exact: true }).waitFor();

    await page.locator("#month").fill("2026-09");
    const archivedBill = (await monthlyBill.innerText()).replace(/\s+/g, " ");
    assert.match(archivedBill, /¥2,140[.]00/);
    assert.match(archivedBill, /较上月 多花 970% ↑/, "a completed month compares both full months including late transactions");
    assert.match(archivedBill, /结余\s*¥260[.]00/);
    const archivedFood = details.locator(".review-spend-entry").filter({ has: page.getByRole("button", { name: "食品酒水", exact: true }) });
    assert.match((await archivedFood.innerText()).replace(/\s+/g, " "), /较上月 \+¥900[.]00/);
    await archivedFood.getByRole("button", { name: "食品酒水", exact: true }).click();
    await archivedFood.getByText(/2026 年 8 月 1–31 日.*1 笔支出/).waitFor();

    await page.locator("#month").fill("2026-05");
    assert.match((await monthlyBill.innerText()).replace(/\s+/g, " "), /较上月 少花 33[.]33% ↓/);
    await bills.getByRole("button", { name: "本月节省在哪？", exact: true }).click();
    assert.deepEqual((await mainRows.allTextContents()).map(label => label.trim()), ["居住与家用", "食品酒水"]);
    assert.equal(await mainRows.first().getAttribute("aria-expanded"), "true");
    await details.getByText("五月家用明细", { exact: true }).waitFor();

    await page.locator("#month").fill("2026-04");
    const withoutPrior = await monthlyBill.innerText();
    assert.match(withoutPrior, /¥120[.]00/);
    assert.match(withoutPrior, /上月暂无账单/);
    assert.doesNotMatch(withoutPrior, /(?:多花|少花|%)/, "no prior ledger period does not invent a comparison");
    await bills.getByRole("button", { name: "查看本月明细", exact: true }).waitFor();

    await page.locator("#month").fill("2025-06");
    await annualBill.getByRole("heading", { name: "2025 年度账单", exact: true }).waitFor();
    const archivedYear = (await annualBill.innerText()).replace(/\s+/g, " ");
    assert.match(archivedYear, /¥250[.]00/);
    assert.match(archivedYear, /多花 150% ↑/, "an archived year compares both full years even when an earlier month is selected");
    assert.match(archivedYear, /结余\s*¥350[.]00/);
    assert.deepEqual(errors, []);
    await noOverflow(page, "390px visual monthly review");
    await page.setViewportSize({ width: 320, height: 740 });
    await noOverflow(page, "320px visual monthly review");
    passed("mobile bill comparisons use same-date active periods and full historical periods, and movement actions open real category receipts");
  } finally {
    await context.close();
  }
}

async function reviewNavigationWorkflow(browser) {
  const { page, context, errors } = await fixture(browser, true);
  try {
    await page.clock.setFixedTime(new Date("2026-11-22T04:30:00Z"));
    await page.evaluate(key => {
      const base = { kind: "expense", date: "2026-10-22T12:30", source: "manual", note: "" };
      localStorage.setItem(key, JSON.stringify({
        version: 1, budgetCents: 0, billCheckedMonths: [], transactions: [
          { ...base, id: "housing-review", category: "居住与家用", merchant: "房租复盘样例", amountCents: 800000 },
          { ...base, id: "food-review", category: "食品酒水", merchant: "午餐复盘样例", amountCents: 100000 },
          { ...base, id: "pending-review", category: "待分类", merchant: "待分类复盘样例", amountCents: 300000 },
          { ...base, id: "now-review", date: "2026-11-21T12:30", category: "食品酒水", merchant: "本月午饭", amountCents: 40000 },
          { ...base, id: "now-pending", date: "2026-11-21T13:30", category: "待分类", merchant: "本月待分类", amountCents: 10000 },
          { ...base, id: "future-review", date: "2026-11-28T12:30", category: "交通出行", merchant: "未到日期交通", amountCents: 1000000 },
          { ...base, id: "future-pending", date: "2026-11-28T13:30", category: "待分类", merchant: "未到日期待分类", amountCents: 300000 },
        ],
      }));
    }, KEY);
    await page.reload({ waitUntil: "networkidle" });
    const nav = page.locator(".mobile-nav");
    assert.deepEqual((await nav.getByRole("button").allTextContents()).map(label => label.trim()), ["总览", "账目", "复盘", "设置"]);
    await page.getByRole("heading", { level: 1, name: "总览", exact: true }).waitFor();
    await page.getByRole("button", { name: "记一笔", exact: true }).waitFor();
    assert.equal(await page.locator("button.review-summary").count(), 0, "the overview gives the Review page a single navigation entry");
    await page.locator("#month").fill("2026-11");
    await money(page, ".hero-amount", 13500);
    await go(page, "复盘", true);
    await page.getByRole("heading", { level: 1, name: "复盘", exact: true }).waitFor();
    const currentReport = page.locator(".review-card");
    await currentReport.waitFor();
    await money(page, ".review-bill:not(.review-bill--annual) .review-bill-amount", 500);
    assert.equal(await currentReport.getByRole("button", { name: "交通出行", exact: true }).count(), 0);
    await go(page, "总览", true);
    await page.locator("#month").fill("2026-10");
    await money(page, ".hero-amount", 12000);
    await go(page, "复盘", true);
    await page.locator(".review-card").waitFor();
    assert.equal(await page.locator("#month").inputValue(), "2026-10");
    await money(page, ".review-bill:not(.review-bill--annual) .review-bill-amount", 12000);
    await page.getByRole("button", { name: "记一笔", exact: true }).waitFor();
    await noOverflow(page, "390px independent monthly review");

    await page.locator("#month").fill("2026-09");
    await go(page, "总览", true);
    assert.equal(await page.locator("#month").inputValue(), "2026-09");
    await go(page, "复盘", true);
    assert.equal(await page.locator("#month").inputValue(), "2026-09");
    await page.locator(".review-card").waitFor();

    await go(page, "账目", true);
    await page.getByRole("heading", { level: 1, name: "账目", exact: true }).waitFor();
    await page.getByRole("button", { name: "导入与补录", exact: true }).click();
    for (const name of ["粘贴银行短信", "截图记账", "导入账单"]) {
      await page.getByRole("tab", { name, exact: true }).waitFor();
    }
    await page.getByRole("button", { name: "返回账目", exact: true }).click();
    await page.getByRole("button", { name: "导入与补录", exact: true }).waitFor();
    assert.equal(await page.locator("#month").inputValue(), "2026-09");
    assert.deepEqual(errors, []);
    passed("390px four-tab navigation shares the selected review month and keeps manual entry and imports reachable");
  } finally {
    await context.close();
  }
}

async function fullWorkflow(browser) {
  const { page, context, errors } = await fixture(browser);
  try {
    assert.equal((await data(page)).transactions.length, 0);
    await money(page, ".hero-amount", 0);
    await noOverflow(page, "desktop initial dashboard");
    passed("desktop initial empty state without fake transactions");

    await addManual(page);
    await countIs(page, 1);
    const original = (await data(page)).transactions[0];
    await addManual(page, {
      kind: "refund",
      amount: "8.50",
      merchant: "测试餐厅退款",
      date: "2026-10-22T13:00",
      linkedTransactionId: original.id,
    });
    await addManual(page, {
      kind: "transfer",
      amount: "100",
      merchant: "测试信用卡还款",
      category: "其他",
      date: "2026-10-22T13:10",
    });
    await countIs(page, 3);
    await money(page, ".hero-amount", 30);
    assert.equal(
      (await data(page)).transactions.find((t) => t.kind === "refund")
        .linkedTransactionId,
      original.id,
    );
    passed(
      "manual expense, linked refund, and repayment produce net spending 30.00",
    );

    await page.getByRole("button", { name: "设置预算", exact: true }).click();
    await page.getByLabel("每月计划花费（元）").fill("1000");
    await page.getByRole("button", { name: "保存预算", exact: true }).click();
    await page.waitForFunction(
      (key) => JSON.parse(localStorage.getItem(key)).budgetCents === 100000,
      KEY,
    );
    assert.match(await page.locator(".budget-note").textContent(), /970\.00/);
    await page.reload({ waitUntil: "networkidle" });
    await countIs(page, 3);
    await money(page, ".hero-amount", 30);
    passed("budget remaining amount and reload persistence");

    await openCapture(page);
    const sms =
      "【测试银行】您尾号1234的账户于2026年10月22日13:30在测试咖啡店消费人民币19.90元，余额999.99元。";
    await page.getByLabel("银行消费短信", { exact: true }).fill(sms);
    await page.getByRole("button", { name: "识别短信", exact: true }).click();
    await page.locator(".preview-card").waitFor();
    assert.match(
      await page.locator(".preview-card-header").textContent(),
      /19\.90/,
    );
    assert.doesNotMatch(
      await page.locator(".preview-card-header").textContent(),
      /999\.99/,
    );
    assert.equal(
      (await data(page)).transactions.length,
      3,
      "parsing alone must not write",
    );
    await page
      .getByRole("button", { name: "确认保存 1 笔", exact: true })
      .click();
    await countIs(page, 4);
    await page.getByLabel("银行消费短信", { exact: true }).fill(sms);
    await page.getByRole("button", { name: "识别短信", exact: true }).click();
    await page.locator(".preview-card").waitFor();
    assert.equal(
      await page.locator('.preview-card input[type="checkbox"]').isChecked(),
      false,
    );
    assert.match(await page.locator(".preview-card").textContent(), /疑似重复/);
    assert.equal(
      await page
        .getByRole("button", { name: "确认保存 0 笔", exact: true })
        .isDisabled(),
      true,
    );
    await page
      .getByRole("button", { name: "清空本次导入", exact: true })
      .click();
    passed(
      "SMS extracts transaction amount, requires confirmation, and warns on duplicate",
    );

    const csv =
      "\uFEFF日期,类型,金额,商户,分类,备注,交易编号\r\n2026-10-22 15:30,支出,88.80,测试超市,购物,家庭日用品,smoke-001\r\n";
    await page.getByRole("tab", { name: "导入账单", exact: true }).click();
    const upload = {
      name: "smoke.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(csv),
    };
    await page
      .getByLabel("选择 CSV 账单文件", { exact: true })
      .setInputFiles(upload);
    await page.locator(".preview-card").waitFor();
    assert.match(
      await page.locator(".preview-card-header").textContent(),
      /88\.80/,
    );
    await page
      .getByRole("button", { name: "确认保存 1 笔", exact: true })
      .click();
    await countIs(page, 5);
    await page
      .getByLabel("选择 CSV 账单文件", { exact: true })
      .setInputFiles(upload);
    await page
      .getByText("已跳过 1 条具有相同来源交易编号的记录。", { exact: true })
      .waitFor();
    assert.equal(await page.locator(".preview-card").count(), 0);
    await countIs(page, 5);
    passed("CSV confirmation and stable-ID repeat-import protection");

    await go(page, "设置");
    const downloadPromise = page.waitForEvent("download");
    await page
      .getByRole("button", { name: "导出完整备份", exact: true })
      .click();
    const backup = await downloadPromise;
    const backupText = await readFile(await backup.path(), "utf8");
    const parsedBackup = JSON.parse(backupText);
    assert.equal(parsedBackup.transactions.length, 5);
    assert.equal(parsedBackup.budgetCents, 100000);
    await page
      .getByLabel("选择 JSON 备份文件", { exact: true })
      .setInputFiles({
        name: "broken.json",
        mimeType: "application/json",
        buffer: Buffer.from("{broken"),
      });
    await page.getByText(/无法读取 JSON 备份/).waitFor();
    assert.deepEqual(
      (await data(page)).transactions,
      parsedBackup.transactions,
    );
    passed(
      "downloaded complete JSON backup and invalid restore preserves original data",
    );

    await addManual(page, {
      amount: "12.34",
      merchant: "恢复前临时记录",
      date: "2026-10-22T16:45",
    });
    await countIs(page, 6);
    page.once("dialog", (dialog) => dialog.accept());
    await page
      .getByLabel("选择 JSON 备份文件", { exact: true })
      .setInputFiles({
        name: "backup.json",
        mimeType: "application/json",
        buffer: Buffer.from(backupText),
      });
    await countIs(page, 5);
    assert.deepEqual(await data(page), parsedBackup);
    passed(
      "confirmed backup restore round-trip preserves records, budget and refund link",
    );

    await go(page, "账目");
    page.once("dialog", (dialog) => dialog.dismiss());
    await transactionAction(page, "测试咖啡店", "删除");
    await countIs(page, 5);
    page.once("dialog", (dialog) => dialog.accept());
    await transactionAction(page, "测试咖啡店", "删除");
    await countIs(page, 4);
    await noOverflow(page, "desktop populated transactions");
    passed(
      "deletion requires confirmation and canceled deletion preserves record",
    );

    const exportMonth = page.getByRole("button", { name: "导出本月", exact: true });
    assert.equal(await exportMonth.isVisible(), false);
    await page.locator(".transaction-list-more > summary").click();
    const csvDownload = page.waitForEvent("download");
    await exportMonth.click();
    const monthlyExport = await csvDownload;
    assert.match(await readFile(await monthlyExport.path(), "utf8"), /测试超市/);
    passed("the ledger keeps monthly CSV export under 更多操作");

    await go(page, "总览");
    await page.screenshot({
      path: path.join(ARTIFACTS, "desktop-dashboard.png"),
      fullPage: true,
      animations: "disabled",
    });
    const registration = await page.evaluate(async () => {
      const worker = await navigator.serviceWorker.ready;
      return {
        scope: new URL(worker.scope).pathname,
        script: new URL(worker.active.scriptURL).pathname,
      };
    });
    assert.equal(registration.scope, BASE_PATH, "service worker scope must match hosting prefix");
    assert.equal(registration.script, `${BASE_PATH}sw.js`, "service worker script must remain under hosting prefix");
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForFunction(() =>
      Boolean(navigator.serviceWorker.controller),
    );
    await context.setOffline(true);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByRole("heading", { level: 1 }).waitFor();
    assert.equal(await page.evaluate(() => location.pathname), BASE_PATH, "offline reload must preserve hosting prefix");
    await countIs(page, 4);
    await addManual(page, {
      amount: "6.50",
      merchant: "离线早餐",
      date: "2026-10-22T17:30",
    });
    await countIs(page, 5);
    await page.reload({ waitUntil: "domcontentloaded" });
    await countIs(page, 5);
    assert(
      (await data(page)).transactions.some((t) => t.merchant === "离线早餐"),
    );
    await context.setOffline(false);
    passed(
      "production service worker supports offline reload, editing and persistence",
    );
    assert.deepEqual(errors, [], "browser must not throw uncaught page errors");
  } finally {
    await context.close();
  }
}

async function mobileWorkflow(browser) {
  const { page, context, errors } = await fixture(browser, true);
  try {
    await noOverflow(page, "mobile initial dashboard");
    await page.screenshot({
      path: path.join(ARTIFACTS, "mobile-dashboard.png"),
      fullPage: true,
      animations: "disabled",
    });
    for (const label of ["复盘", "账目", "设置", "总览"]) {
      await go(page, label, true);
      await noOverflow(page, `mobile ${label}`);
    }
    await addManual(page, { merchant: "手机端午餐" });
    await countIs(page, 1);
    await money(page, ".hero-amount", 38.5);
    await go(page, "账目", true);
    await noOverflow(page, "mobile populated transactions");
    const entry = transactionEntry(page, "手机端午餐");
    const edit = entry.getByRole("button", { name: "编辑手机端午餐", exact: true });
    assert.equal(await edit.isVisible(), false, "the row starts with its actions collapsed");
    await entry.locator("summary.transaction-row").click();
    assert.equal(await edit.isVisible(), true);
    await page.screenshot({
      path: path.join(ARTIFACTS, "mobile-transactions.png"),
      fullPage: true,
      animations: "disabled",
    });
    assert.deepEqual(errors, []);
    passed(
      "390px mobile navigation, manual entry, visible edit controls and no overflow",
    );
  } finally {
    await context.close();
  }
}

async function mobileTransactionEditorWorkflow(browser) {
  const { page, context, errors } = await fixture(browser, true);
  try {
    const initial = {
      id: "pending-mobile-editor", kind: "expense", date: "2026-10-22T12:30",
      merchant: "手机待分类消费", amountCents: 3850, category: "待分类", source: "manual", note: "",
    };
    await page.evaluate(({ key, initial }) => localStorage.setItem(key, JSON.stringify({
      version: 1, budgetCents: 0, billCheckedMonths: [], transactions: [initial],
    })), { key: KEY, initial });
    await page.reload({ waitUntil: "networkidle" });
    await go(page, "账目", true);
    await transactionAction(page, initial.merchant);
    const editor = page.getByRole("dialog");
    const date = editor.getByLabel("发生时间", { exact: true });
    const merchant = editor.getByLabel("商户 / 对方", { exact: true });
    const category = editor.getByRole("combobox", { name: "一级分类", exact: true });
    const subcategory = editor.getByRole("combobox", { name: "二级分类（可选）", exact: true });
    const custom = editor.getByLabel("自定义二级分类", { exact: true });
    const save = editor.getByRole("button", { name: "确认保存", exact: true });
    await expandDetails(editor, "更多信息");
    assert.equal(await date.getAttribute("type"), "datetime-local");
    assert.equal(await editor.locator("input[list]").count(), 0, "the editor must use a native select for predefined subcategories");
    assert.equal(await category.inputValue(), "待分类");
    assert.equal(await subcategory.count(), 0, "no secondary selector is shown before choosing a primary category");
    await category.selectOption("食品酒水");
    assert.equal(await subcategory.isEnabled(), true);
    assert.deepEqual(await subcategory.locator("option").allTextContents(), [
      "未细分", "买菜食材", "食品采购", "堂食聚餐", "外卖", "咖啡奶茶", "零食饮料", "酒水", "烟酒副食", "自定义…",
    ]);
    for (const [width, height] of [[430, 932], [390, 844], [320, 740]]) {
      await page.setViewportSize({ width, height });
      const datePadding = await date.evaluate(input => {
        const style = getComputedStyle(input);
        return [style.paddingInlineStart, style.paddingInlineEnd];
      });
      assert.deepEqual(datePadding, ["0px", "0px"], "iOS can add native date padding outside its declared width");
      const dateFrame = await editor.locator(".transaction-date-control").boundingBox();
      const dateBox = await date.boundingBox();
      const merchantBox = await merchant.boundingBox();
      const categoryBox = await category.boundingBox();
      assert(dateFrame && dateBox && merchantBox && categoryBox, `${width}px: edit controls are visible`);
      assert(dateFrame.y + dateFrame.height <= categoryBox.y, `${width}px: the time field has its own row above the primary category`);
      assert(Math.abs(dateFrame.x - merchantBox.x) < 1 && Math.abs(dateFrame.width - merchantBox.width) < 1, `${width}px: the visible date frame lines up with the full-width merchant field`);
      assert(dateBox.x >= dateFrame.x && dateBox.x + dateBox.width <= dateFrame.x + dateFrame.width + 0.5, `${width}px: the native input stays inside its frame`);
      await noOverflow(page, `${width}px transaction editor`);
    }
    await subcategory.selectOption("食品采购");
    assert.equal(await custom.count(), 0);
    await save.click();
    await editor.waitFor({ state: "detached" });
    let saved = (await data(page)).transactions[0];
    assert.equal(saved.category, "食品酒水");
    assert.equal(saved.subcategory, "食品采购");
    assert.equal(saved.date, initial.date);

    await page.setViewportSize({ width: 390, height: 844 });
    await transactionAction(page, initial.merchant);
    await expandDetails(editor, "更多信息");
    assert.equal(await subcategory.inputValue(), "食品采购");
    await subcategory.selectOption({ label: "自定义…" });
    await custom.fill("值班夜宵");
    await save.click();
    await editor.waitFor({ state: "detached" });
    await page.reload({ waitUntil: "networkidle" });
    await go(page, "账目", true);
    await transactionAction(page, initial.merchant);
    await expandDetails(editor, "更多信息");
    assert.equal(await subcategory.locator("option:checked").innerText(), "自定义…");
    assert.equal(await custom.inputValue(), "值班夜宵");
    await page.screenshot({ path: path.join(ARTIFACTS, "mobile-transaction-editor.png"), fullPage: true, animations: "disabled" });
    await editor.getByLabel("备注（可选）", { exact: true }).fill("仅编辑备注");
    await date.fill("2026-10-22T19:54");
    await save.click();
    await editor.waitFor({ state: "detached" });
    saved = (await data(page)).transactions[0];
    assert.equal(saved.note, "仅编辑备注");
    assert.equal(saved.subcategory, "值班夜宵");
    assert.equal(saved.date, "2026-10-22T19:54");
    assert.deepEqual(errors, []);
    passed("430px, 390px and 320px editors align the time field and save time, predefined and custom subcategories");
  } finally {
    await context.close();
  }
}

async function localLifeDetailsAndEvidence(browser) {
  for (const mobile of [false, true]) {
    const { page, context, errors } = await fixture(browser, mobile);
    try {
      await openCapture(page, mobile);
      await page.getByLabel("银行消费短信", { exact: true }).fill("尾号7890卡10月22日19:27支出(消费美团支付-美团北京三快在线科技有限公司)30.90元，余额12,345.94元。【工商银行】");
      await page.getByRole("button", { name: "识别短信", exact: true }).click();
      const selection = page.locator(".preview-card").getByRole("checkbox");
      assert.equal(await selection.isChecked(), false, "a platform-only SMS stays unselected until user review");
      await page.getByRole("button", { name: "修改信息", exact: true }).click();
      let editor = page.getByRole("dialog");
      await editor.getByLabel("一级分类", { exact: true }).selectOption("食品酒水");
      await expandDetails(editor, "更多信息");
      await editor.getByLabel("二级分类（可选）", { exact: true }).selectOption("堂食聚餐");
      await editor.getByRole("button", { name: "确认保存", exact: true }).click();
      await selection.check();
      await page.getByRole("button", { name: "确认保存 1 笔", exact: true }).click();
      await countIs(page, 1);
      const captured = (await data(page)).transactions[0];
      assert.equal(captured.category, "食品酒水"); assert.equal(captured.subcategory, "堂食聚餐"); assert.equal(captured.platform, "美团");
      assert(captured.smsEvidence?.text); assert(!captured.smsEvidence.text.includes("7890")); assert(!captured.smsEvidence.text.includes("12,345.94"));
      await addManual(page, { merchant: "用途未细分", amount: "10.00" });
      await addManual(page, { kind: "refund", merchant: "本次退款", amount: "5.00", linkedTransactionId: captured.id });
      await go(page, "总览", mobile);
      await expandDetails(page, "分类净支出");
      const group = page.locator(".category-group").filter({ has: page.getByText("食品酒水", { exact: true }) });
      await group.locator("summary").click();
      assert.match(await group.textContent(), /堂食/); assert.match(await group.textContent(), /未细分/);
      const parent = Number(await group.locator("summary").getAttribute("data-amount-cents"));
      const details = await group.locator(".subcategory-row").evaluateAll(rows => rows.reduce((sum, row) => sum + Number(row.dataset.amountCents), 0));
      assert.equal(details, parent); assert.equal(parent, 3590);
      await go(page, "账目", mobile);
      await page.getByPlaceholder("搜商户、金额、备注").fill("堂食");
      assert.equal(await page.locator(".transaction-row").count(), 2);
      await page.getByPlaceholder("搜商户、金额、备注").fill("美团");
      await transactionAction(page, captured.merchant);
      editor = page.getByRole("dialog");
      await expandDetails(editor, "更多信息");
      await expandDetails(editor, "查看脱敏短信凭据");
      const evidence = await editor.locator(".sms-evidence").textContent();
      assert.match(evidence, /工商银行/); assert(!evidence.includes("7890")); assert(!evidence.includes("12,345.94"));
      await page.screenshot({ path: path.join(ARTIFACTS, `local-life-evidence-${mobile ? 390 : 1440}.png`), fullPage: true, animations: "disabled" });
      await editor.getByLabel("备注（可选）", { exact: true }).fill("保留凭据");
      await editor.getByRole("button", { name: "确认保存", exact: true }).click();
      await page.reload({ waitUntil: "networkidle" });
      const saved = (await data(page)).transactions.find(t => t.id === captured.id);
      assert.deepEqual(saved.smsEvidence, captured.smsEvidence); assert.equal(saved.subcategory, "堂食聚餐");
      assert.equal((await data(page)).transactions.find(t => t.merchant === "本次退款").smsEvidence, undefined, "refund must not copy original evidence");
      await go(page, "设置", mobile);
      const backupDownload = page.waitForEvent("download");
      await page.getByRole("button", { name: "导出完整备份", exact: true }).click();
      const downloaded = await backupDownload;
      const backup = JSON.parse(await readFile(await downloaded.path(), "utf8"));
      assert.deepEqual(backup.transactions.find(t => t.id === captured.id).smsEvidence, captured.smsEvidence);
      await noOverflow(page, `${mobile ? 390 : 1440}px local life details`);
      assert.deepEqual(errors, []);
      passed(`${mobile ? 390 : 1440}px detail edit/search/stat sums, masked evidence and refund metadata survive refresh`);
    } finally { await context.close(); }
  }
}

async function mobileCategoryChartWorkflow(browser) {
  const { page, context, errors } = await fixture(browser, true);
  try {
    await page.setViewportSize({ width: 320, height: 740 });
    await page.evaluate(({ key }) => {
      const base = { kind: "expense", date: "2026-10-22T12:30", source: "manual", note: "" };
      localStorage.setItem(key, JSON.stringify({
        version: 1, budgetCents: 0, billCheckedMonths: [], transactions: [
          { ...base, id: "housing", category: "居住与家用", merchant: "测试房租", amountCents: 838015 },
          { ...base, id: "food", category: "食品酒水", merchant: "测试餐馆", amountCents: 106440 },
          { ...base, id: "pending-a", category: "待分类", merchant: "待整理消费", amountCents: 354000 },
          { ...base, id: "pending-b", category: "待分类", merchant: "待整理退款", kind: "refund", amountCents: 541 },
          { ...base, id: "transfer", category: "待分类", merchant: "本人转账", kind: "transfer", amountCents: 50000 },
        ],
      }));
    }, { key: KEY });
    await page.reload({ waitUntil: "networkidle" });
    const browse = page.getByText("分类净支出", { exact: true });
    const recent = page.getByRole("heading", { name: "最近账目", exact: true });
    const openPending = page.getByRole("button", { name: "去整理", exact: true });
    const reconciliation = page.getByText("账单核对", { exact: true });
    const [browsePosition, recentPosition, pendingPosition, reconciliationPosition] = await Promise.all([
      browse.boundingBox(), recent.boundingBox(), openPending.boundingBox(), reconciliation.boundingBox(),
    ]);
    assert(browsePosition && recentPosition && pendingPosition && reconciliationPosition
      && pendingPosition.y < recentPosition.y && recentPosition.y < browsePosition.y && recentPosition.y < reconciliationPosition.y,
      "the pending action and recent records precede full category browsing and statement reconciliation");
    const chart = page.locator("details").filter({ has: browse });
    assert.equal(await chart.locator(".category-row").first().isVisible(), false);
    await expandDetails(page, "分类净支出");
    const row = chart.locator(".category-row").filter({ hasText: "居住与家用" });
    const name = await row.locator(".category-name").boundingBox();
    const amount = await row.locator(".category-amount").boundingBox();
    const bar = await row.locator(".category-bar").boundingBox();
    assert(name && amount && bar, "long category label, amount, and bar are visible");
    assert(Math.abs(name.y - amount.y) < 2 && amount.x >= name.x + name.width, "the category label and amount fit on the first row");
    assert(bar.y >= Math.max(name.y + name.height, amount.y + amount.height) + 1, "the category bar is on its own row below the label and amount");
    assert.equal(await chart.locator(".category-row").filter({ hasText: "待分类" }).count(), 0);
    await page.getByText(/2\s*笔待分类/).waitFor();
    await page.getByText(/3,534[.]59/).waitFor();
    await money(page, ".hero-amount", 12979.14);
    await noOverflow(page, "320px category chart");

    await go(page, "账目", true);
    await page.getByLabel("搜索商户、金额或备注").fill("旧搜索");
    await page.getByRole("button", { name: "筛选", exact: true }).click();
    await page.getByLabel("筛选分类").selectOption("居住与家用");
    await page.getByLabel("筛选记录类型").selectOption("income");
    await go(page, "总览", true);
    await openPending.click();
    assert.equal(await page.getByLabel("筛选分类").isVisible(), true, "review action opens relevant ledger filters");
    assert.equal(await page.getByLabel("筛选分类").inputValue(), "待分类");
    assert.equal(await page.getByLabel("搜索商户、金额或备注").inputValue(), "");
    assert.equal(await page.getByLabel("筛选记录类型").inputValue(), "spending");
    const records = await page.locator(".transaction-row .transaction-title").allTextContents();
    assert.deepEqual(records.sort(), ["待整理消费", "待整理退款"]);
    assert.deepEqual(errors, []);
    passed("320px category chart pairs names with amounts and opens the pending expenses and refunds from its action");
  } finally {
    await context.close();
  }
}

async function annualCategoryBudgetWorkflow(browser) {
  const { page, context, errors } = await fixture(browser, true);
  try {
    await page.clock.setFixedTime(new Date("2026-01-22T04:30:00Z"));
    await page.evaluate(({ key }) => {
      const base = { kind: "expense", merchant: "午餐外卖", category: "食品酒水", subcategory: "外卖", source: "manual", note: "" };
      localStorage.setItem(key, JSON.stringify({
        version: 1, budgetCents: 0, billCheckedMonths: [], transactions: [
          { ...base, id: "new-takeout", amountCents: 65000, date: "2026-01-10T12:30" },
          { ...base, id: "last-takeout", amountCents: 50000, date: "2025-12-10T12:30" },
          { ...base, id: "later-takeout", amountCents: 10000, date: "2025-12-25T12:30" },
        ],
      }));
    }, { key: KEY });
    await page.reload({ waitUntil: "networkidle" });
    const report = page.locator(".review-card");
    await go(page, "复盘", true);
    const monthlyBill = report.locator(".review-bill:not(.review-bill--annual)");
    await monthlyBill.getByRole("heading", { name: "1月账单", exact: true }).waitFor();
    assert.match((await monthlyBill.innerText()).replace(/\s+/g, " "), /¥650[.]00.*较上月同期 多花 30% ↑/);
    await report.getByRole("button", { name: "食品酒水", exact: true }).click();
    const takeout = report.locator(".review-spend-entry.review-detail").filter({ has: page.getByRole("button", { name: "外卖", exact: true }) });
    assert.match(await takeout.innerText(), /¥650[.]00/);
    assert.match((await takeout.innerText()).replace(/\s+/g, " "), /较上月同期 \+¥150[.]00/);
    await takeout.getByRole("button", { name: "外卖", exact: true }).click();
    await takeout.getByText("午餐外卖", { exact: true }).waitFor();
    assert.equal(await takeout.locator(".review-detail-period").count(), 2);
    await takeout.getByText(/2025 年 12 月 1–22 日/).waitFor();
    assert.match((await takeout.innerText()).replace(/\s+/g, " "), /2025 年 12 月 1–22 日.*1 笔支出/);
    for (const [detail, amount] of [["", "12000"], ["外卖", "6000"]]) {
      await report.getByRole("button", { name: "年度分类预算", exact: true }).click();
      const editor = page.getByRole("dialog");
      await editor.getByLabel("细类", { exact: true }).selectOption(detail);
      await editor.getByLabel("全年额度（元）", { exact: true }).fill(amount);
      await editor.getByRole("button", { name: "保存年度预算", exact: true }).click();
      await editor.waitFor({ state: "detached" });
    }
    await report.getByRole("button", { name: "调整 2 月预算", exact: true }).click();
    const editor = page.getByRole("dialog");
    const detailPlan = editor.getByLabel("食品酒水 · 外卖（元）", { exact: true });
    const detailRow = editor.locator(".review-next-budget-row").filter({ has: page.getByLabel("食品酒水 · 外卖（元）", { exact: true }) });
    await detailRow.getByRole("button", { name: /采用建议.*486[.]36/ }).click();
    assert.equal(await detailPlan.inputValue(), "486.36");
    await detailPlan.fill("350.00");
    await editor.getByRole("button", { name: "保存月度调整", exact: true }).click();
    await editor.waitFor({ state: "detached" });
    await page.reload({ waitUntil: "networkidle" });
    await go(page, "复盘", true);
    await report.getByRole("button", { name: "调整 2 月预算", exact: true }).click();
    assert.equal(await detailPlan.inputValue(), "350.00");
    const budgets = (await data(page)).annualBudgets;
    assert.equal(budgets.length, 2);
    assert.deepEqual(budgets.find(budget => budget.subcategory === "外卖").monthlyOverrides, [{ month: "2026-02", amountCents: 35000 }]);
    assert.deepEqual(budgets.find(budget => budget.subcategory === undefined).monthlyOverrides, []);
    assert.deepEqual(errors, []);
    await noOverflow(page, "390px monthly review and annual budget");
    passed("active review drills down into current receipts and persists independent category and detail budgets");
  } finally {
    await context.close();
  }
}

async function refundRelinkDatabaseRegression(browser) {
  const { PGlite } = require("@electric-sql/pglite");
  const db = new PGlite();
  const owner = "11111111-1111-4111-8111-111111111111";
  let context;
  try {
    await db.exec(`create role anon nologin; create role authenticated nologin; create schema auth;
      create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,banned_until timestamptz,deleted_at timestamptz);
      create function auth.uid() returns uuid language sql stable as $$select (nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid$$;
      grant usage on schema public,auth to anon,authenticated;`);
    const migrations = path.join(ROOT, "supabase", "migrations");
    for (const name of (await readdir(migrations)).filter(name => name.endsWith(".sql")).sort()) {
      await db.exec(await readFile(path.join(migrations, name), "utf8"));
    }
    await db.query("insert into auth.users values ($1,'fixture@invalid',now(),null,null)", [owner]);
    await db.query("select set_config('request.jwt.claims',$1,false)", [JSON.stringify({ sub: owner })]);
    for (const mobile of [false, true]) {
      const fixtureResult = await fixture(browser, mobile);
      const { page, errors } = fixtureResult;
      context = fixtureResult.context;
      const original = { id: "unknown-original", kind: "expense", amountCents: 2000, date: "2026-10-22T12:30", merchant: "无细类原消费", category: "购物", source: "manual", note: "", smsEvidence: { text: "原消费自己的凭据" } };
      const refund = { ...original, id: "relinked-refund", kind: "refund", amountCents: 500, merchant: "已有退款", category: "本地生活", subcategory: "按摩足疗", platform: "美团", smsEvidence: { text: "退款自己的凭据" } };
      const initial = { version: 1, budgetCents: 0, billCheckedMonths: [], transactions: [refund, original] };
      await db.exec("delete from public.moneytrail_ledgers");
      await db.query("select public.save_moneytrail_ledger($1::jsonb,0)", [initial]);
      await page.evaluate(({ key, initial }) => localStorage.setItem(key, JSON.stringify(initial)), { key: KEY, initial });
      await page.reload({ waitUntil: "networkidle" });
      await go(page, "账目", mobile);
      await transactionAction(page, "已有退款");
      let editor = page.getByRole("dialog");
      await editor.getByLabel("关联原消费（可选）").selectOption(original.id);
      await editor.getByRole("button", { name: "确认保存", exact: true }).click();
      await editor.waitFor({ state: "detached" });
      const incoming = await data(page);
      const incomingRefund = incoming.transactions.find(entry => entry.id === refund.id);
      assert.equal(incomingRefund.category, "待分类");
      assert.equal(incomingRefund.subcategory, undefined);
      assert.equal(incomingRefund.platform, undefined);
      // Run the exact serialized UI snapshot through the production SQL save, including old-client preservation.
      const saved = (await db.query("select row_to_json(saved) saved from public.save_moneytrail_ledger($1::jsonb,1) saved", [incoming])).rows[0].saved;
      assert.deepEqual(saved.data.transactions.find(entry => entry.id === refund.id), incomingRefund, "SQL must retain the editor's deliberate inheritance of missing original metadata");
      assert.deepEqual(saved.data.transactions.find(entry => entry.id === refund.id).smsEvidence, refund.smsEvidence, "refund keeps only its own receipt");
      await page.evaluate(({ key, saved }) => localStorage.setItem(key, JSON.stringify(saved)), { key: KEY, saved: saved.data });
      await page.reload({ waitUntil: "networkidle" });
      await go(page, "账目", mobile);
      await transactionAction(page, "已有退款");
      editor = page.getByRole("dialog");
      await expandDetails(editor, "更多信息");
      assert.equal(await editor.getByLabel("二级分类（可选）", { exact: true }).count(), 0);
      assert.equal(await editor.getByText("消费平台", { exact: true }).count(), 0);
      await expandDetails(editor, "查看脱敏短信凭据");
      assert.match(await editor.locator(".sms-evidence").textContent(), /退款自己的凭据/);
      assert.deepEqual(errors, []);
      await context.close(); context = undefined;
      passed(`${mobile ? 390 : 1440}px refund relink clears stale detail/platform through the real SQL save and retains its own receipt`);
    }
  } finally {
    if (context) await context.close();
    await db.close();
  }
}

async function recoveryAndFragment(browser) {
  const { page, context, errors } = await fixture(browser);
  try {
    const damaged = '{"version":1,"transactions":"damaged"}';
    await page.evaluate(({ key, value }) => localStorage.setItem(key, value), {
      key: KEY,
      value: damaged,
    });
    await page.reload({ waitUntil: "networkidle" });
    await page
      .getByRole("heading", { name: "先保护你的原始账目", exact: true })
      .waitFor();
    assert.equal(
      await page
        .getByRole("button", { name: "记一笔", exact: true })
        .isDisabled(),
      true,
    );
    assert.equal(
      await page.evaluate((key) => localStorage.getItem(key), KEY),
      damaged,
    );
    const pendingDownload = page.waitForEvent("download");
    await page
      .getByRole("button", { name: "下载原始数据", exact: true })
      .click();
    const raw = await pendingDownload;
    assert.equal(await readFile(await raw.path(), "utf8"), damaged);
    passed("corrupt local data remains intact and raw recovery download works");
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }

  const fragmentContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    locale: "zh-CN",
    timezoneId: "Asia/Shanghai",
  });
  const fragmentPage = await fragmentContext.newPage();
  try {
    const sms =
      "【测试银行】2026年10月22日18:00在测试商店消费人民币20.00元，余额1000.00元。";
    await fragmentPage.goto(`${BASE}#sms=${encodeURIComponent(sms)}`, {
      waitUntil: "networkidle",
    });
    assert.equal(
      await fragmentPage
        .getByLabel("银行消费短信", { exact: true })
        .inputValue(),
      sms,
    );
    assert.equal(await fragmentPage.evaluate(() => location.hash), "");
    assert.equal(await fragmentPage.evaluate(() => location.pathname), BASE_PATH, "SMS intake must retain hosting prefix when clearing fragment");
    assert.equal((await data(fragmentPage)).transactions.length, 0);
    passed(
      "SMS fragment intake fills capture screen, clears URL and does not auto-save",
    );
  } finally {
    await fragmentContext.close();
  }
}

async function ledgerRegressions(browser) {
  const { page, context, errors } = await fixture(browser);
  try {
    await addManual(page, { merchant: "关联原消费" });
    const original = (await data(page)).transactions[0];
    await addManual(page, {
      kind: "refund",
      amount: "8.50",
      merchant: "关联退款",
      date: "2026-10-22T13:00",
      linkedTransactionId: original.id,
    });
    await go(page, "账目");
    await transactionAction(page, "关联原消费");
    const editor = page.getByRole("dialog");
    await editor.getByLabel("类型", { exact: true }).selectOption("transfer");
    await editor.getByRole("button", { name: "确认保存", exact: true }).click();
    await editor.waitFor({ state: "detached" });
    await page.waitForFunction(
      (key) =>
        JSON.parse(localStorage.getItem(key)).transactions.find(
          (t) => t.merchant === "关联原消费",
        ).kind === "transfer",
      KEY,
    );
    assert.equal(
      (await data(page)).transactions.find((t) => t.kind === "refund")
        .linkedTransactionId,
      undefined,
    );
    await page.reload({ waitUntil: "networkidle" });
    assert.equal((await data(page)).transactions.length, 2);
    assert.equal(
      await page
        .getByRole("heading", { name: "先保护你的原始账目", exact: true })
        .count(),
      0,
    );
    passed(
      "changing linked expense into transfer clears refund link and survives reload",
    );

    await expandDetails(page, "账单核对");
    await page
      .getByRole("button", { name: "我已核对本月账单", exact: true })
      .click();
    await page.waitForFunction(
      (key) =>
        JSON.parse(localStorage.getItem(key)).billCheckedMonths.includes(
          "2026-10",
        ),
      KEY,
    );
    await addManual(page, {
      merchant: "核对后新增消费",
      amount: "12.30",
      date: "2026-10-22T14:10",
    });
    await countIs(page, 3);
    assert.equal(
      (await data(page)).billCheckedMonths.includes("2026-10"),
      false,
    );
    await expandDetails(page, "账单核对");
    await page.getByRole("button", { name: "我已核对本月账单", exact: true }).waitFor();
    passed("adding a transaction invalidates manually reconciled month");

    await openCapture(page);
    await page.getByRole("tab", { name: "导入账单", exact: true }).click();
    const sameIdCsv =
      "日期,类型,金额,商户,分类,备注,交易编号,来源\r\n2026-10-22 18:00,支出,42.50,同单消费,购物,,same-order,wechat\r\n2026-10-22 19:00,退款,7.50,同单退款,购物,,same-order,wechat\r\n";
    const sameIdFile = {
      name: "expense-refund.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(sameIdCsv),
    };
    await page
      .getByLabel("选择 CSV 账单文件", { exact: true })
      .setInputFiles(sameIdFile);
    await page
      .getByRole("button", { name: "确认保存 2 笔", exact: true })
      .waitFor();
    assert.equal(await page.locator(".preview-card").count(), 2);
    await page
      .getByRole("button", { name: "确认保存 2 笔", exact: true })
      .click();
    await countIs(page, 5);
    const pair = (await data(page)).transactions.filter(
      (t) => t.sourceRef === "same-order",
    );
    assert.deepEqual(pair.map((t) => t.kind).sort(), ["expense", "refund"]);
    await page
      .getByLabel("选择 CSV 账单文件", { exact: true })
      .setInputFiles(sameIdFile);
    await page
      .getByText("已跳过 2 条具有相同来源交易编号的记录。", { exact: true })
      .waitFor();
    assert.equal(await page.locator(".preview-card").count(), 0);
    passed(
      "same-provider expense and refund sharing an order ID both import and reimport safely",
    );

    const editedCsv =
      "日期,类型,金额,商户,分类,备注,交易编号\r\n2026-10-22 20:00,支出,25.00,待确认甲,其他,,pending-a\r\n2026-10-22 20:30,支出,35.00,待确认乙,其他,,pending-b\r\n";
    await page
      .getByLabel("选择 CSV 账单文件", { exact: true })
      .setInputFiles({
        name: "pending-edits.csv",
        mimeType: "text/csv",
        buffer: Buffer.from(editedCsv),
      });
    await page
      .getByRole("button", { name: "确认保存 2 笔", exact: true })
      .waitFor();
    const second = page
      .locator(".preview-card")
      .filter({ has: page.getByText("待确认乙", { exact: true }) });
    await second.getByRole("button", { name: "修改信息", exact: true }).click();
    const previewEditor = page.getByRole("dialog");
    await previewEditor.getByLabel("金额（元）", { exact: true }).fill("25.00");
    await previewEditor
      .getByLabel("发生时间", { exact: true })
      .fill("2026-10-22T20:00");
    await previewEditor
      .getByRole("button", { name: "确认保存", exact: true })
      .click();
    await previewEditor.waitFor({ state: "detached" });
    assert.equal(
      await second.getByRole("checkbox").isChecked(),
      false,
      "edited duplicate must be deselected",
    );
    assert.match(await second.textContent(), /疑似重复/);
    await page
      .getByRole("button", { name: "确认保存 1 笔", exact: true })
      .click();
    await page
      .getByText("发现新的疑似重复记录，已取消对应勾选。请核对后再选择保存。", {
        exact: true,
      })
      .waitFor();
    assert.equal((await data(page)).transactions.length, 5);
    assert.equal(
      await page
        .getByRole("button", { name: "确认保存 0 笔", exact: true })
        .isDisabled(),
      true,
    );
    await second.getByRole("button", { name: "跳过", exact: true }).click();
    await page.locator(".preview-card").getByRole("checkbox").check();
    await page
      .getByRole("button", { name: "确认保存 1 笔", exact: true })
      .click();
    await countIs(page, 6);
    passed(
      "editing pending import rechecks other pending duplicates before any save",
    );
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

async function staleEditorRegression(browser) {
  const { page, context, errors } = await fixture(browser);
  const otherPage = await context.newPage();
  try {
    await addManual(page, { merchant: "跨页原记录" });
    await go(page, "账目");
    await transactionAction(page, "跨页原记录");
    let editor = page.getByRole("dialog");
    await editor.getByLabel("金额（元）", { exact: true }).fill("49.99");

    await otherPage.goto(BASE, { waitUntil: "networkidle" });
    const latest = await otherPage.evaluate((key) => {
      const value = JSON.parse(localStorage.getItem(key));
      value.transactions[0] = {
        ...value.transactions[0],
        merchant: "另页更新记录",
        amountCents: 5050,
        note: "其他页面已修改",
      };
      localStorage.setItem(key, JSON.stringify(value));
      return value;
    }, KEY);
    await editor.getByText(/另一个页面同步/).waitFor();
    await editor
      .getByRole("button", { name: "确认保存", exact: true })
      .click();
    await editor.getByText(/这笔记录已在其他页面修改或删除/).waitFor();
    assert.equal(await editor.isVisible(), true);
    assert.deepEqual(await data(page), latest, "stale dialog must preserve the other page's newer record");
    assert.equal(await editor.getByLabel("金额（元）", { exact: true }).inputValue(), "49.99", "unsaved local edit remains available for review");

    await editor.getByRole("button", { name: "关闭弹窗", exact: true }).click();
    await go(page, "账目");
    await transactionAction(page, "另页更新记录");
    editor = page.getByRole("dialog");
    const evidenceChanged = await otherPage.evaluate((key) => {
      const value = JSON.parse(localStorage.getItem(key));
      value.transactions[0].smsEvidence = { text: "脱敏凭据", classificationReason: "另一页补充的分类依据" };
      localStorage.setItem(key, JSON.stringify(value)); return value;
    }, KEY);
    await editor.getByText(/另一个页面同步/).waitFor();
    await editor.getByRole("button", { name: "确认保存", exact: true }).click();
    await editor.getByText(/这笔记录已在其他页面修改或删除/).waitFor();
    assert.deepEqual(await data(page), evidenceChanged, "metadata-only updates must also invalidate a stale editor");
    await editor.getByRole("button", { name: "关闭弹窗", exact: true }).click();
    await transactionAction(page, "另页更新记录");
    editor = page.getByRole("dialog");
    await editor.getByLabel("金额（元）", { exact: true }).fill("59.99");
    const deleted = await otherPage.evaluate((key) => {
      const value = JSON.parse(localStorage.getItem(key));
      value.transactions = [];
      localStorage.setItem(key, JSON.stringify(value));
      return value;
    }, KEY);
    await editor.getByText(/另一个页面同步/).waitFor();
    await editor
      .getByRole("button", { name: "确认保存", exact: true })
      .click();
    await editor.getByText(/这笔记录已在其他页面修改或删除/).waitFor();
    assert.equal(await editor.isVisible(), true);
    assert.deepEqual(await data(page), deleted, "stale dialog must not recreate a deleted record");
    assert.deepEqual(errors, []);
    passed("stale editor rejects other-page updates and deletions, preserves latest data and shows inline warning");
  } finally {
    await context.close();
  }
}

(async () => {
  await mkdir(ARTIFACTS, { recursive: true });
  let output = "";
  const server = spawn(
    process.execPath,
    [path.join(ROOT, "node_modules", "vite", "bin", "vite.js"), "preview", "--host", "127.0.0.1", "--port", String(PORT)],
    { cwd: ROOT, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
  );
  server.stdout.on("data", (chunk) => {
    output += chunk.toString();
  });
  server.stderr.on("data", (chunk) => {
    output += chunk.toString();
  });
  let browser;
  try {
    await ready(server, () => output);
    const manifestResponse = await fetch(new URL("manifest.webmanifest", BASE));
    assert(manifestResponse.ok, "production manifest exists");
    const manifest = await manifestResponse.json();
    assert.equal(manifest.display, "standalone");
    assert.equal(manifest.start_url, BASE_PATH, "manifest start_url must match hosting prefix");
    assert.equal(manifest.scope, BASE_PATH, "manifest scope must match hosting prefix");
    for (const icon of manifest.icons) {
      const iconUrl = new URL(icon.src, BASE);
      assert.equal(iconUrl.origin, ORIGIN, "PWA icon must be hosted with this app");
      assert(iconUrl.pathname.startsWith(BASE_PATH), `PWA icon must remain under hosting prefix: ${icon.src}`);
      const response = await fetch(iconUrl);
      assert(response.ok, `manifest icon unavailable: ${icon.src}`);
      if (icon.type === "image/png") {
        const bytes = Buffer.from(await response.arrayBuffer());
        assert.equal(
          bytes.subarray(1, 4).toString(),
          "PNG",
          `manifest PNG must be an image: ${icon.src}`,
        );
      }
    }
    passed("production PWA manifest and icon assets");
    browser = await chromium.launch({
      headless: true,
      ...(process.env.MONEYTRAIL_CHROMIUM_PATH
        ? { executablePath: process.env.MONEYTRAIL_CHROMIUM_PATH }
        : {}),
      args: ["--no-sandbox"],
    });
    await monthHeaderWorkflow(browser);
    await incomePrivacyWorkflow(browser);
    await dailyWorkflow(browser);
    await transferPurposeAndDonationWorkflow(browser);
    await visualReviewWorkflow(browser);
    await reviewNavigationWorkflow(browser);
    await mobileCategoryChartWorkflow(browser);
    await fullWorkflow(browser);
    await mobileWorkflow(browser);
    await mobileTransactionEditorWorkflow(browser);
    await localLifeDetailsAndEvidence(browser);
    await annualCategoryBudgetWorkflow(browser);
    await refundRelinkDatabaseRegression(browser);
    await recoveryAndFragment(browser);
    await ledgerRegressions(browser);
    await staleEditorRegression(browser);
    process.stdout.write(
      `\n${checks} browser checks passed. Chromium mobile emulation; real iPhone validation remains separate.\n`,
    );
  } catch (error) {
    process.stderr.write(`${error.stack || error}\n`);
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close();
    if (server.pid) {
      try {
        server.kill();
      } catch {}
    }
  }
})();
