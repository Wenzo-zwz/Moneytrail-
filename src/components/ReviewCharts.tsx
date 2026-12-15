import { useId, useRef, useState, type FormEvent, type KeyboardEvent, type Ref } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { EXPENSE_CATEGORIES } from "../lib/expenseCategories";
import { formatMoney } from "../lib/ledger";
import { MIN_TREND_MONTH, type SpendingSlice, type ReviewTrendRange, type TrendPoint } from "../lib/reviewSpending";
import { DailySpendingTrend, type DailyTrendProps } from "./DailySpendingTrend";
import "../review-charts.css";

const COLORS = ["#e1a773", "#a9a0d7", "#80c0b5", "#e696a2", "#d8bf72", "#8bb6df", "#b7c687", "#dba1c3", "#c6a293", "#92b0a5", "#8e8a96"];
const ALL_COLOR = "#e2c598";
const VISIBLE_CATEGORIES = 3;
const TURN = Math.PI * 2;
const CENTER = 120;
const OUTER = 98;
const INNER = 67;
const COMPACT_AMOUNT = new Intl.NumberFormat("zh-CN", { notation: "compact", maximumFractionDigits: 1 });
const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

function categoryColor(category: string | null) {
  return COLORS[EXPENSE_CATEGORIES.findIndex(item => item === category)] ?? ALL_COLOR;
}

function monthLabel(month: string) {
  return `${month.slice(0, 4)} 年 ${Number(month.slice(5))} 月`;
}

function percentLabel(amount: number, total: number) {
  const percent = (amount / total) * 100;
  if (amount < total && percent >= 99.95) return ">99.9%";
  return percent > 0 && percent < 0.1 ? "不足 0.1%" : `${Number(percent.toFixed(1))}%`;
}

function graphKey(event: KeyboardEvent<SVGGElement>, select: () => void) {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    select();
  }
}

function radialPoint(radius: number, angle: number) {
  return `${CENTER + Math.cos(angle) * radius} ${CENTER + Math.sin(angle) * radius}`;
}

function ringSlice(start: number, end: number) {
  const outerStart = radialPoint(OUTER, start);
  const innerStart = radialPoint(INNER, start);
  // SVG can round nearly coincident arc endpoints to the same point, hiding the largest slice.
  if (end - start > Math.PI) {
    const middle = (start + end) / 2;
    return `M ${outerStart} A ${OUTER} ${OUTER} 0 0 1 ${radialPoint(OUTER, middle)} A ${OUTER} ${OUTER} 0 0 1 ${radialPoint(OUTER, end)}
      L ${radialPoint(INNER, end)} A ${INNER} ${INNER} 0 0 0 ${radialPoint(INNER, middle)} A ${INNER} ${INNER} 0 0 0 ${innerStart} Z`;
  }
  return `M ${outerStart} A ${OUTER} ${OUTER} 0 0 1 ${radialPoint(OUTER, end)}
    L ${radialPoint(INNER, end)} A ${INNER} ${INNER} 0 0 0 ${innerStart} Z`;
}

export function SpendingDonut({ slices, selectedCategory, onSelect, onViewDetails, refundCents }: {
  slices: readonly SpendingSlice[];
  selectedCategory: string | null;
  onSelect: (category: string | null) => void;
  onViewDetails?: () => void;
  refundCents: number;
}) {
  const [expanded, setExpanded] = useState(false);
  const legendId = useId();
  const total = slices.reduce((sum, slice) => sum + slice.amountCents, 0);
  const selected = slices.find(slice => slice.category === selectedCategory);
  const selectedAmount = selected?.amountCents ?? 0;
  const displayCents = selectedCategory === null ? total : selectedAmount;
  const amount = formatMoney(displayCents);
  const visibleSlices = expanded ? slices : slices.slice(0, VISIBLE_CATEGORIES);
  function toggle(category: string) {
    onSelect(selectedCategory === category ? null : category);
  }
  let angle = -Math.PI / 2;

  return <section className="review-chart review-donut" aria-label="支出构成">
    <div className="review-chart-heading">
      <div><h2 className="panel-title">支出构成</h2>
        <p className="panel-subtitle">按消费原额计算占比{refundCents > 0 && ` · 退款 ${formatMoney(refundCents)}`}</p>
      </div>
      {selectedCategory !== null && <button className="button ghost small" type="button" onClick={() => onSelect(null)}>清除分类</button>}
    </div>
    {total > 0 ? <>
      <div className="review-donut-ring">
        <svg viewBox="0 0 240 240" role="group" aria-label="分类支出环形图">
          {slices.map(({ category, amountCents }) => {
            const start = angle;
            angle += TURN * amountCents / total;
            const centerAngle = (start + angle) / 2;
            const pressed = category === selectedCategory;
            const position = pressed ? `translate(${Math.cos(centerAngle) * 8}px, ${Math.sin(centerAngle) * 8}px)` : "translate(0px, 0px)";
            return <g
              key={category}
              className="review-donut-wedge"
              data-category={category}
              aria-pressed={pressed}
              role="button"
              tabIndex={0}
              aria-label={`${category} ${formatMoney(amountCents)}`}
              onClick={() => toggle(category)}
              onKeyDown={event => graphKey(event, () => toggle(category))}
              style={{ transform: position }}
            >
              <path d={ringSlice(start, angle)} fill={categoryColor(category)} fillRule="evenodd" />
            </g>;
          })}
        </svg>
        <div className="review-donut-center" aria-live="polite">
          <span>{selectedCategory ?? "本月支出"}</span>
          <strong title={amount}>{amount.length > 11 ? `¥${COMPACT_AMOUNT.format(displayCents / 100)}` : amount}</strong>
          {selectedCategory !== null && (onViewDetails
            ? <button className="review-donut-details" type="button" aria-label={`查看${selectedCategory}明细`} onClick={onViewDetails}>
              {percentLabel(selectedAmount, total)} · 明细<ChevronRight size={13} aria-hidden="true" />
            </button>
            : <small>{percentLabel(selectedAmount, total)}</small>)}
        </div>
      </div>
      <ul id={legendId} className="review-donut-legend">
        {visibleSlices.map(({ category, amountCents }) => (
          <li key={category}>
            <button type="button" aria-label={`查看${category}`} aria-pressed={category === selectedCategory} onClick={() => toggle(category)}>
              <span className="review-legend-dot" style={{ backgroundColor: categoryColor(category) }} />
              <span className="review-legend-name">{category}</span>
              <span>{formatMoney(amountCents)}</span>
              <small>{percentLabel(amountCents, total)}</small>
            </button>
          </li>
        ))}
      </ul>
      {slices.length > VISIBLE_CATEGORIES && <button className="button ghost small review-legend-toggle" type="button"
        aria-controls={legendId} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? "收起" : `展开其余 ${slices.length - VISIBLE_CATEGORIES} 类`}<ChevronDown size={15} aria-hidden="true" />
      </button>}
    </> : <p className="review-chart-empty">本月暂无支出</p>}
  </section>;
}

type TrendProps = {
  ref?: Ref<HTMLElement>;
  reviewMonth?: string;
  daily?: DailyTrendProps;
  points: readonly TrendPoint[];
  range: ReviewTrendRange;
  maxMonth: string;
  selectedCategory: string | null;
  categoryOptions: readonly string[];
  onSelectCategory: (category: string | null) => void;
  onRangeChange: (range: ReviewTrendRange) => void;
  onResetRange?: () => void;
  onOpenMonth?: (month: string) => void;
  throughDate?: string;
};

function TrendDateFilter({ range, maxMonth, onRangeChange }: Pick<TrendProps, "range" | "maxMonth" | "onRangeChange">) {
  const [draft, setDraft] = useState(range);
  const [error, setError] = useState("");
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const months = [draft.startMonth, draft.endMonth];
    if (months.some(month => !MONTH_PATTERN.test(month) || month < MIN_TREND_MONTH || month > maxMonth)) {
      setError("请选择有效的起始月份和结束月份。");
      return;
    }
    if (draft.startMonth > draft.endMonth) {
      setError("起始月份应早于或等于结束月份。");
      return;
    }
    setError("");
    onRangeChange(draft);
  }
  return <form className="review-trend-dates" onSubmit={submit} noValidate>
    <label>起始月份<input type="month" min={MIN_TREND_MONTH} max={maxMonth} value={draft.startMonth} onChange={event => { setDraft({ ...draft, startMonth: event.target.value }); setError(""); }} required /></label>
    <label>结束月份<input type="month" min={MIN_TREND_MONTH} max={maxMonth} value={draft.endMonth} onChange={event => { setDraft({ ...draft, endMonth: event.target.value }); setError(""); }} required /></label>
    <button type="submit" className="button secondary small">应用区间</button>
    {error && <p role="alert" className="review-trend-error">{error}</p>}
  </form>;
}

export function SpendingTrend({ ref, daily, ...props }: TrendProps) {
  const [monthly, setMonthly] = useState(false);
  const { reviewMonth, selectedCategory, categoryOptions, onSelectCategory } = props;
  const byDay = daily && !monthly;
  return <section className="review-chart review-trend" aria-label="支出趋势" ref={ref} tabIndex={-1}>
    <div className="review-chart-heading">
      <div>
        <h2 className="panel-title">支出趋势</h2>
        {byDay && <p className="panel-subtitle">{reviewMonth && `${Number(reviewMonth.slice(5))}月`}每日净支出（元）</p>}
      </div>
      {daily && <div className="review-trend-mode" role="group" aria-label="趋势周期">
        <button type="button" aria-pressed={!monthly} onClick={() => setMonthly(false)}>按日</button>
        <button type="button" aria-pressed={monthly} onClick={() => setMonthly(true)}>按月</button>
      </div>}
    </div>
    {byDay
      ? <DailySpendingTrend key={reviewMonth} {...daily} color={categoryColor(selectedCategory)} />
      : <MonthlySpendingTrend key={reviewMonth} {...props} />}
    <label className="review-trend-category">
      趋势分类
      <select aria-label="趋势分类" value={selectedCategory ?? ""} onChange={event => onSelectCategory(event.target.value || null)}>
        <option value="">全部</option>
        {categoryOptions.map(category => <option key={category} value={category}>{category}</option>)}
      </select>
    </label>
  </section>;
}

function MonthlySpendingTrend({ reviewMonth, points, range, maxMonth, selectedCategory, onRangeChange, onResetRange, onOpenMonth, throughDate }: TrendProps) {
  const [pickedMonth, setPickedMonth] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtersId = useId();
  const filtersToggle = useRef<HTMLButtonElement>(null);
  const known = points.flatMap(point => point.amountCents === null ? [] : [{ ...point, amountCents: point.amountCents }]);
  const selected = known.find(point => point.month === pickedMonth);
  const lastPoint = known[known.length - 1];
  const readout = selected ?? known.find(point => point.month === reviewMonth) ?? lastPoint;
  const color = categoryColor(selectedCategory);
  const minCents = Math.min(0, ...known.map(point => point.amountCents));
  const maxCents = Math.max(0, ...known.map(point => point.amountCents));
  const xStart = 64;
  const plotWidth = 304;
  const segments = Math.max(1, points.length - 1);
  const x = (index: number) => xStart + plotWidth * (points.length === 1 ? 0.5 : index / segments);
  const y = (cents: number) => maxCents === minCents ? 80 : 140 - 120 * (cents - minCents) / (maxCents - minCents);
  const dollarTicks = [0, ...[minCents, maxCents].filter(cents => Math.abs(y(cents) - y(0)) >= 24)];
  const tickCount = Math.min(points.length, 6);
  const ticks = Array.from({ length: tickCount }, (_, index) => Math.round(index * segments / Math.max(1, tickCount - 1)));
  const acrossYears = range.startMonth.slice(0, 4) !== range.endMonth.slice(0, 4);
  const hitWidth = Math.min(44, plotWidth / segments);

  return <>
    <div className="review-chart-heading">
      <p className="panel-subtitle">按月净支出（元）{onResetRange && ` · ${range.startMonth} 至 ${range.endMonth}`}</p>
      <div className="review-trend-controls">
        {onResetRange && <button className="button ghost small" type="button" onClick={() => {
          setPickedMonth("");
          setFiltersOpen(false);
          onResetRange();
          filtersToggle.current?.focus();
        }}>还原区间</button>}
        <button ref={filtersToggle} className="button ghost small" type="button" aria-expanded={filtersOpen} aria-controls={filtersId} onClick={() => setFiltersOpen(open => !open)}>筛选</button>
      </div>
    </div>
    <div id={filtersId} className="review-trend-date-panel" hidden={!filtersOpen}>
      <TrendDateFilter
        key={`${range.startMonth} ${range.endMonth} ${filtersOpen}`}
        range={range}
        maxMonth={maxMonth}
        onRangeChange={next => {
          onRangeChange(next);
          setPickedMonth("");
          setFiltersOpen(false);
          filtersToggle.current?.focus();
        }}
      />
    </div>
    {readout ? <>
      <svg className="review-trend-plot" viewBox="0 0 400 171" role="group" aria-label="按月净支出趋势图">
        {dollarTicks.map(cents => <g key={cents} aria-hidden="true">
          <line x1={xStart - 4} y1={y(cents)} x2={xStart + plotWidth + 4} y2={y(cents)} className={cents === 0 ? "review-trend-zero" : "review-trend-guide"} />
          <text x={xStart - 7} y={y(cents)} textAnchor="end" dominantBaseline="central">{COMPACT_AMOUNT.format(cents / 100)}</text>
        </g>)}
        {points.slice(1).map((point, index) => {
          const before = points[index];
          return before.amountCents === null || point.amountCents === null ? null : <line
            key={point.month}
            className={point.isPartial ? "review-trend-edge review-trend-edge-partial" : "review-trend-edge"}
            data-from={before.month} data-to={point.month}
            x1={x(index)} y1={y(before.amountCents)} x2={x(index + 1)} y2={y(point.amountCents)}
            stroke={color}
            aria-hidden="true"
          />;
        })}
        {ticks.map(index => <text key={points[index].month} x={x(index)} y={163} textAnchor="middle" aria-hidden="true">
          {acrossYears ? `${points[index].month.slice(2, 4)}/${Number(points[index].month.slice(5))}` : `${Number(points[index].month.slice(5))} 月`}
        </text>)}
        {points.map(({ month, amountCents, isPartial }, index) => {
          if (amountCents === null) return null;
          const pressed = month === readout.month;
          return <g
            key={month} className="review-trend-point" data-month={month} data-amount-cents={amountCents}
            role="button" tabIndex={points.length > 12 ? -1 : 0} aria-pressed={pressed}
            aria-label={`${monthLabel(month)} ${formatMoney(amountCents)}`}
            onClick={() => setPickedMonth(month)}
            onKeyDown={event => graphKey(event, () => setPickedMonth(month))}
          >
            <rect x={x(index) - hitWidth / 2} y={6} width={hitWidth} height={149} fill="transparent" />
            <circle cx={x(index)} cy={y(amountCents)} r={pressed ? 5.5 : 4} fill={isPartial ? "var(--review-chart-surface)" : color} stroke={color} />
          </g>;
        })}
      </svg>
      {points.length > 12 && <label className="review-trend-category">
        查看月份
        <select aria-label="查看月份" value={selected?.month ?? ""} onChange={event => setPickedMonth(event.target.value)}>
          <option value="">选择月份</option>
          {known.map(point => <option key={point.month} value={point.month}>{monthLabel(point.month)}</option>)}
        </select>
      </label>}
      <div className="review-trend-readout">
        <div aria-live="polite">
          <span>{monthLabel(readout.month)}{readout.isPartial && (throughDate?.startsWith(readout.month) ? ` · 截至 ${Number(throughDate.slice(8, 10))} 日` : " · 本月未完")}</span>
          <strong>{formatMoney(readout.amountCents)}</strong>
        </div>
        {onOpenMonth && readout.month !== reviewMonth && <button type="button" className="button ghost small" onClick={() => onOpenMonth(readout.month)}>查看该月复盘<ChevronRight size={14} aria-hidden="true" /></button>}
      </div>
    </> : <p className="review-chart-empty">所选区间暂无账目</p>}
  </>;
}
