import { EXPENSE_CATEGORIES, normalizeExpenseCategory } from "./expenseCategories";
import { isValidLocalDateTime, type Transaction } from "./ledger";
import { reviewPeriod, type BudgetReviewRow } from "./reviewBudget";

export type SpendingSlice = { category: string; amountCents: number };
export type ReviewTrendRange = { startMonth: string; endMonth: string };
export type TrendPoint = { month: string; amountCents: number | null; isPartial: boolean };
export type DailyTrendPoint = { date: string; amountCents: number; items: Transaction[] };
export type AnnualBill = {
  netCents: number;
  incomeCents: number;
  priorNetCents: number | null;
  hasRecords: boolean;
  isYearToDate: boolean;
};

type ReviewChange = {
  category: string;
  deltaCents: number;
  detail?: { subcategory: string; deltaCents: number };
};

export const MIN_TREND_MONTH = "2000-01";
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

function isTrendMonth(month: string): boolean {
  return MONTH.test(month) && month >= MIN_TREND_MONTH;
}

function monthIndex(month: string): number {
  const [year, number] = month.split("-").map(Number);
  return year * 12 + number - 1;
}

function formatMonth(index: number): string {
  const year = Math.floor(index / 12);
  const number = String(index % 12 + 1).padStart(2, "0");
  return year + "-" + number;
}

export function defaultTrendRange(selectedMonth: string, today: string): ReviewTrendRange {
  const currentMonth = today.slice(0, 7);
  const latestMonth = isTrendMonth(currentMonth) ? currentMonth : MIN_TREND_MONTH;
  const endMonth = isTrendMonth(selectedMonth) && selectedMonth < latestMonth ? selectedMonth : latestMonth;
  const startIndex = Math.max(monthIndex(MIN_TREND_MONTH), monthIndex(endMonth) - 5);
  return { startMonth: formatMonth(startIndex), endMonth };
}

export function buildAnnualBill(
  transactions: readonly Transaction[], year: number, today: string, checkedMonths: readonly string[] = [],
): AnnualBill {
  const currentYear = Number(today.slice(0, 4));
  if (!isValidLocalDateTime(`${today}T00:00`) || !Number.isInteger(year) || year < 1 || year > currentYear) {
    return { netCents: 0, incomeCents: 0, priorNetCents: null, hasRecords: false, isYearToDate: false };
  }

  const selectedYear = String(year).padStart(4, "0");
  const priorYear = String(year - 1).padStart(4, "0");
  const isYearToDate = year === currentYear;
  const through = isYearToDate ? today : `${selectedYear}-12-31`;
  let priorThrough = `${priorYear}-12-31`;
  if (isYearToDate && year > 1) {
    priorThrough = `${priorYear}${today.slice(4)}`;
    // The only calendar day that may not exist in the previous year is February 29.
    if (!isValidLocalDateTime(`${priorThrough}T00:00`)) priorThrough = `${priorYear}-02-28`;
  }

  function hasCheckedMonth(periodYear: string, cutoff: string) {
    const throughMonth = cutoff.slice(0, 7);
    return checkedMonths.some(month => MONTH.test(month) && month.startsWith(`${periodYear}-`) && month <= throughMonth);
  }
  let hasRecords = hasCheckedMonth(selectedYear, through);
  let hasPrior = year > 1 && hasCheckedMonth(priorYear, priorThrough);
  let netCents = 0;
  let incomeCents = 0;
  let priorNetCents = 0;
  for (const transaction of transactions) {
    const date = transaction.date.slice(0, 10);
    const { kind, amountCents } = transaction;
    const net = kind === "expense" ? amountCents : kind === "refund" ? -amountCents : 0;
    if (date.startsWith(`${selectedYear}-`) && date <= through) {
      hasRecords = true;
      netCents += net;
      if (kind === "income") incomeCents += amountCents;
    } else if (year > 1 && date.startsWith(`${priorYear}-`) && date <= priorThrough) {
      priorNetCents += net;
      hasPrior = true;
    }
  }

  return { netCents, incomeCents, priorNetCents: hasPrior ? priorNetCents : null, hasRecords, isYearToDate };
}

export function billChangePercent(netCents: number, priorNetCents: number | null): number | null {
  return priorNetCents === null || priorNetCents <= 0 ? null : (netCents - priorNetCents) / priorNetCents * 100;
}

export function buildSpendingMix(
  transactions: readonly Transaction[], month: string, through: string,
): SpendingSlice[] {
  const amounts = new Map<string, number>();
  const monthPrefix = month + "-";
  for (const transaction of transactions) {
    if (transaction.kind !== "expense" || transaction.amountCents <= 0
      || !transaction.date.startsWith(monthPrefix) || transaction.date.slice(0, 10) > through) continue;
    const { category } = normalizeExpenseCategory(transaction);
    amounts.set(category, (amounts.get(category) ?? 0) + transaction.amountCents);
  }

  return EXPENSE_CATEGORIES
    .filter(category => amounts.has(category))
    .map(category => ({ category, amountCents: amounts.get(category)! }))
    .sort((left, right) => right.amountCents - left.amountCents);
}

function matchesSpending(transaction: Transaction, category: string | null) {
  return (transaction.kind === "expense" || transaction.kind === "refund")
    && (category === null || normalizeExpenseCategory(transaction).category === category);
}

export function buildDailySpendingTrend(
  transactions: readonly Transaction[], month: string, today: string, category: string | null,
): DailyTrendPoint[] {
  if (!isTrendMonth(month) || month > today.slice(0, 7) || !isValidLocalDateTime(today + "T00:00")) return [];
  const { currentThrough } = reviewPeriod(month, today);
  const days = Array.from({ length: Number(currentThrough.slice(8)) }, (_, index): DailyTrendPoint => ({
    date: `${month}-${String(index + 1).padStart(2, "0")}`, amountCents: 0, items: [],
  }));
  for (const transaction of transactions) {
    const date = transaction.date.slice(0, 10);
    if (!date.startsWith(month + "-") || date > currentThrough || !matchesSpending(transaction, category)) continue;
    const day = days[Number(date.slice(8)) - 1];
    if (!day) continue;
    day.amountCents += transaction.kind === "expense" ? transaction.amountCents : -transaction.amountCents;
    day.items.push(transaction);
  }
  for (const day of days) day.items.sort((a, b) => b.date.localeCompare(a.date));
  return days;
}

export function buildSpendingTrend(
  transactions: readonly Transaction[],
  { startMonth, endMonth }: ReviewTrendRange,
  today: string,
  category: string | null,
  checkedMonths: readonly string[] = [],
): TrendPoint[] {
  if (!isTrendMonth(startMonth) || !isTrendMonth(endMonth) || !isValidLocalDateTime(today + "T00:00")) return [];
  const currentMonth = today.slice(0, 7);
  const lastMonth = endMonth < currentMonth ? endMonth : currentMonth;
  if (startMonth > lastMonth) return [];

  const totals = new Map<string, number>();
  for (const transaction of transactions) {
    const month = transaction.date.slice(0, 7);
    if (month < startMonth || month > lastMonth || transaction.date.slice(0, 10) > today) continue;
    let sum = totals.get(month) ?? 0;
    if (matchesSpending(transaction, category)) {
      sum += transaction.kind === "expense" ? transaction.amountCents : -transaction.amountCents;
    }
    // A recorded month may have zero spending, including for a selected category.
    totals.set(month, sum);
  }

  const checked = new Set(checkedMonths);
  const points: TrendPoint[] = [];
  const endIndex = monthIndex(lastMonth);
  for (let index = monthIndex(startMonth); index <= endIndex; index++) {
    const month = formatMonth(index);
    points.push({
      month,
      amountCents: totals.get(month) ?? (checked.has(month) ? 0 : null),
      isPartial: month === currentMonth,
    });
  }
  return points;
}

function largestMovement(rows: readonly BudgetReviewRow[], direction: number) {
  let largest: { row: BudgetReviewRow; deltaCents: number } | undefined;
  for (const row of rows) {
    const deltaCents = row.currentNetCents - row.priorNetCents;
    if (!deltaCents || (direction !== 0 && Math.sign(deltaCents) !== direction)) continue;
    if (!largest || Math.abs(deltaCents) > Math.abs(largest.deltaCents)) largest = { row, deltaCents };
  }
  return largest;
}

export function findLargestReviewChange(rows: readonly BudgetReviewRow[], netDeltaCents: number): ReviewChange | undefined {
  const categories: readonly string[] = EXPENSE_CATEGORIES;
  const classified = rows.filter(row => !row.subcategory && row.category !== "待分类" && categories.includes(row.category));
  const largest = largestMovement(classified, Math.sign(netDeltaCents));
  if (!largest) return undefined;
  const { category } = largest.row;
  const detail = largestMovement(
    rows.filter(row => row.category === category && row.subcategory),
    Math.sign(largest.deltaCents),
  );
  return {
    category, deltaCents: largest.deltaCents,
    ...(detail?.row.subcategory ? { detail: { subcategory: detail.row.subcategory, deltaCents: detail.deltaCents } } : {}),
  };
}
