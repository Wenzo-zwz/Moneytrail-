import { IncomeEye, useIncomePrivacy } from "./IncomePrivacy";
import { ChevronRight } from "lucide-react";
import { useId, useMemo } from "react";
import { spendingPulse } from "../lib/dailyLedger";
import { formatMoney, type MonthSummary, type Transaction } from "../lib/ledger";

function SpendingLine({ series }: { series: number[] }) {
  const id = useId();
  const hi = Math.max(...series);
  const lo = Math.min(...series);
  if (lo === hi || series.length < 3) return null;
  const y = (v: number) => 53 - 46 * (v - lo) / (hi - lo);
  const path = series.map((v, i) => `${i ? "L" : "M"}${i * 200 / (series.length - 1)},${y(v)}`).join(" ");
  return <div className="spending-line" role="img" aria-label={`月初至${series.length - 1}日的累计净支出走势，最高 ${formatMoney(hi)}，最低 ${formatMoney(lo)}`}>
    <svg viewBox="0 0 200 60" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="currentColor" stopOpacity=".24" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={path + " L200,60 H0 Z"} fill={`url(#${id})`} />
      <path d={path} stroke="currentColor" strokeWidth="2" strokeLinejoin="round" fill="none" vectorEffect="non-scaling-stroke" />
      {lo < 0 && <path d={`M0,${y(0)} h200`} stroke="currentColor" strokeDasharray="3 4" opacity=".45" />}
    </svg>
    <i style={{ top: `${y(series[series.length - 1]) / 60 * 100}%` }} />
  </div>;
}

type Props = {
  entries: Transaction[];
  stats: MonthSummary;
  month: string;
  today: string;
  checkedMonths: string[];
  onReview: () => void;
  onIncome: () => void;
};

export default function OverviewBill({ entries, stats, month, today, checkedMonths, onReview, onIncome }: Props) {
  const pulse = useMemo(() => spendingPulse(entries, month, today, checkedMonths), [entries, month, today, checkedMonths]);
  const change = pulse?.change;
  const net = formatMoney(stats.netCents);
  const { locked, requestUnlock } = useIncomePrivacy();
  const income = locked ? "••••••" : formatMoney(stats.incomeCents);
  const balance = locked ? "••••••" : formatMoney(stats.incomeCents - stats.netCents);
  return <section className="hero-card full-width" aria-label="本月账单">
    <div className="hero-top">
      <span className="hero-label">本月净支出</span>
      <button type="button" className="hero-review" onClick={onReview}>查看复盘 <ChevronRight size={15} /></button>
    </div>
    <div className="hero-metrics">
      <div className="hero-main">
        <div className="hero-amount" data-long={net.length > 10}>{net}</div>
        {pulse && change != null && <div className="hero-change">
          较{pulse.period} {change === 0 ? "持平" : <strong className={change < 0 ? "less" : "more"}>
            {change < 0 ? "少花" : "多花"} {formatMoney(Math.abs(change))}
          </strong>}
        </div>}
      </div>
      {pulse && pulse.series.length > 0 && <SpendingLine series={pulse.series} />}
    </div>
    {stats.refundCents > 0 && <p className="hero-sub">
      <span>支出 {formatMoney(stats.expenseCents)}</span><span>退款 {formatMoney(stats.refundCents)}</span>
    </p>}
    <div className="hero-bottom" data-locked={locked} data-long={Math.max(income.length, balance.length) > 12}>
      <dl className="hero-income">
        <dt>
          <button className="income-link" type="button" aria-label={locked ? "解锁本月收入" : "查看本月收入明细"}
            onClick={locked ? requestUnlock : onIncome}>本月收入 {!locked && <ChevronRight size={14} />}</button>
          <IncomeEye allowSetup />
        </dt>
        <dd>{income}</dd>
      </dl>
      <dl className="hero-balance"><dt>本月结余</dt><dd>{balance}</dd></dl>
    </div>
  </section>;
}
