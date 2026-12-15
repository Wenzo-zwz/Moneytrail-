import { IncomeEye, useIncomePrivacy } from "./IncomePrivacy";
import { useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowUpToLine, Ellipsis, Search, SearchX, SlidersHorizontal, Upload, X } from "lucide-react";
import { CATEGORIES, formatMoney, type Transaction } from "../lib/ledger";
import { findEntries, groupByDay, initialFilter, type DisplayTotals, type LedgerFilter, type LedgerKind } from "../lib/dailyLedger";

const dayFormat = new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric", weekday: "short", timeZone: "UTC" });
const dayLimit = 31;

function Totals({ totals, daily = false }: { totals: DisplayTotals; daily?: boolean }) {
  const { locked } = useIncomePrivacy();
  const { hasSpending, incomeCents, netCents, transfers } = totals;
  return <>
    {hasSpending && <span>净支出 {formatMoney(netCents)}</span>}
    {incomeCents > 0 && <span>收入 {locked ? "••••••" : formatMoney(incomeCents)}</span>}
    {transfers > 0 && !hasSpending && !incomeCents && daily && <span>转账 {transfers} 笔</span>}
  </>;
}

export function LedgerActions({ hasEntries, onCapture, onExport }: {
  hasEntries: boolean;
  onCapture: () => void;
  onExport: () => void;
}) {
  return <div className="transaction-list-actions">
    <button className="button ghost small" type="button" onClick={onCapture} aria-label="导入与补录"><Upload size={16} aria-hidden="true" /><span>导入与补录</span></button>
    <details className="transaction-list-more" onKeyDown={e => { if (e.key === "Escape") e.currentTarget.open = false; }} onBlur={e => {
      if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false;
    }}>
      <summary className="button ghost small"><span className="sr-only">更多操作</span><Ellipsis size={19} aria-hidden="true" /></summary>
      <div>
        <button className="button secondary small" type="button" disabled={!hasEntries} onClick={e => { onExport(); e.currentTarget.closest("details")?.removeAttribute("open"); }}>
          <ArrowUpToLine size={16} aria-hidden="true" />导出本月
        </button>
      </div>
    </details>
  </div>;
}

type Props = {
  allEntries: Transaction[];
  monthEntries: Transaction[];
  month: string;
  today: string;
  filter: LedgerFilter;
  onFilter: (value: LedgerFilter) => void;
  expanded: boolean;
  onExpand: (value: boolean) => void;
  renderEntry: (t: Transaction) => ReactNode;
};

export default function LedgerList({
  allEntries, monthEntries, month, today, filter, onFilter, expanded, onExpand, renderEntry,
}: Props) {
  const { locked } = useIncomePrivacy();
  const { category, kind, query, allMonths } = filter;
  const hasQuery = !!query.trim();
  const filtersActive = category !== "全部" || kind !== "全部";
  const search = useRef<HTMLInputElement>(null);
  const [limit, setLimit] = useState(dayLimit);
  const matches = useMemo(() => {
    const source = allMonths ? allEntries : monthEntries;
    // Exclude income before matching so neither text nor exact amounts can be probed through counts.
    const entries = findEntries(locked && hasQuery ? source.filter(t => t.kind !== "income") : source, filter);
    return allMonths ? entries.sort((a, b) => b.date.localeCompare(a.date)) : entries;
  }, [allEntries, monthEntries, filter, allMonths, locked, hasQuery]);
  const { days, totals } = useMemo(() => groupByDay(matches), [matches]);
  function update(partial: Partial<LedgerFilter>) {
    setLimit(dayLimit);
    onFilter({ ...filter, ...partial });
  }
  function clearAll() {
    onFilter(initialFilter);
    onExpand(false);
    setLimit(dayLimit);
  }
  return <section className="panel ledger-panel" aria-label="账目列表">
    <div className="filter-row">
      <div className="search-field">
        <Search size={18} aria-hidden="true" />
        <input ref={search} aria-label="搜索商户、金额或备注" placeholder="搜商户、金额、备注" value={query}
          onChange={e => update({ query: e.target.value, allMonths: !!e.target.value.trim() && allMonths })}
          onKeyDown={e => {
            if (e.key === "Escape" && !e.nativeEvent.isComposing) update({ query: "", allMonths: false });
          }} />
        {query && <button className="clear-search" type="button" aria-label="清空搜索"
          onClick={() => { update({ query: "", allMonths: false }); search.current?.focus(); }}><X size={16} /></button>}
      </div>
      <button type="button" className={`button small ${filtersActive || expanded ? "secondary" : "ghost"}`}
        aria-expanded={expanded} aria-controls={expanded ? "ledger-filters" : undefined} onClick={() => onExpand(!expanded)}>
        <SlidersHorizontal size={16} aria-hidden="true" />{filtersActive ? "已筛选" : "筛选"}
      </button>
    </div>
    {expanded && <div className="transaction-filter-fields" id="ledger-filters">
      <select aria-label="筛选记录类型" value={kind} onChange={e => {
        const value = e.target.value as LedgerKind;
        update({ kind: value, category: value === "income" || value === "transfer" ? "全部" : category });
      }}>
        <option value="全部">全部类型</option>
        <option value="spending">支出与退款</option>
        <option value="expense">支出</option>
        <option value="refund">退款</option>
        <option value="transfer">转账 / 充值 / 还款</option>
        <option value="income">收入</option>
      </select>
      <select aria-label="筛选分类" value={category} disabled={kind === "income" || kind === "transfer"} onChange={e => update({ category: e.target.value })}>
        <option value="全部">全部分类</option>
        {CATEGORIES.map(c => <option key={c}>{c}</option>)}
      </select>
    </div>}
    {hasQuery && <div className="ledger-scope">
      <button type="button" aria-pressed={!allMonths} onClick={() => update({ allMonths: false })}>{Number(month.slice(-2))} 月</button>
      <button type="button" aria-pressed={allMonths} onClick={() => update({ allMonths: true })}>全部月份</button>
    </div>}
    <div className="ledger-summary">
      <p className="ledger-totals" role="status">
        <strong>{hasQuery || filtersActive ? "找到 " : ""}{matches.length} 笔{hasQuery || filtersActive ? "" : "记录"}</strong>
        <Totals totals={totals} />
        {locked && hasQuery && <span>搜索已排除收入</span>}
        <IncomeEye />
      </p>
      {filtersActive && <button className="button ghost small" type="button" onClick={() => { update({ category: "全部", kind: "全部" }); onExpand(false); }}>
        清除筛选
      </button>}
    </div>
    {matches.length > 0 ? <div className="transaction-list">
      {days.slice(0, limit).map(({ date, entries, totals }) => <section key={date} className="ledger-day">
        <div className="ledger-day-heading">
          <h3><time dateTime={date}>{date === today ? "今天" : (allMonths ? date.slice(0, 4) + "年" : "") + dayFormat.format(new Date(date)).replace("周", " 周")}</time></h3>
          {entries.length > 1 && <p className="ledger-totals"><Totals totals={totals} daily /></p>}
        </div>
        {entries.map(renderEntry)}
      </section>)}
      {days.length > limit && <button className="button secondary small" type="button" onClick={() => setLimit(limit + dayLimit)}>显示更早的账目</button>}
    </div> : <div className="empty-state">
      <SearchX size={28} aria-hidden="true" />
      <h3 className="empty-title">{filtersActive || hasQuery ? "没有找到符合条件的记录" : "这个月还没有记录"}</h3>
      {(filtersActive || hasQuery) && <button className="button secondary small" type="button" onClick={clearAll}>查看整月账目</button>}
    </div>}
  </section>;
}
