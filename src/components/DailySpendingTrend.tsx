import { useId, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { formatMoney, type Transaction } from "../lib/ledger";
import type { DailyTrendPoint } from "../lib/reviewSpending";

const WEEKDAY = new Intl.DateTimeFormat("zh-CN", { weekday: "short", timeZone: "UTC" });
const AMOUNT = new Intl.NumberFormat("zh-CN", { notation: "compact", useGrouping: false, maximumFractionDigits: 2 });
const WIDTH = 400;
const LEFT = 56;
const RIGHT = WIDTH - 22;
const TOP = 16;
const BOTTOM = 178;

export type DailyTrendProps = {
  points: readonly DailyTrendPoint[];
  renderTransaction: (transaction: Transaction) => ReactNode;
};

// Use round grid values without giving a small refund a full interval below zero.
function amountScale(points: readonly DailyTrendPoint[]) {
  const amounts = points.map(point => point.amountCents);
  const high = Math.max(0, ...amounts);
  const low = Math.min(0, ...amounts);
  if (high === low) return { y: () => (TOP + BOTTOM) / 2, ticks: [0] };
  const target = (high - low) / 3;
  const power = 10 ** Math.floor(Math.log10(target));
  const step = Math.max(1, [1, 2, 5, 10].find(value => value * power >= target)! * power);
  const max = high < step ? high : Math.ceil(high / step) * step;
  const min = -low < step ? low : Math.floor(low / step) * step;
  const y = (cents: number) => BOTTOM - (BOTTOM - TOP) * (cents - min) / (max - min);
  const ticks = [0];
  for (let value = step; value <= max; value += step) ticks.push(value);
  for (let value = -step; value >= min; value -= step) ticks.push(value);
  if (max < step && y(0) - y(max) >= 26) ticks.push(max);
  if (-min < step && y(min) - y(0) >= 26) ticks.push(min);
  return { y, ticks };
}

export function DailySpendingTrend({ points, color, renderTransaction }: DailyTrendProps & { color: string }) {
  const [picked, setPicked] = useState<number>();
  const [expanded, setExpanded] = useState(false);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const id = useId();
  const latest = points.reduce((last, point, index) => point.items.length ? index : last, -1);
  if (latest < 0) return <p className="review-chart-empty">本月暂无符合条件的支出或退款</p>;

  const index = picked !== undefined && points[picked] ? picked : latest;
  const { date, amountCents, items } = points[index];
  const label = `${Number(date.slice(5, 7))}月${index + 1}日 ${WEEKDAY.format(new Date(date))}`;
  const open = expanded && items.length > 0;
  const last = points.length - 1;
  const { y, ticks } = amountScale(points);
  const labels = ticks.map(cents => ({ cents, text: AMOUNT.format(cents / 100) }));
  const left = labels.some(label => label.text.length >= 5) ? 78 : LEFT;
  const x = (i: number) => last ? left + i / last * (RIGHT - left) : (left + RIGHT) / 2;
  const tickCount = Math.min(points.length, 5);
  const dayTicks = Array.from({ length: tickCount }, (_, i) => Math.round(i * last / Math.max(1, tickCount - 1)));
  const line = points.map((point, i) => `${x(i)},${y(point.amountCents)}`).join(" ");

  function select(next: number) {
    setPicked(Math.max(0, Math.min(last, next)));
  }
  function move(event: PointerEvent<SVGSVGElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    const position = (event.clientX - box.left) * WIDTH / box.width;
    select(Math.round((position - left) * last / (RIGHT - left)));
  }
  function keyDown(event: KeyboardEvent<SVGSVGElement>) {
    switch (event.key) {
      case "ArrowLeft": case "ArrowDown": select(index - 1); break;
      case "ArrowRight": case "ArrowUp": select(index + 1); break;
      case "Home": select(0); break;
      case "End": select(last); break;
      default: return;
    }
    event.preventDefault();
  }

  return <>
    <svg className="review-trend-plot review-day-plot" viewBox={`0 0 ${WIDTH} 216`}
      tabIndex={0} role="slider" aria-label="每日净支出" aria-valuemin={1} aria-valuemax={points.length}
      aria-valuenow={index + 1} aria-valuetext={`${label}，净支出 ${formatMoney(amountCents)}，${items.length} 笔`}
      onKeyDown={keyDown}
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        // A vertical swipe should scroll the page without changing the selected day.
        touchStart.current = event.pointerType === "touch" ? { x: event.clientX, y: event.clientY } : null;
        if (!touchStart.current) move(event);
      }}
      onPointerMove={event => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
        const start = touchStart.current;
        if (start && Math.abs(event.clientX - start.x) < Math.max(5, Math.abs(event.clientY - start.y))) return;
        touchStart.current = null;
        move(event);
      }}
      onPointerUp={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) move(event); }}
    >
      {labels.map(({ cents, text }) => <g key={cents} aria-hidden="true">
        <line x1={left} x2={RIGHT} y1={y(cents)} y2={y(cents)} className={cents === 0 ? "review-trend-zero" : "review-trend-guide"} />
        <text x={left - 7} y={y(cents)} textAnchor="end" dominantBaseline="central">{text}</text>
      </g>)}
      {dayTicks.map(i => <text key={i} x={x(i)} y="206" textAnchor="middle" aria-hidden="true">{i + 1}日</text>)}
      <defs>
        <linearGradient id={`${id}-fill`} x2="0" y2="1">
          <stop stopColor={color} stopOpacity=".15" />
          <stop offset="1" stopColor={color} stopOpacity=".01" />
        </linearGradient>
      </defs>
      <polygon points={`${x(0)},${y(0)} ${line} ${x(last)},${y(0)}`} fill={`url(#${id}-fill)`} />
      <polyline points={line} className="review-trend-edge" strokeLinejoin="round" stroke={color} fill="none" />
      <line x1={x(index)} x2={x(index)} y1={TOP - 8} y2={BOTTOM + 7} stroke={color} strokeDasharray="3 5" opacity=".7" />
      <circle cx={x(index)} cy={y(amountCents)} r={10} fill={color} opacity=".23" />
      <circle cx={x(index)} cy={y(amountCents)} r={5.5} fill={color} stroke="var(--review-chart-surface)" strokeWidth="1.5" />
    </svg>
    <button className="review-day-readout" type="button" aria-expanded={open} aria-controls={id}
      disabled={!items.length} onClick={() => setExpanded(!expanded)}>
      <span>{label} · {items.length} 笔</span>
      <strong>{formatMoney(amountCents)}</strong>
      {items.length > 0 && <ChevronDown size={15} aria-hidden="true" />}
    </button>
    <div id={id} className="review-day-receipts" hidden={!open}>
      {open && items.map(item => <div key={item.id}>{renderTransaction(item)}</div>)}
    </div>
  </>;
}
