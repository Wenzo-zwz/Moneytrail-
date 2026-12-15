import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { formatMoney, type Transaction } from "../lib/ledger";
import { buildDailySpendingTrend } from "../lib/reviewSpending";
import { SpendingDonut, SpendingTrend } from "./ReviewCharts";

describe("spending composition", () => {
  it("shows the selected category amount, share and refund separately", () => {
    const html = renderToStaticMarkup(<SpendingDonut
      slices={[{ category: "食品酒水", amountCents: 12_000 }, { category: "交通出行", amountCents: 8_000 }]}
      selectedCategory="食品酒水"
      onSelect={() => {}}
      refundCents={500}
    />);
    expect(html).toContain('aria-label="支出构成"');
    expect(html).toContain('data-category="食品酒水" aria-pressed="true"');
    expect(html).toMatch(/data-category="食品酒水"[^>]+transform:translate\((?!0px, 0px\))/);
    expect(html).toContain("60%");
    expect(html).toContain(formatMoney(12_000));
    expect(html).toContain("退款 " + formatMoney(500));
    expect(html).toContain('aria-label="查看交通出行"');
  });

  it("keeps an entire ring when a single category holds all spending", () => {
    const html = renderToStaticMarkup(<SpendingDonut
      slices={[{ category: "食品酒水", amountCents: 10_000 }]}
      selectedCategory="食品酒水"
      onSelect={() => {}}
      refundCents={0}
    />);
    expect(html).toContain("100%");
    const path = html.match(/<path[^>]+d="([^"]+)"/)?.[1] ?? "";
    expect(path.match(/A /g)).toHaveLength(4);
  });

  it("draws a near-complete ring even when SVG rounds the two endpoints to the same coordinate", () => {
    const html = renderToStaticMarkup(<SpendingDonut
      slices={[{ category: "食品酒水", amountCents: 10_000_000_000 }, { category: "其他", amountCents: 1 }]}
      selectedCategory={null}
      onSelect={() => {}}
      refundCents={0}
    />);
    const path = html.match(/<path[^>]+d="([^"]+)"/)?.[1] ?? "";
    expect(path.match(/A /g)).toHaveLength(4);
    expect(html).toContain("&gt;99.9%");
    expect(html).toContain("不足 0.1%");
  });

  it("keeps all wedges available with a short legend and gives the selected category a direct detail action", () => {
    const html = renderToStaticMarkup(<SpendingDonut
      slices={["食品酒水", "交通出行", "通讯", "医疗保健"].map(category => ({ category, amountCents: 5_000 }))}
      selectedCategory="医疗保健"
      onSelect={() => {}}
      onViewDetails={() => {}}
      refundCents={0}
    />);
    expect(html.match(/class="review-donut-wedge"/g)).toHaveLength(4);
    expect(html.match(/class="review-legend-name"/g)).toHaveLength(3);
    expect(html).toContain("展开其余 1 类");
    expect(html).toContain('aria-label="查看医疗保健明细"');
    expect(html).toContain("清除分类");
  });

  it("shows an empty state when the month has refunds only", () => {
    const html = renderToStaticMarkup(<SpendingDonut slices={[]} selectedCategory={null} onSelect={() => {}} refundCents={500} />);
    expect(html).toContain("本月暂无支出");
    expect(html).toContain("退款 " + formatMoney(500));
    expect(html).not.toContain("review-donut-wedge");
  });
});

describe("spending trend", () => {
  const base = {
    range: { startMonth: "2025-12", endMonth: "2026-03" },
    maxMonth: "2026-03",
    selectedCategory: "食品酒水",
    categoryOptions: ["食品酒水", "交通出行"],
    onSelectCategory: () => {},
    onRangeChange: () => {},
    onOpenMonth: () => {},
    throughDate: "2026-03-12",
  };
  const purchase: Transaction = {
    id: "food", merchant: "午餐", category: "食品酒水", source: "manual",
    kind: "expense", amountCents: 1800, date: "2026-03-01T08:45", note: "",
  };
  function dailyChart(items: Transaction[], today = base.throughDate) {
    const points = buildDailySpendingTrend(items, "2026-03", today, base.selectedCategory);
    return renderToStaticMarkup(<SpendingTrend {...base} reviewMonth="2026-03" points={[]}
      daily={{ points, renderTransaction: item => item.merchant }} />);
  }
  it("opens the daily slider at the most recent expense or refund and keeps receipts collapsed", () => {
    const html = dailyChart([
      purchase,
      { ...purchase, id: "refund", kind: "refund", date: "2026-03-10T11:45" },
      { ...purchase, id: "income", kind: "income", date: "2026-03-11T06:00" },
    ]);
    expect(html).toContain('aria-pressed="true">按日');
    expect(html).toContain('aria-pressed="false">按月');
    expect(html).toContain('role="slider" aria-label="每日净支出"');
    expect(html).toContain('aria-valuemax="12" aria-valuenow="10"');
    expect(html).toContain("3月10日 周二");
    expect(html).toContain('class="review-day-readout" type="button" aria-expanded="false"');
    expect(html).toContain("1 笔");
    expect(html).toContain(formatMoney(-1800));
    expect(html).not.toContain("午餐");
    expect(html).not.toContain("按月净支出趋势图");
    expect(html).toContain('aria-label="趋势分类"');
  });

  it("keeps the first day visible even when a refund cancels an expense exactly", () => {
    const html = dailyChart([purchase, { ...purchase, id: "refund", kind: "refund" }], "2026-03-01");
    expect(html).toContain('aria-valuemax="1" aria-valuenow="1"');
    expect(html).toContain("2 笔");
    expect(html).toContain(formatMoney(0));
    expect(html).not.toMatch(/NaN|Infinity/);
  });

  it("keeps category and monthly controls available when the selected category has no spending", () => {
    const html = dailyChart([{ ...purchase, category: "交通出行" }]);
    expect(html).toContain("本月暂无符合条件的支出或退款");
    expect(html).not.toContain('role="slider"');
    expect(html).toContain('aria-label="趋势分类"');
    expect(html).toContain('aria-pressed="false">按月');
  });

  it("keeps the custom dates collapsed and the category selector available", () => {
    const html = renderToStaticMarkup(<SpendingTrend {...base} points={[]} />);
    const panelId = html.match(/aria-expanded="false" aria-controls="([^"]+)">筛选/)?.[1];
    expect(panelId).toBeDefined();
    expect(html).toContain(`id="${panelId}" class="review-trend-date-panel" hidden=""`);
    expect(html).toContain("起始月份");
    expect(html).toContain("结束月份");
    expect(html).toContain('value="2025-12"');
    expect(html).toContain('value="2026-03"');
    expect(html).toContain("应用区间");
    expect(html).toContain('aria-label="趋势分类"');
    expect(html).toContain('value="食品酒水" selected=""');
    expect(html.indexOf('aria-label="趋势分类"')).toBeGreaterThan(html.indexOf("</form></div>"));
  });

  it("leaves missing months unconnected and marks incomplete data", () => {
    const html = renderToStaticMarkup(<SpendingTrend {...base} points={[
      { month: "2025-12", amountCents: -2_000, isPartial: false },
      { month: "2026-01", amountCents: null, isPartial: false },
      { month: "2026-02", amountCents: 22_000, isPartial: false },
      { month: "2026-03", amountCents: 26_000, isPartial: true },
    ]} />);
    expect(html).toContain('data-month="2025-12" data-amount-cents="-2000"');
    expect(html).not.toContain('data-month="2026-01"');
    expect(html).not.toContain('data-from="2025-12"');
    expect(html).toContain('data-from="2026-02" data-to="2026-03"');
    expect(html).toContain("截至 12 日");
    expect(html).not.toContain("NaN");
  });

  it("marks the active review month within a custom range and offers a way to clear the range", () => {
    const html = renderToStaticMarkup(<SpendingTrend {...base} reviewMonth="2026-02" onResetRange={() => {}} points={[
      { month: "2026-02", amountCents: 22_000, isPartial: false },
      { month: "2026-03", amountCents: 26_000, isPartial: true },
    ]} />);
    expect(html).toContain("还原区间");
    expect(html).toContain("2025-12 至 2026-03");
    expect(html).toMatch(/data-month="2026-02"[^>]+aria-pressed="true"/);
    expect(html).toMatch(/<strong>¥220.00<\/strong>/);
    expect(html).not.toContain("查看该月复盘");
  });

  it("keeps a readable zero axis when a small refund is below zero", () => {
    const html = renderToStaticMarkup(<SpendingTrend {...base} points={[
      { month: "2026-02", amountCents: -1, isPartial: false },
      { month: "2026-03", amountCents: 100_000, isPartial: true },
    ]} />);
    expect(html.match(/class="review-trend-guide"/g)).toHaveLength(1);
    expect(html).toContain('data-amount-cents="-1"');
    expect(html).toContain('class="review-trend-zero"');
  });
});
