import { parseAmount } from "./ledger";
import { SMS_BANKS } from "./smsBanks";

export const TRANSFER_PURPOSES = ["本人账户划转", "储蓄与投资", "代收代付"] as const;
export type TransferPurpose = typeof TRANSFER_PURPOSES[number];
export type TransferDirection = "in" | "out";
export type TransferDetails = { purpose?: TransferPurpose; direction?: TransferDirection };

const labels: Record<TransferPurpose, Record<TransferDirection, string>> = {
  本人账户划转: { in: "转入", out: "转出" },
  储蓄与投资: { in: "转回", out: "存入" },
  代收代付: { in: "代收", out: "代付" },
};

export function transferDirectionLabel(direction: TransferDirection, purpose: TransferPurpose = "本人账户划转") {
  return labels[purpose][direction];
}

function directionFromLabel(label: string, purpose?: TransferPurpose) {
  return (["in", "out"] as const).find(direction => transferDirectionLabel(direction, purpose) === label);
}

export function readTransferDetails(value?: string): TransferDetails {
  if (!value) return {};
  const [first, second, rest] = value.split("·").map(part => part.trim());
  if (rest !== undefined) return {};
  const purpose = TRANSFER_PURPOSES.find(option => option === first);
  if (purpose) {
    if (second === undefined) return { purpose };
    const direction = directionFromLabel(second, purpose);
    return direction ? { purpose, direction } : {};
  }
  if (second !== undefined) return {};
  const direction = directionFromLabel(first);
  return direction ? { direction } : {};
}

export function writeTransferDetails({ purpose, direction }: TransferDetails): string | undefined {
  return [purpose, direction && transferDirectionLabel(direction, purpose)].filter(Boolean).join(" · ") || undefined;
}

const bankNames = [...new Set(["中国工商银行", ...SMS_BANKS.flatMap(bank => bank.signatureNames)])].join("|");
const bankSignature = new RegExp(`(?:【(?:${bankNames})】|〖(?:${bankNames})〗|\\[(?:${bankNames})\\])`);
const inbound = "转入|汇入|入账|到账|收入";
const outbound = "转出|汇出|出账|支出|扣款";
const inboundTerm = new RegExp(inbound);
const outboundTerm = new RegExp(outbound);
const transactionAmount = new RegExp(
  `(?:${inbound}|${outbound})[\\s,:]*(?:金额\\s*(?:为|是)?\\s*:?\\s*)?((?:(?:人民币|RMB|CNY|¥)\\s*)?(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d{1,2})?\\s*元)(?![\\dXx*×•])`,
  "gi",
);
const uncertainTransaction = /群收款|退款|退回|冲正|撤销|失败|未成功|取消|申请|已受理|尚未|未到账|未收到|未完成|待到账|预计|将于|待支付|待付款|处理中|验证码|校验码|动态码|密码|\bOTP\b/i;

/** Only suggest a direction for one explicit, completed bank transaction amount. */
export function inferTransferDirection(raw?: string | null): TransferDirection | undefined {
  if (!raw) return undefined;
  const text = raw.normalize("NFKC");
  if (!bankSignature.test(text) || uncertainTransaction.test(text)) return undefined;
  const hasInbound = inboundTerm.test(text);
  const hasOutbound = outboundTerm.test(text);
  if (hasInbound === hasOutbound) return undefined;

  // A merchant or purpose in parentheses can separate the action from its amount.
  const withoutMemo = text.replace(/\([^()\r\n]*\)/g, " ");
  const amounts = [...withoutMemo.matchAll(transactionAmount)];
  if (amounts.length !== 1 || parseAmount(amounts[0][1]) === null) return undefined;
  return hasInbound ? "in" : "out";
}
