import { describe, expect, it } from "vitest";
import { frequentMerchants } from "./frequentMerchants";
import type { Transaction } from "./ledger";

const now = "2026-12-07T20:00";
const purchase = (merchant: string, overrides: Partial<Transaction> = {}): Transaction => ({
  id: "one", kind: "expense", date: "2026-12-06T10:00", amountCents: 1270,
  category: "食品酒水", subcategory: "食品采购", merchant, source: "sms",
  note: "只属于原账目", sourceRef: "original", smsEvidence: { text: "凭据" }, ...overrides,
});
const repeat = (merchant: string, overrides?: Partial<Transaction>) => [
  purchase(merchant, overrides), purchase(merchant, { id: "two", date: "2026-12-03T10:00", ...overrides }),
];

describe("frequent manual expense shortcuts", () => {
  it("matches payment aliases, retains the branch and never copies other transaction data", () => {
    const history = [
      purchase("消费抖音支付-ABC（北店）"),
      purchase("财付通-abc(北店)", { id: "two", date: "2026-12-04T10:00" }),
      purchase("ABC(南店)", { id: "three" }),
    ];
    const original = structuredClone(history);
    expect(frequentMerchants(history, now)).toStrictEqual([
      { merchant: "ABC(北店)", category: "食品酒水", subcategory: "食品采购" },
    ]);
    expect(history).toStrictEqual(original);
    expect(frequentMerchants([], now)).toEqual([]);
  });

  it("ranks by frequency then recency and limits the row to three shortcuts", () => {
    const history = [
      ...repeat("老街面包店", { date: "2026-11-20T09:00" }),
      ...repeat("职工食堂", { date: "2026-11-03T09:00" }),
      purchase("职工食堂", { date: "2026-11-02T09:00" }),
      ...repeat("熟食小铺", { date: "2026-12-04T10:00" }),
      ...repeat("社区商店"),
    ];
    for (const list of [history, [...history].reverse()]) {
      expect(frequentMerchants(list, now).map(item => item.merchant)).toEqual(["职工食堂", "社区商店", "熟食小铺"]);
    }
  });

  it("excludes future and old purchases while retaining the first day of the calendar window", () => {
    expect(frequentMerchants([
      ...repeat("已过期商户", { date: "2026-09-08T23:59" }),
      ...repeat("首日商户", { date: "2026-09-09T00:00" }),
      ...repeat("尚未发生", { date: "2026-12-07T20:01" }),
    ], now).map(item => item.merchant)).toEqual(["首日商户"]);
  });

  it("excludes refunds, transfers, income, unsorted purchases, shared names and ambiguous recipients", () => {
    expect(frequentMerchants([
      ...repeat("收入方", { kind: "income" }), ...repeat("转出方", { kind: "transfer" }),
      ...repeat("原付款方", { kind: "refund" }), ...repeat("巷口小店", { category: "待分类" }),
      ...["支付宝", "美团", "京东", "转账财付通-微信转账", "群收款", "AA收款", "待补充商户", "消费财付通", "某店退款", "零钱通", "A".repeat(151)].flatMap(merchant => repeat(merchant)),
    ], now)).toEqual([]);
  });

  it("discards inconsistent or pending categories even when two other purchases agree", () => {
    for (const override of [{ category: "待分类" }, { category: "其他" }, { subcategory: "堂食聚餐" }]) {
      expect(frequentMerchants([
        purchase("便利购"), purchase("支付宝-便利购", override), ...repeat("微信支付-便利购"),
      ], now)).toEqual([]);
    }
  });

  it("normalizes legacy expense labels before comparing purchases", () => {
    expect(frequentMerchants([
      purchase("北京轨道交通", { category: "交通", subcategory: "公共交通" }),
      purchase("消费抖音支付-北京轨道交通", { category: "交通出行", subcategory: "公共交通" }),
    ], now)).toEqual([{ merchant: "北京轨道交通", category: "交通出行", subcategory: "公共交通" }]);
  });

  it("keeps literal merchant names intact and requires a valid date", () => {
    const purchases = repeat("微信小店（北门）");
    expect(frequentMerchants(purchases, now)[0].merchant).toBe("微信小店（北门）");
    expect(frequentMerchants(purchases, "")).toEqual([]);
  });
});
