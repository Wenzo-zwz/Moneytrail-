import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { formatMoney, type Transaction } from "../lib/ledger";
import { setAnnualBudget } from "../lib/reviewBudget";
import { AnnualBudgetEditor, MonthlyReview, NextMonthBudgetEditor, ReviewReceipts } from "./MonthlyReview";

const transactions: Transaction[] = [{
  id: "coffee",
  kind: "expense",
  amountCents: 1800,
  date: "2026-11-09T12:00",
  merchant: "午餐",
  category: "本地生活",
  subcategory: "餐饮",
  source: "manual",
  note: "",
}];
const editor = {
  month: "2026-11",
  today: "2026-11-21",
  transactions,
  budgets: [],
  onSave: () => true,
  onClose: () => {},
};

describe("monthly review and budgets", () => {
  it("compares equal dates in an open month and only includes transactions through today", () => {
    const items: Transaction[] = [
      ...transactions,
      { ...transactions[0], id: "prior", date: "2026-10-09T12:00", amountCents: 1200 },
      { ...transactions[0], id: "late-prior", date: "2026-10-29T12:00", amountCents: 90000 },
      { ...transactions[0], id: "future", date: "2026-11-29T12:00", amountCents: 200000, category: "居住与家用" },
    ];
    const html = renderToStaticMarkup(<MonthlyReview {...editor} transactions={items} onEditAnnualBudget={() => {}} onEditNextMonth={() => {}} />);
    expect(html).toContain(`11月账单</h2><p class="review-bill-amount"><span class="sr-only">月度净支出 </span>${formatMoney(1800)}`);
    expect(html).toMatch(/较上月同期 多花 .*data-direction="up">50%/);
    expect(html).toContain("本月多花在哪？");
    expect(html).toContain("<dt>较上月同期</dt>");
  });

  it("compares both calendar months in full when reviewing a finished month", () => {
    const items: Transaction[] = [
      { ...transactions[0], date: "2026-10-30T12:00" },
      { ...transactions[0], id: "prior", date: "2026-09-30T12:00", amountCents: 1200 },
    ];
    const html = renderToStaticMarkup(<MonthlyReview {...editor} month="2026-10" transactions={items} onEditAnnualBudget={() => {}} onEditNextMonth={() => {}} />);
    expect(html).toMatch(/较上月 多花 .*data-direction="up">50%/);
    expect(html).toContain("<dt>较上月</dt>");
  });

  it("names the biggest contributor to the change and keeps its amount distinct from the total", () => {
    const items: Transaction[] = [
      ...transactions,
      { ...transactions[0], id: "prior", date: "2026-10-12T12:00", amountCents: 3900 },
      { ...transactions[0], id: "travel", category: "交通出行", subcategory: "公共交通", amountCents: 400 },
    ];
    const html = renderToStaticMarkup(<MonthlyReview {...editor} transactions={items} onEditAnnualBudget={() => {}} onEditNextMonth={() => {}} />);
    const link = html.match(/<button class="review-bill-link".*?<\/button>/)?.[0];
    expect(link).toContain('aria-label="本月节省在哪？"');
    expect(link).toContain(`食品酒水 <strong data-direction="down">${formatMoney(-2100)}</strong>`);
    expect(link).not.toContain(formatMoney(-1700));
  });

  it("surfaces unclassified spending when it leads the change", () => {
    const items: Transaction[] = [
      ...transactions,
      { ...transactions[0], id: "unknown", category: "待分类", subcategory: undefined, amountCents: 4900 },
    ];
    const html = renderToStaticMarkup(<MonthlyReview {...editor} transactions={items} checkedMonths={["2026-10"]} onEditAnnualBudget={() => {}} onEditNextMonth={() => {}} />);
    expect(html).toContain(`待分类 <strong data-direction="up">+${formatMoney(4900)}</strong>`);
  });

  it("shows both periods but only mounts the selected receipts, keeping refunds separate", () => {
    const html = renderToStaticMarkup(<ReviewReceipts periods={[
      { month: "2026-11", through: "2026-11-21", netCents: 1500, items: [
        ...transactions,
        { ...transactions[0], id: "refund", kind: "refund", amountCents: 300, merchant: "午餐退款" },
      ] },
      { month: "2026-10", through: "2026-10-21", netCents: 1800,
        items: [{ ...transactions[0], id: "before", date: "2026-10-15T12:30", merchant: "上月午餐" }] },
    ]} />);
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain("2026 年 10 月 1–21 日");
    expect(html).toContain(`1 笔支出 · 1 笔退款 ${formatMoney(300)}`);
    expect(html).toContain("午餐退款");
    expect(html).not.toContain("上月午餐");
  });

  it("defaults to the prior receipts when this category disappeared this month", () => {
    const html = renderToStaticMarkup(<ReviewReceipts periods={[
      { month: "2026-11", through: "2026-11-21", netCents: 0, items: [] },
      { month: "2026-10", through: "2026-10-21", netCents: 1800,
        items: [{ ...transactions[0], date: "2026-10-15T12:30", merchant: "上月午餐" }] },
    ]} />);
    expect(html).toContain("上月午餐");
    expect(html).toContain('aria-label="2026 年 10 月 1–21 日"');
    expect(html).not.toContain("0 笔退款");
  });

  it("shows actual net spending, balances and quiet placeholders when comparisons are missing", () => {
    const html = renderToStaticMarkup(<MonthlyReview {...editor} onEditAnnualBudget={() => {}} onEditNextMonth={() => {}} />);
    expect(html).toContain(`月度净支出 </span>${formatMoney(1800)}`);
    expect(html).toContain(`年度净支出 </span>${formatMoney(1800)}`);
    expect(html).toContain(`本月结余 <span>${formatMoney(-1800)}</span>`);
    expect(html).toContain(`年度结余 <span>${formatMoney(-1800)}</span>`);
    expect(html).toContain("上月同期暂无账单");
    expect(html).toContain("去年同期暂无账单");
    expect(html).toContain("查看本月明细");
    expect(html).not.toContain("review-bill-delta");
  });

  it("puts both bills in one card before the charts and details", () => {
    const html = renderToStaticMarkup(<MonthlyReview {...editor} onEditAnnualBudget={() => {}} onEditNextMonth={() => {}} />);
    expect(html).toContain("月度复盘");
    expect(html).toMatch(/^<section\b/);
    expect(html).toMatch(/<section[^>]+aria-label="月度和年度账单"[^>]*>.*?11月账单.*?2026 年度账单.*?<\/section><section[^>]+aria-label="支出构成"/);
    expect(html).not.toContain("对比区间");
    expect(html).toContain("调整 12 月预算");
  });

  it("distinguishes a missing prior statement from a confirmed zero", () => {
    const items = [{ ...transactions[0], date: "2026-10-09T12:00" }];
    const render = (checkedMonths: string[]) => renderToStaticMarkup(<MonthlyReview {...editor} month="2026-10" transactions={items} checkedMonths={checkedMonths} onEditAnnualBudget={() => {}} onEditNextMonth={() => {}} />);
    expect(render([])).toContain("上月暂无账单");
    expect(render(["2026-09"])).toContain(`data-direction="up">${formatMoney(1800)}`);
  });

  it("keeps income and signed differences available in a collapsed disclosure", () => {
    const items: Transaction[] = [
      ...transactions,
      { ...transactions[0], id: "prior", date: "2026-10-12T12:00", amountCents: 1200 },
      { ...transactions[0], id: "income", kind: "income", category: "其他", subcategory: "工资", amountCents: 8000 },
    ];
    const html = renderToStaticMarkup(<MonthlyReview {...editor} transactions={items} onEditAnnualBudget={() => {}} onEditNextMonth={() => {}} />);
    expect(html).toContain('<details class="review-income-details"><summary class="review-disclosure">收入与收支对比</summary>');
    expect(html).toContain(`<dt>已记录收入</dt><dd>${formatMoney(8000)}`);
    expect(html).toContain(`<dt>净支出较上月同期</dt><dd>+${formatMoney(600)}`);
    expect(html).toContain(`<dt>结余较上月同期</dt><dd>+${formatMoney(7400)}`);
    expect(html).not.toContain("review-totals");
  });

  it("shows default primary groups even when only a custom subcategory has a budget", () => {
    const budgets = setAnnualBudget([], { category: "交通出行", subcategory: "定制出行" }, "2026-01", 12_000);
    const html = renderToStaticMarkup(<MonthlyReview {...editor} budgets={budgets} onEditAnnualBudget={() => {}} onEditNextMonth={() => {}} />);
    expect(html).toContain("食品酒水</button>");
    expect(html).toContain("交通出行</button>");
    expect(html).not.toContain("堂食聚餐</button>");
    expect(html).not.toContain("定制出行</button>");
    expect(html).not.toContain("<dt>月参考</dt>");
    expect(html).not.toContain("<dt>月剩余</dt>");
  });

  it("keeps prior category details available for a finished month with no records of its own", () => {
    const items = [{ ...transactions[0], date: "2026-09-30T12:00" }];
    const html = renderToStaticMarkup(<MonthlyReview {...editor} month="2026-10" transactions={items} onEditAnnualBudget={() => {}} onEditNextMonth={() => {}} />);
    expect(html).toContain("本月暂无账单");
    expect(html).toContain("食品酒水</button>");
    expect(html).not.toContain("<dt>较上月</dt>");
  });

  it("shows a current budget variance and the annual remaining amount", () => {
    const budgets = setAnnualBudget([], { category: "食品酒水" }, "2026-01", 12_000);
    expect(renderToStaticMarkup(<MonthlyReview {...editor} budgets={budgets} onEditAnnualBudget={() => {}} onEditNextMonth={() => {}} />)).toContain(`>超预算</dt><dd class="text-danger">${formatMoney(800)}`);
    expect(renderToStaticMarkup(<AnnualBudgetEditor {...editor} budgets={budgets} />)).toContain(`剩余 ${formatMoney(10_200)}`);
  });

  it("shows both supported years and the monthly default while setting annual budgets", () => {
    const html = renderToStaticMarkup(<AnnualBudgetEditor {...editor} />);
    expect(html).toContain("2026 年");
    expect(html).toContain("2027 年");
    expect(html).toContain("全年额度 ÷ 12");
    expect(html).toContain("保存年度预算");
  });

  it("names the next calendar month across the year boundary and offers annual setup if missing", () => {
    const html = renderToStaticMarkup(<NextMonthBudgetEditor {...editor} month="2026-12" />);
    expect(html).toContain("2027 年 1 月");
    expect(html).toContain("请先设置年度预算");
  });

  it("does not present unelapsed days as the reviewed period or offer a next-month edit from the future", () => {
    const html = renderToStaticMarkup(<MonthlyReview {...editor} month="2026-12" onEditAnnualBudget={() => {}} onEditNextMonth={() => {}} />);
    expect(html).toContain("本月尚未开始");
    expect(html).not.toContain("调整 1 月预算");
  });

  it("distinguishes the next month's default and its remaining-budget suggestion", () => {
    const budgets = setAnnualBudget([], { category: "食品酒水" }, "2026-01", 12_000);
    const html = renderToStaticMarkup(<NextMonthBudgetEditor {...editor} budgets={budgets} />);
    expect(html).toContain(`默认月参考 ${formatMoney(1000)}`);
    expect(html).toContain(`采用建议 ${formatMoney(10_200)}`);
  });
});
