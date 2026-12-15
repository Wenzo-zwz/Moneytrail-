import { IncomeEye, useIncomePrivacy } from "./IncomePrivacy";
import { useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ArrowLeft, ArrowUp, ChevronRight } from "lucide-react";
import { EXPENSE_CATEGORIES, EXPENSE_DETAILS } from "../lib/expenseCategories";
import { formatMoney, normalizeTransactionCategory, parseAmount, summarize, type Transaction } from "../lib/ledger";
import {
  buildBudgetReview,
  getAnnualCap,
  setAnnualBudget,
  setMonthlyOverride,
  type AnnualBudget,
  type BudgetReviewRow,
  type BudgetScope,
} from "../lib/reviewBudget";
import {
  billChangePercent,
  buildAnnualBill,
  buildDailySpendingTrend,
  buildSpendingMix,
  buildSpendingTrend,
  defaultTrendRange,
  findLargestReviewChange,
  type ReviewTrendRange,
} from "../lib/reviewSpending";
import { SpendingDonut, SpendingTrend } from "./ReviewCharts";
import "../review.css";

type ReviewData = {
  month: string;
  today: string;
  transactions: Transaction[];
  budgets: AnnualBudget[];
};

type EditorProps = ReviewData & {
  onSave: (budgets: AnnualBudget[]) => boolean;
  onClose: () => void;
};

const NO_CHECKED_MONTHS: readonly string[] = [];
const budgetCategories = EXPENSE_CATEGORIES.filter(category => category !== "待分类");

function monthName(month: string) {
  return `${month.slice(0, 4)} 年 ${Number(month.slice(5, 7))} 月`;
}

function periodLabel(month: string, through: string) {
  return `${monthName(month)} 1–${Number(through.slice(8, 10))} 日`;
}

function scopeKey({ category, subcategory }: BudgetScope) {
  return JSON.stringify([category, subcategory]);
}

function scopeLabel({ category, subcategory }: BudgetScope) {
  return subcategory ? `${category} · ${subcategory}` : category;
}

function signedMoney(cents: number) {
  return `${cents > 0 ? "+" : ""}${formatMoney(cents)}`;
}

function amountInput(cents: number | null) {
  return cents === null ? "" : (cents / 100).toFixed(2);
}

function parseBudgetAmount(value: string) {
  return /^0+(?:\.0{1,2})?$/.test(value.trim()) ? 0 : parseAmount(value);
}

function reviewTotal(transactions: Transaction[], month: string, through: string) {
  return summarize(transactions.filter(transaction => transaction.date.slice(0, 10) <= through), month, 0);
}

const formatPercent = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });

function BillAmount({ label, cents }: { label: string; cents: number }) {
  const amount = formatMoney(cents);
  const style = amount.length > 10 ? { fontSize: `clamp(12px, ${162 / amount.length}cqi, 39px)` } : undefined;
  return <p className="review-bill-amount" style={style}><span className="sr-only">{label} </span>{amount}</p>;
}

function BillComparison({ netCents, priorNetCents, period, unavailable }: {
  netCents: number;
  priorNetCents: number | null;
  period: string;
  unavailable: string;
}) {
  if (priorNetCents === null) return <p className="review-bill-comparison">{unavailable}</p>;
  const change = netCents - priorNetCents;
  if (change === 0) return <p className="review-bill-comparison">与{period}持平</p>;
  const percent = billChangePercent(netCents, priorNetCents);
  const changeText = percent === null
    ? formatMoney(Math.abs(change))
    : Math.abs(percent) < 0.01 ? "<0.01%" : `${formatPercent.format(Math.abs(percent))}%`;
  const up = change > 0;
  return <p className="review-bill-comparison">
    较{period} {up ? "多花" : "少花"}{" "}
    <span className="review-bill-delta" data-direction={up ? "up" : "down"}>
      {changeText} <span aria-hidden="true">{up ? "↑" : "↓"}</span>
    </span>
  </p>;
}

function ReviewSpendingRow({ row, period, expanded, controls, onToggle, children }: {
  row: BudgetReviewRow;
  period: string | null;
  expanded: boolean;
  controls: string;
  onToggle: () => void;
  children?: ReactNode;
}) {
  const difference = row.currentNetCents - row.priorNetCents;
  const monthlyRemaining = row.monthlyReferenceCents === null ? null : row.monthlyReferenceCents - row.currentNetCents;

  return <div className={`review-spend-entry${row.subcategory ? " review-detail" : ""}`}>
    <div className="review-spend-heading" data-long={Math.max(Math.abs(row.currentNetCents), Math.abs(difference), row.monthlyReferenceCents ?? 0) >= 10_000_000}>
      <button className="button ghost small" type="button" aria-expanded={expanded} aria-controls={expanded ? controls : undefined} onClick={onToggle}>
        <ChevronRight size={15} aria-hidden="true" />{row.subcategory || row.category}
      </button>
      <dl className="review-row-values">
        <div><dt>净支出</dt><dd>{formatMoney(row.currentNetCents)}</dd></div>
        {period && <div><dt>较{period}</dt><dd data-direction={difference > 0 ? "up" : difference < 0 ? "down" : undefined}>{signedMoney(difference)}</dd></div>}
        {row.monthlyReferenceCents !== null && monthlyRemaining !== null && <>
          <div><dt>月参考</dt><dd>{formatMoney(row.monthlyReferenceCents)}</dd></div>
          <div><dt>{monthlyRemaining < 0 ? "超预算" : "月剩余"}</dt><dd className={monthlyRemaining < 0 ? "text-danger" : undefined}>{formatMoney(Math.abs(monthlyRemaining))}</dd></div>
        </>}
      </dl>
    </div>
    {children}
  </div>;
}

type ReceiptPeriod = {
  month: string;
  through: string;
  netCents: number;
  items: Transaction[];
};

function renderReviewReceipt(item: Transaction) {
  return <div className="review-transaction-line">
    <span>{item.date.slice(5, 10)} · {item.merchant}</span><span>{item.kind === "refund" ? "+" : "−"}{formatMoney(item.amountCents)}</span>
  </div>;
}

export function ReviewReceipts({ periods, renderTransaction = renderReviewReceipt }: {
  periods: ReceiptPeriod[];
  renderTransaction?: (transaction: Transaction) => ReactNode;
}) {
  const [chosenMonth, setChosenMonth] = useState<string>();
  const listId = useId();
  const active = periods.find(period => period.month === chosenMonth)
    ?? periods.find(period => period.items.length) ?? periods[0];
  if (!active) return null;
  return <>
    <div className="review-periods" role="group" aria-label="按月份查看账目">
      {periods.map(period => {
        const { month, through, items, netCents } = period;
        const refunds = items.filter(item => item.kind === "refund");
        const summary = <>
          <span>{periodLabel(month, through)}<span className="review-period-count">
            {items.length - refunds.length} 笔支出{refunds.length > 0 && ` · ${refunds.length} 笔退款 ${formatMoney(refunds.reduce((sum, item) => sum + item.amountCents, 0))}`}
          </span></span>
          <strong><span className="sr-only">净支出 </span>{formatMoney(netCents)}</strong>
        </>;
        return periods.length === 1 ? <div key={month} className="review-detail-period">{summary}</div> :
          <button key={month} type="button" className="review-detail-period" aria-pressed={active === period}
            aria-controls={listId} onClick={() => setChosenMonth(month)}>{summary}</button>;
      })}
    </div>
    <div className="transaction-list" id={listId} aria-label={periodLabel(active.month, active.through)} role="region">
      {active.items.length ? active.items.map(item => <div key={item.id}>{renderTransaction(item)}</div>)
        : <p className="help-text">此分类在所选期间没有账目。</p>}
    </div>
  </>;
}

export function MonthlyReview({ month, today, transactions, budgets, checkedMonths = NO_CHECKED_MONTHS, onEditAnnualBudget, onEditNextMonth, onReviewMonth, onReviewUnclassified, renderTransaction }: ReviewData & {
  checkedMonths?: readonly string[];
  onEditAnnualBudget: (year: number) => void;
  onEditNextMonth: (baseMonth: string) => void;
  onReviewMonth?: (month: string) => void;
  onReviewUnclassified?: () => void;
  renderTransaction?: (transaction: Transaction) => ReactNode;
}) {
  const { locked, requestUnlock } = useIncomePrivacy();
  const [detail, setDetail] = useState<{ month: string; key: string | null }>();
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const [trendRange, setTrendRange] = useState<ReviewTrendRange>();
  const [movementMonth, setMovementMonth] = useState<string>();
  const [trendVisit, setTrendVisit] = useState<{ from: string; to: string }>();
  const billsRegion = useRef<HTMLElement>(null);
  const trendRegion = useRef<HTMLElement>(null);
  const detailRegion = useRef<HTMLElement>(null);
  const jumpTarget = useRef<"bills" | "trend" | "details" | null>(null);
  useLayoutEffect(() => {
    if (trendVisit && trendVisit.to !== month) setTrendVisit(undefined);
  }, [month, trendVisit]);
  // Wait for the new month or category list to render before scrolling to it.
  useLayoutEffect(() => {
    if (!jumpTarget.current) return;
    const region = { bills: billsRegion, trend: trendRegion, details: detailRegion }[jumpTarget.current].current;
    jumpTarget.current = null;
    region?.focus({ preventScroll: true });
    region?.scrollIntoView({ block: "start" });
  });
  const detailsId = useId();
  const currentMonth = today.slice(0, 7);
  const isFuture = month > currentMonth;
  const selectedYear = Number(month.slice(0, 4));
  const report = useMemo(() => buildBudgetReview(transactions, budgets, month, today), [transactions, budgets, month, today]);
  const actual = useMemo(() => reviewTotal(transactions, month, report.currentThrough), [transactions, month, report.currentThrough]);
  const prior = useMemo(() => reviewTotal(transactions, report.priorMonth, report.priorThrough), [transactions, report.priorMonth, report.priorThrough]);
  const yearBill = useMemo(() => buildAnnualBill(transactions, selectedYear, today, checkedMonths), [transactions, selectedYear, today, checkedMonths]);
  function hasRecordedPeriod(periodMonth: string, through: string) {
    return checkedMonths.includes(periodMonth) || transactions.some(transaction =>
      transaction.date.startsWith(`${periodMonth}-`) && transaction.date.slice(0, 10) <= through);
  }
  const ongoing = report.isMonthToDate;
  const hasCurrent = hasRecordedPeriod(month, report.currentThrough);
  const hasPrior = hasRecordedPeriod(report.priorMonth, report.priorThrough);
  const canCompare = hasCurrent && hasPrior;
  const netChange = actual.netCents - prior.netCents;
  const priorMonthPeriod = ongoing ? "上月同期" : "上月";
  const priorYearPeriod = yearBill.isYearToDate ? "去年同期" : "去年";
  const movement = canCompare ? Math.sign(netChange) : 0;
  const detailsLabel = movement > 0 ? "本月多花在哪？" : movement < 0 ? "本月节省在哪？" : "查看本月明细";
  const unclassified = actual.categories.find(category => category.category === "待分类")?.amountCents ?? 0;
  const priorUnclassified = prior.categories.find(category => category.category === "待分类")?.amountCents ?? 0;
  const unclassifiedChange = canCompare ? unclassified - priorUnclassified : 0;
  const largestOverrun = report.rows.reduce<{ label: string; amount: number } | null>((largest, row) => {
    if (row.monthlyReferenceCents === null || (selectedCategory !== null && row.category !== selectedCategory)) return largest;
    const amount = row.currentNetCents - row.monthlyReferenceCents;
    return amount > (largest?.amount ?? 0) ? { label: row.subcategory ?? row.category, amount } : largest;
  }, null);
  const range = trendRange ?? defaultTrendRange(month, today);
  const slices = useMemo(() => buildSpendingMix(transactions, month, report.currentThrough), [transactions, month, report.currentThrough]);
  const dailyPoints = useMemo(
    () => buildDailySpendingTrend(transactions, month, today, selectedCategory),
    [transactions, month, today, selectedCategory],
  );
  const trendPoints = useMemo(
    () => buildSpendingTrend(transactions, range, today, selectedCategory, checkedMonths),
    [transactions, range.startMonth, range.endMonth, today, selectedCategory, checkedMonths],
  );
  const rows = report.rows.filter(row => row.currentCount || (hasPrior && row.priorCount) || row.annualCapCents !== null);
  let shownCategories: readonly string[] = selectedCategory === null ? EXPENSE_CATEGORIES : [selectedCategory];
  if (selectedCategory === null && movementMonth === month && movement) {
    const categoryChanges = new Map(rows.filter(row => !row.subcategory).map(row => [row.category, row.currentNetCents - row.priorNetCents]));
    shownCategories = [...shownCategories].sort((left, right) =>
      movement * ((categoryChanges.get(right) ?? 0) - (categoryChanges.get(left) ?? 0)));
  }
  const groups = shownCategories.flatMap(category => {
    const visible = rows.filter(row => row.category === category);
    const primary = report.rows.find(row => row.category === category && !row.subcategory);
    return primary && visible.length ? [{ primary, subcategories: visible.filter(row => row.subcategory) }] : [];
  });
  const selectedKey = detail?.month === month ? detail.key : selectedCategory === null ? null : scopeKey({ category: selectedCategory });
  const selected = report.rows.find(row => scopeKey(row) === selectedKey);
  function focusCategory(category: string | null) {
    setSelectedCategory(category);
    setDetail({ month, key: category === null ? null : scopeKey({ category }) });
  }
  function showTrendMonth(nextMonth: string) {
    if (!onReviewMonth) return;
    setTrendVisit({ from: month, to: nextMonth });
    jumpTarget.current = "bills";
    onReviewMonth(nextMonth);
  }
  function returnToTrend() {
    if (!onReviewMonth || !trendVisit) return;
    setTrendVisit(undefined);
    jumpTarget.current = "trend";
    onReviewMonth(trendVisit.from);
  }
  const driver = movement ? findLargestReviewChange(rows, netChange) : undefined;
  const lead = movement !== 0 && Math.sign(unclassifiedChange) === movement
    && (!driver || Math.abs(unclassifiedChange) > Math.abs(driver.deltaCents))
    ? { category: "待分类", deltaCents: unclassifiedChange } : driver;
  function openBillDetails() {
    jumpTarget.current = "details";
    setMovementMonth(month);
    setSelectedCategory(null);
    setDetail({ month, key: lead ? scopeKey(lead) : null });
  }
  const periods = selected ? [
    { month, through: report.currentThrough, netCents: selected.currentNetCents },
    ...(hasPrior ? [{ month: report.priorMonth, through: report.priorThrough, netCents: selected.priorNetCents }] : []),
  ].map(period => ({
    ...period,
    items: transactions.filter(transaction => {
      if (!transaction.date.startsWith(period.month) || transaction.date.slice(0, 10) > period.through) return false;
      if (transaction.kind !== "expense" && transaction.kind !== "refund") return false;
      const item = normalizeTransactionCategory(transaction);
      return item.category === selected.category && (!selected.subcategory || item.subcategory === selected.subcategory);
    }).sort((a, b) => b.date.localeCompare(a.date)),
  })) : [];
  const incomeChange = actual.incomeCents - prior.incomeCents;
  const classificationPeriod = canCompare ? priorMonthPeriod : null;
  const categoryDetailsId = `${detailsId}-category`;
  const subcategoryDetailsId = `${detailsId}-subcategory`;
  const receipts = selected && <>
    {selected.annualCapCents !== null && <p className="help-text">年度预算 {formatMoney(selected.annualCapCents)} · 年度净支出 {formatMoney(selected.yearNetCents)} · 年度剩余 {formatMoney(selected.annualRemainingCents ?? 0)}</p>}
    <ReviewReceipts key={`${month}-${selectedKey}`} periods={periods} renderTransaction={renderTransaction} />
  </>;
  const currentYear = Number(currentMonth.slice(0, 4));
  const annualYear = Math.min(Math.max(currentYear, selectedYear), currentYear + 1);
  const canAdjustNext = !isFuture && report.nextMonth >= currentMonth;

  return <section className="review-card" aria-label="月度复盘">
    {isFuture ? <div className="panel"><p className="help-text">本月尚未开始。</p></div> : <>
    <section className="panel review-bills" aria-label="月度和年度账单" ref={billsRegion} tabIndex={-1}>
      {trendVisit?.to === month && onReviewMonth && <button className="button ghost small review-back-to-trend" type="button" onClick={returnToTrend}>
        <ArrowLeft size={15} aria-hidden="true" />返回 {monthName(trendVisit.from)}趋势图
      </button>}
      <div className="review-bill">
        <h2 className="review-bill-label">{Number(month.slice(5, 7))}月账单<IncomeEye /></h2>
        <BillAmount label="月度净支出" cents={actual.netCents} />
        <BillComparison netCents={actual.netCents} priorNetCents={canCompare ? prior.netCents : null}
          period={priorMonthPeriod} unavailable={hasCurrent ? `${priorMonthPeriod}暂无账单` : "本月暂无账单"} />
        <p className="review-bill-balance">本月结余 <span>{locked ? "••••••" : formatMoney(actual.incomeCents - actual.netCents)}</span></p>
      </div>
      <div className="review-bill review-bill--annual">
        <h2 className="review-bill-label">{selectedYear} 年度账单</h2>
        <BillAmount label="年度净支出" cents={yearBill.netCents} />
        <BillComparison netCents={yearBill.netCents} priorNetCents={yearBill.hasRecords ? yearBill.priorNetCents : null}
          period={priorYearPeriod} unavailable={yearBill.hasRecords ? `${priorYearPeriod}暂无账单` : "本年暂无账单"} />
        <p className="review-bill-balance">年度结余 <span>{locked ? "••••••" : formatMoney(yearBill.incomeCents - yearBill.netCents)}</span></p>
      </div>
      <button className="review-bill-link" type="button" onClick={openBillDetails} aria-label={detailsLabel}
        aria-describedby={lead ? `${detailsId}-lead` : undefined}>
        {detailsLabel}
        {lead && <span id={`${detailsId}-lead`}>{lead.category} <strong data-direction={movement > 0 ? "up" : "down"}>{signedMoney(lead.deltaCents)}</strong></span>}
        <ChevronRight size={15} aria-hidden="true" />
      </button>
    </section>
      <SpendingDonut
        key={`donut-${month}`}
        slices={slices}
        selectedCategory={selectedCategory}
        onSelect={focusCategory}
        onViewDetails={() => { jumpTarget.current = "details"; focusCategory(selectedCategory); }}
        refundCents={actual.refundCents}
      />
      <SpendingTrend
        ref={trendRegion}
        reviewMonth={month}
        daily={{ points: dailyPoints, renderTransaction: renderTransaction ?? renderReviewReceipt }}
        points={trendPoints}
        range={range}
        maxMonth={currentMonth}
        selectedCategory={selectedCategory}
        categoryOptions={EXPENSE_CATEGORIES}
        onSelectCategory={focusCategory}
        onRangeChange={setTrendRange}
        onResetRange={trendRange ? () => setTrendRange(undefined) : undefined}
        onOpenMonth={onReviewMonth && showTrendMonth}
        throughDate={today}
      />
    <section className="panel review-details" aria-label="分类明细" ref={detailRegion} tabIndex={-1}>
      <div className="review-details-heading">
        <h2 className="panel-title">{selectedCategory === null ? "分类明细" : `${selectedCategory} · 分类明细`}</h2>
        {selectedCategory !== null && <button className="button ghost small" type="button" onClick={() => focusCategory(null)}>查看全部分类</button>}
        {selectedCategory === null && <button className="button ghost small" type="button" onClick={() => {
          billsRegion.current?.focus({ preventScroll: true });
          billsRegion.current?.scrollIntoView({ block: "start" });
        }}><ArrowUp size={15} aria-hidden="true" />返回账单</button>}
      </div>
    {selectedCategory === null && locked && <button type="button" className="button ghost small" onClick={requestUnlock}>
      解锁收入与收支对比
    </button>}
    {selectedCategory === null && !locked && <details className="review-income-details">
      <summary className="review-disclosure">收入与收支对比</summary>
      <dl className="review-income-values">
        <div><dt>已记录收入</dt><dd>{formatMoney(actual.incomeCents)}{canCompare && <small>较{priorMonthPeriod} {signedMoney(incomeChange)}</small>}</dd></div>
        {canCompare && <>
          <div><dt>净支出较{priorMonthPeriod}</dt><dd>{signedMoney(netChange)}</dd></div>
          <div><dt>结余较{priorMonthPeriod}</dt><dd>{signedMoney(incomeChange - netChange)}</dd></div>
        </>}
      </dl>
    </details>}
    {largestOverrun && <div className="review-key-insight">
      <p>{largestOverrun.label}超预算 {formatMoney(largestOverrun.amount)}</p>
      {canAdjustNext && <button className="button ghost small" type="button" onClick={() => onEditNextMonth(month)}>调整下月计划</button>}
    </div>}
    {(selectedCategory === null || selectedCategory === "待分类") && (actual.uncategorizedCount > 0 || unclassifiedChange !== 0) && <div className="review-key-insight">
      <p>待分类净支出 {formatMoney(unclassified)}{unclassifiedChange !== 0 && ` · 较${priorMonthPeriod} ${signedMoney(unclassifiedChange)}`}</p>
      {actual.uncategorizedCount > 0 && onReviewUnclassified && <button className="button ghost small" type="button" onClick={onReviewUnclassified}>去整理</button>}
    </div>}
    {groups.length ? <div className="review-spend-list">
      {groups.map(({ primary, subcategories }) => {
        const key = scopeKey(primary);
        const isOpen = selected?.category === primary.category;
        return <ReviewSpendingRow key={key} row={primary} period={classificationPeriod} expanded={isOpen} controls={categoryDetailsId}
          onToggle={() => setDetail({ month, key: isOpen ? null : key })}>
          {isOpen && <div id={categoryDetailsId}>
            {subcategories.length > 0 && <div className="review-subcategories" role="group" aria-label="二级分类">
              {subcategories.map(row => {
                const subcategoryKey = scopeKey(row);
                const expanded = selected === row;
                return <ReviewSpendingRow key={subcategoryKey} row={row} period={classificationPeriod} expanded={expanded} controls={subcategoryDetailsId}
                  onToggle={() => setDetail({ month, key: expanded ? key : subcategoryKey })}>
                  {expanded && <div className="transaction-list" id={subcategoryDetailsId}>{receipts}</div>}
                </ReviewSpendingRow>;
              })}
            </div>}
            {selected === primary && <div className="transaction-list">{receipts}</div>}
          </div>}
        </ReviewSpendingRow>;
      })}
    </div> : <p className="help-text">{selectedCategory ? "所选分类在这段期间没有支出或退款。" : "暂无支出或退款，分类预算可随时设置。"}</p>}
    </section>
    </>}
    <div className="review-actions">
      <button className="button ghost small" type="button" onClick={() => onEditAnnualBudget(annualYear)}>年度分类预算</button>
      {canAdjustNext && <button className="button secondary small" type="button" onClick={() => onEditNextMonth(month)}>调整 {Number(report.nextMonth.slice(5, 7))} 月预算</button>}
    </div>
  </section>;
}

export function AnnualBudgetEditor({ month, today, transactions, budgets, onSave, onClose }: EditorProps) {
  const id = useId();
  const currentYear = Number(today.slice(0, 4));
  const [year, setYear] = useState(() => Math.min(Math.max(Number(month.slice(0, 4)), currentYear), currentYear + 1));
  const [scope, setScope] = useState<BudgetScope>({ category: budgetCategories[0] });
  const [draft, setDraft] = useState<string>();
  const [error, setError] = useState("");
  const effectiveMonth = year === currentYear ? today.slice(0, 7) : `${year}-01`;
  const configured = budgets.filter(budget => budget.year === year);
  const overview = useMemo(() => buildBudgetReview(transactions, budgets, effectiveMonth, today), [transactions, budgets, effectiveMonth, today]);
  const saved = configured.find(budget => scopeKey(budget) === scopeKey(scope));
  const currentCap = getAnnualCap(saved, effectiveMonth);
  const details = new Set<string>(EXPENSE_DETAILS[scope.category as keyof typeof EXPENSE_DETAILS] ?? []);
  for (const transaction of transactions) {
    const item = normalizeTransactionCategory(transaction);
    if (item.category === scope.category && item.subcategory && item.subcategory !== "未细分" && (item.kind === "expense" || item.kind === "refund")) details.add(item.subcategory);
  }
  for (const budget of configured) {
    if (budget.category === scope.category && budget.subcategory) details.add(budget.subcategory);
  }
  function selectScope(next: BudgetScope) { setScope(next); setDraft(undefined); setError(""); }
  function save(amount: number | null) {
    try {
      if (onSave(setAnnualBudget(budgets, scope, effectiveMonth, amount))) onClose();
      else setError("预算暂未保存，请检查账本状态后重试。");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "暂时无法保存此预算。");
    }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    const amount = parseBudgetAmount(draft ?? amountInput(currentCap));
    if (amount === null) { setError("请输入非负金额，最多两位小数。"); return; }
    save(amount);
  }

  return <form className="review-budget-editor" onSubmit={submit}>
    <div className="modal-body">
      <p className="help-text">当月默认参考为全年额度 ÷ 12。整类预算包含其细类支出，两种额度各自比较。</p>
      <div className="form-grid">
        <div className="form-field"><label htmlFor={`${id}-year`}>预算年度</label><select id={`${id}-year`} value={year} onChange={event => { setYear(Number(event.target.value)); selectScope({ category: scope.category }); }}>
          <option value={currentYear}>{currentYear} 年</option><option value={currentYear + 1}>{currentYear + 1} 年</option>
        </select></div>
        <div className="form-field"><label htmlFor={`${id}-category`}>大类</label><select id={`${id}-category`} value={scope.category} onChange={event => selectScope({ category: event.target.value })}>
          {budgetCategories.map(category => <option key={category}>{category}</option>)}
        </select></div>
        <div className="form-field"><label htmlFor={`${id}-subcategory`}>细类</label><select id={`${id}-subcategory`} value={scope.subcategory ?? ""} onChange={event => selectScope({ category: scope.category, subcategory: event.target.value || undefined })}>
          <option value="">整类</option>{[...details].map(detail => <option key={detail}>{detail}</option>)}
        </select></div>
        <div className="form-field"><label htmlFor={`${id}-amount`}>全年额度（元）</label><input id={`${id}-amount`} inputMode="decimal" value={draft ?? amountInput(currentCap)} onChange={event => setDraft(event.target.value)} placeholder="未设置" maxLength={16} /></div>
      </div>
      <p className="help-text">本次设置从 {monthName(effectiveMonth)}生效。之前的月预算供复盘时查看。</p>
      {configured.some(budget => getAnnualCap(budget, effectiveMonth) !== null) && <div className="review-budget-scope-list" aria-label="已设置的年度预算">
        {configured.map(budget => {
          const row = overview.rows.find(item => scopeKey(item) === scopeKey(budget));
          const cap = row?.annualCapCents;
          const remaining = row?.annualRemainingCents;
          return !row || cap == null || remaining == null ? null : <button type="button" className="button secondary small" key={scopeKey(budget)} onClick={() => selectScope({ category: budget.category, subcategory: budget.subcategory })}>
            <span>{scopeLabel(budget)}</span><span>{formatMoney(cap)} · 已用 {formatMoney(row.yearNetCents)} · {remaining < 0 ? "超出" : "剩余"} {formatMoney(Math.abs(remaining))}</span>
          </button>;
        })}
      </div>}
      {error && <p className="notice error" role="alert">{error}</p>}
    </div>
    <div className="modal-footer">
      {currentCap !== null && <button className="button ghost" type="button" onClick={() => save(null)}>移除年度额度</button>}
      <button className="button secondary" type="button" onClick={onClose}>取消</button>
      <button className="button primary" type="submit">保存年度预算</button>
    </div>
  </form>;
}

export function NextMonthBudgetEditor({ month, today, transactions, budgets, onSave, onClose, onEditAnnualBudget }: EditorProps & {
  onEditAnnualBudget?: (year: number) => void;
}) {
  const id = useId();
  const report = useMemo(() => buildBudgetReview(transactions, budgets, month, today), [transactions, budgets, month, today]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const rows = report.rows.filter(row => row.next.annualCapCents !== null);
  function submit(event: FormEvent) {
    event.preventDefault();
    let updated = budgets;
    for (const row of rows) {
      const raw = drafts[scopeKey(row)]?.trim();
      if (raw === undefined) continue;
      const amount = raw ? parseBudgetAmount(raw) : null;
      if (raw && amount === null) { setError(`${scopeLabel(row)}请输入非负金额，最多两位小数。`); return; }
      try {
        updated = setMonthlyOverride(updated, row, report.nextMonth, amount);
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : "暂时无法保存此预算。");
        return;
      }
    }
    if (onSave(updated)) onClose();
    else setError("预算暂未保存，请检查账本状态后重试。");
  }

  return <form className="review-budget-editor" onSubmit={submit}>
    <div className="modal-body">
      <p className="panel-title">{monthName(report.nextMonth)}</p>
      {rows.length > 0 ? <>
        <p className="help-text">参考建议按已记录的年度支出和剩余月数计算。留空使用默认月参考，填 0 表示这个月额度为零。</p>
        <div className="review-next-budget-list">{rows.map((row, index) => {
          const key = scopeKey(row);
          const inputId = `${id}-monthly-${index}`;
          return <div className="review-next-budget-row" key={key}>
            <p className="help-text">默认月参考 {formatMoney(Math.round((row.next.annualCapCents ?? 0) / 12))} · 年度剩余 {formatMoney(row.next.annualRemainingCents ?? 0)} · 剩余 {row.next.monthsRemaining} 个月</p>
            <div className="form-field">
              <label htmlFor={inputId}>{scopeLabel(row)}（元）</label>
              <input id={inputId} inputMode="decimal" maxLength={16} placeholder="使用默认月参考" value={drafts[key] ?? amountInput(row.next.overrideCents)} onChange={event => setDrafts({ ...drafts, [key]: event.target.value })} />
              {row.next.suggestedCents !== null && <button className="button secondary small" type="button" onClick={() => setDrafts({ ...drafts, [key]: amountInput(row.next.suggestedCents) })}>采用建议 {formatMoney(row.next.suggestedCents)}</button>}
            </div>
          </div>;
        })}</div>
      </> : <p className="help-text">请先设置年度预算，再调整这个月的参考额度。</p>}
      {error && <p className="notice error" role="alert">{error}</p>}
    </div>
    <div className="modal-footer">
      <button className="button secondary" type="button" onClick={onClose}>{rows.length ? "取消" : "关闭"}</button>
      {rows.length > 0 ? <button className="button primary" type="submit" disabled={Object.keys(drafts).length === 0}>保存月度调整</button> : onEditAnnualBudget && <button className="button primary" type="button" onClick={() => onEditAnnualBudget(Number(report.nextMonth.slice(0, 4)))}>设置年度预算</button>}
    </div>
  </form>;
}
