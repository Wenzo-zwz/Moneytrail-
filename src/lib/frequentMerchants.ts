import { EXPENSE_DETAILS } from "./expenseCategories";
import { isValidLocalDateTime, normalizeTransactionCategory, type Transaction } from "./ledger";
import { canRememberMerchant, merchantKey } from "./merchantClassification";

type Shortcut = Pick<Transaction, "merchant" | "category" | "subcategory">;
type Group = { count: number; latest: string; shortcut: Shortcut };

/** Only suggest repeat purchases whose classifications agree in the last 90 calendar days. */
export function frequentMerchants(transactions: readonly Transaction[], now: string): Shortcut[] {
  if (!isValidLocalDateTime(now)) return [];
  // Use the written calendar date, independent of the device's daylight saving rules.
  const start = new Date(now.slice(0, 10));
  start.setUTCDate(start.getUTCDate() - 89);
  const since = start.toISOString().slice(0, 10);
  const groups = new Map<string, Group | null>();
  for (const transaction of transactions) {
    const { merchant, date, kind } = transaction;
    if (kind !== "expense" || date < since || date > now || !canRememberMerchant(merchant)) continue;
    const key = merchantKey(merchant);
    const group = groups.get(key);
    if (group === null || /群付款|AA收款|代收|代付|本人账户|^扫码付款$/i.test(key)) continue;
    const { category, subcategory = "未细分" } = normalizeTransactionCategory(transaction);
    if (!EXPENSE_DETAILS[category] || (group && (group.shortcut.category !== category || group.shortcut.subcategory !== subcategory))) {
      groups.set(key, null);
      continue;
    }
    if (group && date <= group.latest) {
      group.count++;
      continue;
    }
    // Strip only delimited payment prefixes, not the first word of a shop name.
    const normalized = merchant.normalize("NFKC").trim();
    const prefix = normalized.slice(0, -key.length);
    const name = /[-—:\s]$/.test(prefix) ? normalized.slice(-key.length) : merchant.trim();
    if (name.length > 150 || merchantKey(name) !== key || !canRememberMerchant(name)) {
      groups.set(key, null);
      continue;
    }
    groups.set(key, {
      count: (group?.count ?? 0) + 1, latest: date,
      shortcut: { merchant: name, category, subcategory },
    });
  }
  return [...groups.values()]
    .filter((group): group is Group => group !== null && group.count >= 2)
    .sort((a, b) => b.count - a.count || b.latest.localeCompare(a.latest))
    .slice(0, 3)
    .map(group => group.shortcut);
}
