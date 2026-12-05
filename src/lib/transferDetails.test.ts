import { describe, expect, it } from "vitest";
import { inferTransferDirection, readTransferDetails, writeTransferDetails, type TransferDetails } from "./transferDetails";

describe("transfer details storage", () => {
  const cases: [TransferDetails, string | undefined][] = [
    [{}, undefined],
    [{ purpose: "本人账户划转" }, "本人账户划转"],
    [{ direction: "in" }, "转入"],
    [{ direction: "out" }, "转出"],
    [{ purpose: "本人账户划转", direction: "in" }, "本人账户划转 · 转入"],
    [{ purpose: "本人账户划转", direction: "out" }, "本人账户划转 · 转出"],
    [{ purpose: "储蓄与投资", direction: "in" }, "储蓄与投资 · 转回"],
    [{ purpose: "储蓄与投资", direction: "out" }, "储蓄与投资 · 存入"],
    [{ purpose: "代收代付", direction: "in" }, "代收代付 · 代收"],
    [{ purpose: "代收代付", direction: "out" }, "代收代付 · 代付"],
  ];
  it.each(cases)("round-trips %j in the existing detail field", (detail, encoded) => {
    expect(writeTransferDetails(detail)).toBe(encoded);
    expect(readTransferDetails(encoded)).toEqual(detail);
  });
  it.each(["历史自定义", "储蓄与投资 · 转出", "商品购物 · 转入", "代收代付 · 代收 · 额外文字"])(
    "leaves unknown legacy detail unavailable in the new controls (%s)",
    value => expect(readTransferDetails(value)).toEqual({}),
  );
});

describe("transfer direction evidence", () => {
  it.each([
    ["尾号1234卡12月5日09:00收入（本人账户互转）１，２００．００元，余额2000元。【工商银行】", "in"],
    ["【中国建设银行】您的账户转出金额为人民币100.00元，余额200元。", "out"],
    ["〖招商银行〗您汇入100元，余额200元。", "in"],
    ["[中国银行]尾号1234卡支出（本人账户划转）¥100元。", "out"],
  ])("only suggests the explicit direction for %s", (text, direction) => {
    expect(inferTransferDirection(text)).toBe(direction);
  });
  it.each([
    undefined, null, "",
    "本人账户互转100元【工商银行】",
    "尾号1234卡转账金额100元【工商银行】",
    "尾号1234卡转入100元",
    "尾号1234卡转入10元，转出20元【工商银行】",
    "尾号1234卡转出(本人账户转入)10元【工商银行】",
    "尾号1234卡转入10元，入账20元【工商银行】",
    "尾号1234卡转入退款100元【工商银行】",
    "尾号1234卡申请转出100元【工商银行】",
    "尾号1234卡转入100元失败【工商银行】",
    "尾号1234卡转出18,xxx元，余额1234元【工商银行】",
    "尾号1234卡转出18元xx，余额1234元【工商银行】",
    "尾号1234卡转出-18元【工商银行】",
    "尾号1234卡转入0元【工商银行】",
    "尾号1234卡转入100元，验证码1234【工商银行】",
    "尾号1234卡转入，余额100元【工商银行】",
  ])("requires manual direction when the evidence is ambiguous (%s)", text => {
    expect(inferTransferDirection(text)).toBeUndefined();
  });
});
