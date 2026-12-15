import { describe, expect, it } from "vitest";
import type { Transaction } from "./ledger";
import { buildBudgetReview } from "./reviewBudget";
import { billChangePercent, buildAnnualBill, buildDailySpendingTrend, buildSpendingMix, buildSpendingTrend, defaultTrendRange, findLargestReviewChange } from "./reviewSpending";

function transaction(id: string, date: string, amountCents: number, overrides: Partial<Transaction> = {}): Transaction {
  return {
    id, date: date + "T18:00", amountCents, kind: "expense", merchant: "示例商户",
    category: "食品酒水", source: "manual", note: "", ...overrides,
  };
}

describe("annual bill", () => {
  it("compares the active year through today with the same dates one year earlier", () => {
    const transactions = [
      transaction("prior-january", "2025-01-01", 5000),
      transaction("prior-refund", "2025-03-10", 500, { kind: "refund" }),
      transaction("prior-later", "2025-03-11", 9000),
      transaction("prior-income", "2025-01-01", 20000, { kind: "income" }),
      transaction("active-expense", "2026-01-01", 1600, { category: "待分类" }),
      transaction("active-refund", "2026-02-15", 600, { kind: "refund" }),
      transaction("active-income", "2026-03-10", 3500, { kind: "income" }),
      transaction("active-transfer", "2026-03-10", 7000, { kind: "transfer" }),
      transaction("active-later", "2026-03-11", 11000),
    ];

    expect(buildAnnualBill(transactions, 2026, "2026-03-10")).toEqual({
      netCents: 1000, incomeCents: 3500, priorNetCents: 4500, hasRecords: true, isYearToDate: true,
    });
  });

  it("clamps February 29 to February 28 for the prior-year cutoff", () => {
    const transactions = [
      transaction("prior-28", "2023-02-28", 700),
      transaction("prior-march", "2023-03-01", 900),
      transaction("active-29", "2024-02-29", 120),
      transaction("active-march", "2024-03-01", 150),
    ];
    expect(buildAnnualBill(transactions, 2024, "2024-02-29")).toMatchObject({ netCents: 120, priorNetCents: 700 });
  });

  it("compares complete historical years, including net refunds received at year-end", () => {
    const transactions = [
      transaction("older", "2023-12-31", 3000),
      transaction("prior-refund", "2024-12-31", 400, { kind: "refund" }),
      transaction("selected-expense", "2025-12-30", 900),
      transaction("selected-refund", "2025-12-31", 1200, { kind: "refund" }),
      transaction("selected-income", "2025-12-31", 4000, { kind: "income" }),
      transaction("active", "2026-01-01", 2000),
    ];
    expect(buildAnnualBill(transactions, 2025, "2026-01-05")).toEqual({
      netCents: -300, incomeCents: 4000, priorNetCents: -400, hasRecords: true, isYearToDate: false,
    });
  });

  it("distinguishes unrecorded comparisons from known zero net spending", () => {
    const later = transaction("later", "2025-08-02", 1000);
    expect(buildAnnualBill([later], 2026, "2026-06-12", ["2025-08", "2024-06"])).toMatchObject({ priorNetCents: null });
    expect(buildAnnualBill([later], 2026, "2026-06-12", ["2025-06"])).toMatchObject({ priorNetCents: 0 });
    expect(buildAnnualBill([], 2025, "2026-06-12", ["2024-12"])).toMatchObject({ priorNetCents: 0 });
    const recorded = transaction("recorded", "2025-06-12", 1000, { kind: "transfer" });
    expect(buildAnnualBill([recorded], 2026, "2026-06-12")).toMatchObject({ priorNetCents: 0 });

    const future = transaction("future", "2026-06-13", 1000);
    const prior = transaction("prior", "2025-01-01", 400);
    expect(buildAnnualBill([prior, future], 2026, "2026-06-12", ["2026-07"])).toMatchObject({
      netCents: 0, priorNetCents: 400, hasRecords: false,
    });
    expect(buildAnnualBill([prior, future], 2026, "2026-06-12", ["2026-06"])).toMatchObject({
      netCents: 0, priorNetCents: 400, hasRecords: true,
    });
  });

  it("does not compare a future or invalid calendar year", () => {
    const empty = { netCents: 0, incomeCents: 0, priorNetCents: null, hasRecords: false, isYearToDate: false };
    expect(buildAnnualBill([transaction("active", "2026-06-01", 500)], 2027, "2026-06-12")).toEqual(empty);
    expect(buildAnnualBill([], 2026, "2026-02-29")).toEqual(empty);
    expect(buildAnnualBill([], 0, "2026-06-12")).toEqual(empty);
  });

  it("computes signed percent changes only with a positive comparison baseline", () => {
    expect(billChangePercent(2500, 2000)).toBe(25);
    expect(billChangePercent(1500, 2000)).toBe(-25);
    expect(billChangePercent(2000, 2000)).toBe(0);
    expect(billChangePercent(-500, 2000)).toBe(-125);
    expect(billChangePercent(2000, null)).toBeNull();
    expect(billChangePercent(2000, 0)).toBeNull();
    expect(billChangePercent(2000, -500)).toBeNull();
  });
});

describe("review spending mix", () => {
  it("uses original expenses through the selected day and groups normalized primary categories", () => {
    const transactions = [
      transaction("food", "2026-11-01", 1200, { subcategory: "外卖" }),
      transaction("legacy", "2026-11-22", 500, { category: "餐饮" }),
      transaction("pending", "2026-11-12", 2000, { category: "待分类" }),
      transaction("refund", "2026-11-08", 200, { kind: "refund" }),
      transaction("transfer", "2026-11-08", 10000, { kind: "transfer" }),
      transaction("income", "2026-11-08", 10000, { kind: "income" }),
      transaction("future", "2026-11-23", 9000),
      transaction("outside", "2026-10-31", 8000),
    ];

    expect(buildSpendingMix(transactions, "2026-11", "2026-11-22")).toEqual([
      { category: "待分类", amountCents: 2000 },
      { category: "食品酒水", amountCents: 1700 },
    ]);
  });

  it("returns no slices when the period contains refunds only", () => {
    const refund = transaction("refund", "2026-11-02", 2000, { kind: "refund" });
    expect(buildSpendingMix([refund], "2026-11", "2026-11-22")).toEqual([]);
  });
});

describe("daily spending trend", () => {
  it("groups actual expenses and refunds by local date in reverse time order without accumulating earlier days", () => {
    const transactions = [
      transaction("prior", "2026-11-30", 750),
      transaction("food", "2026-12-01", 1000, { date: "2026-12-01T00:01" }),
      transaction("refund", "2026-12-01", 100, { kind: "refund" }),
      transaction("transfer", "2026-12-02", 20000, { kind: "transfer" }),
      transaction("income", "2026-12-02", 50000, { kind: "income" }),
      transaction("late-refund", "2026-12-03", 600, { kind: "refund" }),
      transaction("future", "2026-12-05", 900),
    ];
    const points = buildDailySpendingTrend(transactions, "2026-12", "2026-12-04", null);
    expect(points.map(day => day.amountCents)).toEqual([900, 0, -600, 0]);
    expect(points.map(day => day.items.map(item => item.id))).toEqual([["refund", "food"], [], ["late-refund"], []]);
    expect(points[0].date).toBe("2026-12-01");
    expect(points[3].date).toBe("2026-12-04");
  });

  it("agrees with the monthly net and receipt list for a normalized category in a finished leap month", () => {
    const transactions = [
      transaction("legacy", "2024-02-01", 1600, { category: "餐饮" }),
      transaction("other", "2024-02-01", 5000, { category: "交通出行" }),
      transaction("refund", "2024-02-29", 2000, { kind: "refund" }),
      transaction("next", "2024-03-01", 300),
    ];
    const points = buildDailySpendingTrend(transactions, "2024-02", "2024-03-01", "食品酒水");
    const month = buildSpendingTrend(transactions, { startMonth: "2024-02", endMonth: "2024-02" }, "2024-03-01", "食品酒水");
    expect(points).toHaveLength(29);
    expect(points[28]).toMatchObject({ date: "2024-02-29", amountCents: -2000 });
    expect(points.flatMap(day => day.items.map(item => item.id))).toEqual(["legacy", "refund"]);
    expect(points.reduce((sum, day) => sum + day.amountCents, 0)).toBe(month[0].amountCents);
  });

  it("includes only elapsed dates and never fabricates points in a future or invalid month", () => {
    expect(buildDailySpendingTrend([], "2026-12", "2026-12-01", null)).toEqual([
      { date: "2026-12-01", amountCents: 0, items: [] },
    ]);
    expect(buildDailySpendingTrend([], "2026-12", "2026-11-30", null)).toEqual([]);
    expect(buildDailySpendingTrend([], "2026-02", "2026-02-29", null)).toEqual([]);
    expect(buildDailySpendingTrend([], "2026-13", "2027-01-01", null)).toEqual([]);
  });
});

describe("review spending trend", () => {
  it("defaults to the selected month and five predecessors, respecting the current month and calendar lower bound", () => {
    expect(defaultTrendRange("2026-02", "2026-11-22")).toEqual({ startMonth: "2025-09", endMonth: "2026-02" });
    expect(defaultTrendRange("2027-01", "2026-11-22")).toEqual({ startMonth: "2026-06", endMonth: "2026-11" });
    expect(defaultTrendRange("2000-02", "2026-11-22")).toEqual({ startMonth: "2000-01", endMonth: "2000-02" });
  });

  it("spans years and distinguishes an unrecorded month from a zero value", () => {
    const transactions = [
      transaction("dec", "2025-12-31", 500, { category: "餐饮" }),
      transaction("jan", "2026-01-01", 1000, { category: "居住与家用" }),
      transaction("apr-expense", "2026-04-05", 250),
      transaction("apr-refund", "2026-04-06", 250, { kind: "refund" }),
      transaction("may-refund", "2026-05-01", 150, { kind: "refund" }),
      transaction("may-beyond", "2026-05-10", 900),
      transaction("jun", "2026-06-01", 700),
    ];
    const range = { startMonth: "2025-12", endMonth: "2026-06" };

    expect(buildSpendingTrend(transactions, range, "2026-05-08", "食品酒水", ["2026-03"])).toEqual([
      { month: "2025-12", amountCents: 500, isPartial: false },
      { month: "2026-01", amountCents: 0, isPartial: false },
      { month: "2026-02", amountCents: null, isPartial: false },
      { month: "2026-03", amountCents: 0, isPartial: false },
      { month: "2026-04", amountCents: 0, isPartial: false },
      { month: "2026-05", amountCents: -150, isPartial: true },
    ]);
  });

  it("lets all categories include uncategorized expenses and excludes income and transfers from spending", () => {
    const transactions = [
      transaction("food", "2026-10-01", 3000),
      transaction("pending", "2026-10-10", 2000, { category: "待分类" }),
      transaction("transfer", "2026-10-15", 10000, { kind: "transfer" }),
      transaction("income", "2026-10-20", 20000, { kind: "income" }),
      transaction("refund", "2026-10-31", 1500, { kind: "refund" }),
    ];
    const range = { startMonth: "2026-10", endMonth: "2026-10" };

    expect(buildSpendingTrend(transactions, range, "2026-11-22", null)).toEqual([
      { month: "2026-10", amountCents: 3500, isPartial: false },
    ]);
  });

  it("returns no points for incomplete, inverted, or entirely future ranges", () => {
    expect(buildSpendingTrend([], { startMonth: "", endMonth: "2026-10" }, "2026-11-22", null)).toEqual([]);
    expect(buildSpendingTrend([], { startMonth: "2026-10", endMonth: "2026-03" }, "2026-11-22", null)).toEqual([]);
    expect(buildSpendingTrend([], { startMonth: "2026-12", endMonth: "2027-02" }, "2026-11-22", null)).toEqual([]);
  });
});

describe("review's largest classified change", () => {
  it("finds the primary category and a contributing detail moving in the direction of the total", () => {
    const transactions = [
      transaction("food-old", "2026-10-03", 500, { subcategory: "外卖" }),
      transaction("food-new", "2026-11-03", 1200, { subcategory: "外卖" }),
      transaction("snacks", "2026-11-03", 200, { subcategory: "零食饮料" }),
      transaction("housing-old", "2026-10-04", 2000, { category: "居住与家用" }),
      transaction("housing-new", "2026-11-04", 800, { category: "居住与家用" }),
      transaction("pending", "2026-11-06", 1800, { category: "待分类" }),
    ];
    const { rows } = buildBudgetReview(transactions, [], "2026-11", "2026-11-22");

    expect(findLargestReviewChange(rows, 1500)).toEqual({
      category: "食品酒水", deltaCents: 900, detail: { subcategory: "外卖", deltaCents: 700 },
    });
    expect(findLargestReviewChange(rows, 0)).toEqual({ category: "居住与家用", deltaCents: -1200 });
  });

  it("omits a classified driver when the only movement in the total direction is uncategorized", () => {
    const transactions = [
      transaction("food-old", "2026-10-03", 500),
      transaction("food-new", "2026-11-03", 300),
      transaction("pending", "2026-11-06", 1000, { category: "待分类" }),
    ];
    const { rows } = buildBudgetReview(transactions, [], "2026-11", "2026-11-22");
    expect(findLargestReviewChange(rows, 800)).toBeUndefined();
  });
});
