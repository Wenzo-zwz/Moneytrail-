import { describe, expect, it } from "vitest";
import { findEntries, initialFilter, groupByDay, spendingPulse } from "./dailyLedger";
import type { Transaction, TransactionKind } from "./ledger";

function entry(date: string, amountCents: number, kind: TransactionKind = "expense"): Transaction {
  return {
    id: date + kind, kind, date: date + "T00:01", category: "其他", source: "manual",
    merchant: "上海联劝公益基金会", note: "月捐", amountCents,
  };
}

describe("monthly overview", () => {
  it("accumulates net spending to today including refunds, with prior month cutoff", () => {
    const pulse = spendingPulse([
      entry("2025-12-01", 1500), entry("2025-12-06", 2400),
      entry("2026-01-01", 400), entry("2026-01-02", 1000, "refund"),
      entry("2026-01-03", 100000, "transfer"), entry("2026-01-03", 200000, "income"),
    ], "2026-01", "2026-01-04", []);
    expect(pulse).toEqual({ series: [0, 400, -600, -600, -600], change: -2100, period: "上月同期" });
  });

  it("compares complete archived months including month ends and leap days", () => {
    const history = [entry("2024-02-29", 900), entry("2024-03-31", 300)];
    expect(spendingPulse(history, "2024-03", "2026-01-01", [])).toMatchObject({ change: -600, period: "上月" });
    expect(spendingPulse(history, "2024-03", "2024-03-31", [])).toMatchObject({ change: -600, period: "上月同期" });
  });

  it("does not treat missing history or scheduled transactions as actual savings", () => {
    const history = [entry("2026-01-02", 600)];
    expect(spendingPulse(history, "2026-01", "2026-01-02", [])?.change).toBeNull();
    expect(spendingPulse(history, "2026-01", "2026-01-02", ["2025-12"])?.change).toBe(600);
    expect(spendingPulse(history, "2026-01", "2026-01-01", ["2025-12"])).toBeNull();
    expect(spendingPulse(history, "2026-02", "2026-01-01", [])).toBeNull();
    expect(spendingPulse(history, "2026-02", "2026-02-22", [])).toBeNull();
  });
});

describe("ledger search and daily totals", () => {
  const entries = [
    { ...entry("2026-01-04", 100), subcategory: "公益捐款" },
    entry("2026-01-04", 350, "refund"),
    entry("2026-01-04", 10000, "transfer"),
    { ...entry("2025-12-02", 70000, "income"), subcategory: "工资" },
  ];

  it("matches exact decimal money in cents, free text, and income categories", () => {
    expect(findEntries(entries, { ...initialFilter, query: " 1.00 " })).toEqual([entries[0]]);
    expect(findEntries(entries, { ...initialFilter, query: "￥3.5" })).toEqual([entries[1]]);
    expect(findEntries(entries, { ...initialFilter, query: "公益捐款" })).toEqual([entries[0]]);
    expect(findEntries(entries, { ...initialFilter, query: "工资" })).toEqual([entries[3]]);
  });

  it("sums only the selected expenses and refunds even when transfers have a legacy category", () => {
    const { days, totals } = groupByDay(findEntries(entries, { ...initialFilter, category: "其他", query: "月捐" }));
    expect(totals).toEqual({ netCents: -250, incomeCents: 0, transfers: 0, hasSpending: true });
    expect(days).toEqual([{ date: "2026-01-04", entries: entries.slice(0, 2), totals }]);
  });

  it("keeps the written date at midnight, separates income and never counts transfers as spending", () => {
    const { days, totals } = groupByDay(entries);
    expect(days.map(day => day.date)).toEqual(["2026-01-04", "2025-12-02"]);
    expect(totals).toEqual({ netCents: -250, incomeCents: 70000, transfers: 1, hasSpending: true });
    expect(days[1].totals.hasSpending).toBe(false);
    expect(groupByDay([]).days).toEqual([]);
  });
});
