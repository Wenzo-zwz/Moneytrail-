import { incomeCategoryLabel } from "./incomeCategories";
import { parseAmount, type Transaction, type TransactionKind } from "./ledger";
import { reviewPeriod } from "./reviewBudget";

export type LedgerKind = TransactionKind | "全部" | "spending";
export type LedgerFilter = {
  query: string;
  category: string;
  kind: LedgerKind;
  allMonths: boolean;
};

export const initialFilter: LedgerFilter = { query: "", category: "全部", kind: "全部", allMonths: false };

export function isSpending(t: Transaction) {
  return t.kind === "expense" || t.kind === "refund";
}

function spending(t: Transaction) {
  return t.kind === "expense" ? t.amountCents : t.kind === "refund" ? -t.amountCents : 0;
}

export function findEntries(entries: Transaction[], { query, category, kind }: LedgerFilter) {
  const keyword = query.trim().toLowerCase();
  const amount = parseAmount(keyword);
  return entries.filter(t => {
    if (category !== "全部" && (t.category !== category || !isSpending(t))) return false;
    if (kind !== "全部" && !(kind === "spending" ? isSpending(t) : t.kind === kind)) return false;
    if (!keyword || amount === t.amountCents) return true;
    const detail = t.kind === "income" ? incomeCategoryLabel(t.subcategory)
      : [t.kind === "transfer" ? "转账" : "", t.category, t.subcategory || "未细分"].join(" ");
    return [t.merchant, t.note, detail, t.platform].join(" ").toLowerCase().includes(keyword);
  });
}

function emptyTotals() {
  return { netCents: 0, incomeCents: 0, transfers: 0, hasSpending: false };
}

export type DisplayTotals = ReturnType<typeof emptyTotals>;
function addEntry(totals: DisplayTotals, item: Transaction) {
  if (item.kind === "income") totals.incomeCents += item.amountCents;
  else if (item.kind === "transfer") totals.transfers++;
  else {
    totals.netCents += spending(item);
    totals.hasSpending = true;
  }
}

/** Entries have already been sorted newest first. Preserve the ledger's local wall clock. */
export function groupByDay(entries: Transaction[]) {
  const totals = emptyTotals();
  const days: { date: string; entries: Transaction[]; totals: DisplayTotals }[] = [];
  for (const entry of entries) {
    const date = entry.date.slice(0, 10);
    let day = days.at(-1);
    if (!day || day.date !== date) {
      day = { date, entries: [], totals: emptyTotals() };
      days.push(day);
    }
    day.entries.push(entry);
    addEntry(day.totals, entry);
    addEntry(totals, entry);
  }
  return { days, totals };
}

/** A missing period is distinct from a reconciled month with zero spending. */
export function spendingPulse(entries: Transaction[], month: string, today: string, checked: readonly string[]) {
  if (month > today.slice(0, 7)) return null;
  const { priorMonth, priorThrough, currentThrough, isMonthToDate } = reviewPeriod(month, today);
  const daily = Array<number>(Number(currentThrough.slice(-2)) + 1).fill(0);
  let hasCurrent = checked.includes(month);
  let hasPrior = checked.includes(priorMonth);
  let prior = 0;
  let hasSpending = false;
  for (const entry of entries) {
    const day = entry.date.slice(0, 10);
    if (day.startsWith(month)) {
      // The ledger includes future-dated entries. Never compare that total with a partial month.
      if (day > currentThrough) return null;
      hasCurrent = true;
      hasSpending ||= isSpending(entry);
      daily[Number(day.slice(-2))] += spending(entry);
    } else if (day.startsWith(priorMonth) && day <= priorThrough) {
      hasPrior = true;
      prior += spending(entry);
    }
  }
  if (!hasCurrent) return null;
  for (let i = 1; i < daily.length; i++) daily[i] += daily[i - 1];
  return {
    series: hasSpending ? daily : [],
    change: hasPrior ? daily[daily.length - 1] - prior : null,
    period: isMonthToDate ? "上月同期" : "上月",
  };
}
