import { canRememberMerchant, isNamedFoundation, merchantKey } from "./merchantClassification";
import { inferTransferDirection } from "./transferDetails";
import type { DraftTransaction } from "./ledger";

type ReceiptDetails = Pick<DraftTransaction, "merchant" | "date" | "amountCents">;
const ambiguousPayee = /群收款|群付款|同名|本人账户|自有账户|转存|归集|投资|储蓄|代收|代付|待到账|预计|申请|受理|未完成|未到账|银行|AA收款/i;

export function isDonationExpense(draft: Pick<DraftTransaction, "kind" | "category" | "subcategory">) {
  return draft.kind === "expense" && draft.category === "其他" && draft.subcategory === "公益捐款";
}

export function donationPayeeKey(merchant: string): string {
  const normalized = merchant.normalize("NFKC").trim();
  const foundation = /^缴费(?:财付通|微信支付)[-—:]+\s*(.+)$/.exec(normalized)?.[1];
  const payee = foundation && isNamedFoundation(foundation)
    ? foundation : /^(?:转账|转出)(?:财付通|微信支付|微信|支付宝|银联)[-—:]+\s*(.+)$/.exec(normalized)?.[1];
  return payee && !ambiguousPayee.test(payee) && canRememberMerchant(payee) ? merchantKey(payee) : "";
}

export function matchesOutgoingDonationReceipt(original: ReceiptDetails & Pick<DraftTransaction, "kind">, next: ReceiptDetails, raw?: string | null) {
  if (!raw || (original.kind !== "expense" && original.kind !== "transfer")
    || original.amountCents !== next.amountCents || original.date !== next.date) return false;
  const normalizedRaw = raw.normalize("NFKC").trim();
  if (!/^尾号[0-9xX*]{4}卡(?:\d{4}年)?\d{1,2}月\d{1,2}日\d{1,2}:\d{2}支出\(.*【工商银行】$/.test(normalizedRaw)
    || inferTransferDirection(normalizedRaw) !== "out") return false;
  const payee = donationPayeeKey(original.merchant);
  return Boolean(payee && normalizedRaw.includes(`(${original.merchant.normalize("NFKC").trim()})`)
    && payee === (donationPayeeKey(next.merchant) || merchantKey(next.merchant)));
}
