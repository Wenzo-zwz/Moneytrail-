import { useEffect, useId, useRef } from "react";
import { formatMoney } from "../lib/ledger";
import type { SmsDraft } from "../lib/smsClient";
import "../sms-batch-review.css";

type BatchItem = { id: string; draft: SmsDraft };

type Props = {
  items: readonly BatchItem[];
  selectedIds: ReadonlySet<string>;
  onChange: (ids: Set<string>) => void;
  onClose: () => void;
  onConfirm: () => void;
  busy: boolean;
  canConfirm?: boolean;
  error?: string;
};

type MerchantGroup = {
  merchant: string;
  classification: string;
  items: BatchItem[];
  amountCents: number;
};

function groupItems(items: readonly BatchItem[]) {
  const groups = new Map<string, MerchantGroup>();
  for (const item of items) {
    const merchant = item.draft.merchant.trim();
    const category = item.draft.category;
    const subcategory = item.draft.subcategory?.trim();
    const detail = subcategory === "未细分" ? "" : subcategory ?? "";
    const key = JSON.stringify([merchant, category, detail]);
    let group = groups.get(key);
    if (!group) {
      group = { merchant, classification: detail ? `${category} · ${detail}` : category, items: [], amountCents: 0 };
      groups.set(key, group);
    }
    group.items.push(item);
    group.amountCents += item.draft.amountCents;
  }
  return groups;
}

export default function SmsBatchReview({ items, selectedIds, onChange, onClose, onConfirm, busy, canConfirm = true, error }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  const groups = groupItems(items);
  const selected = items.filter(item => selectedIds.has(item.id));
  const selectedCents = selected.reduce((sum, item) => sum + item.draft.amountCents, 0);
  const allSelected = selected.length === items.length;

  useEffect(() => {
    const dialog = dialogRef.current;
    const opener = document.activeElement;
    if (!dialog) return;
    dialog.showModal();
    headingRef.current?.focus();
    return () => {
      dialog.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  function changeItems(affected: readonly BatchItem[], checked: boolean) {
    const next = new Set(selectedIds);
    for (const { id } of affected) {
      if (checked) next.add(id);
      else next.delete(id);
    }
    onChange(next);
  }

  return <dialog
    className="sms-batch-dialog"
    ref={dialogRef}
    aria-labelledby={titleId}
    aria-describedby={descriptionId}
    onCancel={event => {
      event.preventDefault();
      if (!busy) onClose();
    }}
  >
    <header className="sms-batch-header">
      <h2 id={titleId} ref={headingRef} tabIndex={-1}>批量核对</h2>
      {items.length > 0 && <p id={descriptionId}>{items.length} 笔可批量入账。未选中的短信会留在待确认。</p>}
    </header>
    <div className="sms-batch-scroll">
      {groups.size > 0 ? <ul className="sms-batch-groups" role="list">
        {[...groups].map(([key, group]) => {
          const checkedCount = group.items.filter(item => selectedIds.has(item.id)).length;
          const allChecked = checkedCount === group.items.length;
          const mixed = checkedCount > 0 && !allChecked;
          return <li className="sms-batch-group" key={key}>
            <label className="sms-batch-group-toggle">
              <input
                type="checkbox"
                aria-label={`选择整组 ${group.merchant} · ${group.classification}`}
                aria-checked={mixed ? "mixed" : allChecked}
                ref={input => { if (input) input.indeterminate = mixed; }}
                checked={allChecked}
                disabled={busy}
                onChange={event => changeItems(group.items, event.target.checked)}
              />
              <span className="sms-batch-merchant">
                <strong>{group.merchant}</strong>
                <span>{group.classification}</span>
              </span>
              <span className="sms-batch-group-total">
                <strong>{formatMoney(group.amountCents)}</strong>
                <span>{group.items.length} 笔</span>
              </span>
            </label>
            <details className="sms-batch-details">
              <summary>查看明细</summary>
              <ul className="sms-batch-items" role="list">
                {group.items.map(item => {
                  const date = item.draft.date.replace("T", " ");
                  const amount = formatMoney(item.draft.amountCents);
                  return <li key={item.id}>
                    <label>
                      <input
                        type="checkbox"
                        aria-label={`选择 ${group.merchant} ${date} ${amount}`}
                        checked={selectedIds.has(item.id)}
                        disabled={busy}
                        onChange={event => changeItems([item], event.target.checked)}
                      />
                      <time dateTime={item.draft.date}>{date}</time>
                      <strong>{amount}</strong>
                    </label>
                  </li>;
                })}
              </ul>
            </details>
          </li>;
        })}
      </ul> : <p id={descriptionId} className="sms-batch-empty">没有可批量入账的短信。</p>}
    </div>
    <footer className="sms-batch-footer">
      {error && <p className="sms-batch-error" role="alert">{error}</p>}
      {busy && <p className="sms-batch-status" role="status">正在入账…</p>}
      <div className="sms-batch-total">
        <output><span>已选合计</span> {formatMoney(selectedCents)}</output>
        <button type="button" className="button ghost small" disabled={busy || !items.length}
          onClick={() => changeItems(items, !allSelected)}>{allSelected ? "清空选择" : "全选"}</button>
      </div>
      <div className="sms-batch-actions">
        <button className="button ghost" type="button" onClick={onClose} disabled={busy}>取消</button>
        <button className="button primary" type="button" onClick={onConfirm} disabled={busy || !canConfirm || selected.length === 0}>
          确认入账 {selected.length} 笔
        </button>
      </div>
    </footer>
  </dialog>;
}
