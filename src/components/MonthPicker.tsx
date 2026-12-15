import { useRef, useState } from "react";
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, X } from "lucide-react";

export const FIRST_MONTH = "2000-01";
export const LAST_MONTH = "2199-12";

function supportsMonthInput() {
  if (typeof document === "undefined") return true;
  const input = document.createElement("input");
  input.type = "month";
  return input.type === "month";
}

function shiftMonth(month: string, delta: number) {
  const [year, number] = month.split("-").map(Number);
  const date = new Date(year, number - 1 + delta, 1);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function MonthLabel({ month }: { month: string }) {
  const [year, number] = month.split("-").map(Number);
  return <span aria-hidden="true"><CalendarDays size={16} />{year}年{number}月</span>;
}

type Props = { month: string; onChange: (next: string) => void };

export default function MonthPicker({ month, onChange }: Props) {
  const [native] = useState(supportsMonthInput);

  return <div className="month-picker" role="group" aria-label="切换月份">
    <button className="month-step" type="button" aria-label="上个月" disabled={month <= FIRST_MONTH}
      onClick={() => onChange(shiftMonth(month, -1))}><ChevronLeft size={18} /></button>
    {native ? <label className="month-field">
      <MonthLabel month={month} />
      <input id="month" aria-label="查看月份" type="month" value={month} min={FIRST_MONTH} max={LAST_MONTH}
        onChange={event => onChange(event.target.value)} />
    </label> : <MonthDialog month={month} onChange={onChange} />}
    <button className="month-step" type="button" aria-label="下个月" disabled={month >= LAST_MONTH}
      onClick={() => onChange(shiftMonth(month, 1))}><ChevronRight size={18} /></button>
  </div>;
}

// On browsers that turn type="month" into a text field, keep direct selection
// available without forcing the user to type an invisible YYYY-MM value.
function MonthDialog({ month, onChange }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [year, number] = month.split("-").map(Number);
  const [selectedYear, setSelectedYear] = useState<number>();
  const viewYear = selectedYear ?? year;
  const firstYear = Number(FIRST_MONTH.slice(0, 4));
  const lastYear = Number(LAST_MONTH.slice(0, 4));
  return <>
    <button className="month-field" type="button" aria-haspopup="dialog"
      aria-label={`查看月份，${year}年${number}月`} onClick={() => {
        // A previous dialog's close event may arrive after a fast reopen.
        setSelectedYear(undefined);
        dialog.current?.showModal();
      }}>
      <MonthLabel month={month} />
    </button>
    <dialog className="modal month-dialog" ref={dialog} aria-label="选择月份">
      <div className="modal-header">
        <div className="month-year">
          <select value={viewYear} aria-label="年份" onChange={event => setSelectedYear(Number(event.target.value))}>
            {Array.from({ length: lastYear - firstYear + 1 }, (_, i) =>
              <option key={i} value={firstYear + i}>{firstYear + i} 年</option>)}
          </select>
          <ChevronDown size={16} aria-hidden="true" />
        </div>
        <button type="button" className="button ghost icon" aria-label="关闭" onClick={() => dialog.current?.close()}><X /></button>
      </div>
      <div className="modal-body">
        {Array.from({ length: 12 }, (_, i) => {
          const next = `${viewYear}-${String(i + 1).padStart(2, "0")}`;
          return <button type="button" key={i} className={`button ${next === month ? "primary" : "ghost"}`}
            aria-pressed={next === month} onClick={() => {
              dialog.current?.close();
              onChange(next);
            }}>{i + 1} 月</button>;
        })}
      </div>
    </dialog>
  </>;
}
