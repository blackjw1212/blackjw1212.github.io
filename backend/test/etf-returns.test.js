import test from "node:test";
import assert from "node:assert/strict";
import { yahooReturns, hasFullYear, snapSplitRatio, hasNoPriceLimit, confirmedPeriod } from "../../scripts/update-etf-returns.mjs";

// 造一段日線回應。ratios 是逐日的價格比值，dividendDrag 讓 adjclose 與 raw 分道揚鑣。
function chart(closes, { adj = null, startDays = 365 } = {}) {
  const day = 86400;
  const end = Math.floor(Date.parse("2026-08-06T00:00:00Z") / 1000);
  const timestamp = closes.map((_, i) => end - (closes.length - 1 - i) * Math.round(startDays * day / (closes.length - 1)));
  return {
    chart: {
      result: [{
        timestamp,
        indicators: {
          quote: [{ close: closes }],
          adjclose: adj ? [{ adjclose: adj }] : undefined,
        },
      }],
    },
  };
}

test("snapSplitRatio only accepts ratios close to a clean split", () => {
  // 實測 0052：2025-11-17 單日比值 0.1431，對應 1:7
  assert.equal(snapSplitRatio(0.1431), 1 / 7);
  assert.equal(snapSplitRatio(0.5012), 0.5);
  assert.equal(snapSplitRatio(2.004), 2);
  // 實測 00738U：0.6885 不貼近任何乾淨比例 → 不猜
  assert.equal(snapSplitRatio(0.6885), null);
  assert.equal(snapSplitRatio(0.77), null);
});

test("a plain series gives price and total return, dividends only add", () => {
  const out = yahooReturns(chart([100, 110, 120], { adj: [95, 105, 120] }));
  assert.equal(out.priceReturn1y, 20);      // 100 → 120
  assert.equal(out.totalReturn1y, 26.3);    // 95 → 120
  assert.ok(out.totalReturn1y > out.priceReturn1y, "配息只會加分");
  assert.equal(out.spanDays, 365);
  assert.equal(out.splitsApplied, undefined);
});

// 這是整支腳本存在的理由。Yahoo 的 adjclose 不還原台股 ETF 分割，
// 且 events.splits 是空的（0052 日線月線都查過），直接相除會得到 −73%。
test("a 1:7 split is corrected instead of being read as a 86% crash", () => {
  // 100 → 105 →（1:7 分割）→ 15 → 16。分割以外的每一步都要守住 ±10%，
  // 否則會被當成另一個無法解釋的跳動（寫這條測試時就先踩到一次）。
  const raw = [100, 105, 15, 16];
  const out = yahooReturns(chart(raw, { adj: raw }));
  assert.equal(out.splitsApplied, 1);
  // 校正後起點 100 × (1/7) = 14.2857，終點 16 → +12%
  assert.equal(out.priceReturn1y, 12);
  assert.equal(out.totalReturn1y, 12);
  assert.ok(out.priceReturn1y > 0, "分割不得被讀成崩跌");
});

// 風險側的指標同樣要用校正後的序列。用原始價格的話 0052 的 1:7 分割
// 會變成 −86% 的單日回撤，把整個風險評分毀掉。
test("a split is not counted as a drawdown", () => {
  const raw = [100, 105, 15, 16];
  const out = yahooReturns(chart(raw, { adj: raw }));
  assert.equal(out.splitsApplied, 1);
  // 校正後序列為 14.29 / 15 / 15 / 16，一路向上，只有第一段的微小回落
  assert.ok(out.maxDrawdown1y > -5, `分割被當成回撤了：${out.maxDrawdown1y}%`);
  assert.ok(out.maxDrawdown1y <= 0, "回撤不可能為正");
});

test("drawdown measures peak-to-trough, not first-to-last", () => {
  // 100 → 110（峰）→ 99 → 105：末值高於起點，但中間確實跌過 10%
  const series = [100, 110, 99, 105];
  const out = yahooReturns(chart(series, { adj: series }));
  assert.equal(out.priceReturn1y, 5, "總報酬是首末相除");
  assert.equal(out.maxDrawdown1y, -10, "回撤要抓峰谷，110 → 99 是 −10%");
});

test("volatility needs enough samples and rises with choppiness", () => {
  const steady = Array.from({ length: 60 }, (_, i) => 100 * (1.001 ** i));
  const choppy = Array.from({ length: 60 }, (_, i) => 100 * (1.001 ** i) * (i % 2 ? 1.05 : 0.95));
  const a = yahooReturns(chart(steady, { adj: steady }));
  const b = yahooReturns(chart(choppy, { adj: choppy }));
  assert.ok(a.volatility1y >= 0);
  assert.ok(b.volatility1y > a.volatility1y * 5, "波動大的序列要算出明顯較高的波動度");
  // 樣本太少就不發布，不要用 3 個點硬算年化波動
  const tiny = yahooReturns(chart([100, 101, 102], { adj: [100, 101, 102] }));
  assert.equal(tiny.volatility1y, undefined);
  assert.ok(tiny.maxDrawdown1y != null, "回撤只要有兩點就算得出來，不受樣本數門檻限制");
});

test("an unexplained jump is skipped rather than guessed", () => {
  // 0.6885 不是乾淨的分割比例——用觀測值當係數會把當天最多 10% 的真實漲跌
  // 一起吃進去，讓整段歷史偏移，所以整檔不發布
  const out = yahooReturns(chart([100, 100, 68.85, 70]));
  assert.ok(out.skip, "應該跳過");
  assert.match(out.skip, /unexplained/);
});

// 同一組資料、兩種門檻，判定必須不同。這是整個 bug 的核心：
// 2026-07-31 台股 0050 漲停 +10.00%，四檔正2 同步 +18.2~18.8%——對一般 ETF
// 那是不可能的行情（必為分割），對 2x 槓桿卻是設計行為。舊版只有一組門檻，
// 把規模 2,690 億的 00631L 整檔丟掉。
test("an 18.75% day is a split for a normal ETF but normal action for a 2x fund", () => {
  const series = [100, 100, 118.75, 120];   // 實測 00631L 28.38 → 33.70 的比值
  const asNormal = yahooReturns(chart(series, { adj: series }));
  assert.ok(asNormal.skip, "一般 ETF：超出 ±10% 漲跌幅，必須當成分割處理");
  assert.match(asNormal.skip, /unexplained/);

  const asLeveraged = yahooReturns(chart(series, { adj: series }), { leveraged: true });
  assert.ok(!asLeveraged.skip, "2x 槓桿：+18.75% 是追蹤指數 +9.4% 的兩倍，正常行情");
  assert.equal(asLeveraged.splitsApplied, undefined, "不得誤套用分割校正");
  assert.equal(asLeveraged.priceReturn1y, 20);
});

// 放寬門檻不得讓槓桿標的漏掉真正的分割
test("the wider leveraged band still catches a real split", () => {
  const series = [100, 105, 52.5, 55];   // 1:2 分割
  const out = yahooReturns(chart(series, { adj: series }), { leveraged: true });
  assert.equal(out.splitsApplied, 1);
  assert.ok(out.priceReturn1y > 0, "分割不得被讀成腰斬");
});

test("normal daily moves inside the 10% limit are never treated as splits", () => {
  // 台股漲跌幅 ±10%：連續跌停也不該觸發分割偵測
  const out = yahooReturns(chart([100, 90, 81, 72.9]));
  assert.equal(out.splitsApplied, undefined);
  assert.equal(out.priceReturn1y, -27.1);
});

test("adjclose gaps fall back to price return instead of faking a total return", () => {
  const out = yahooReturns(chart([100, 110, 120], { adj: null }));
  assert.equal(out.priceReturn1y, 20);
  assert.equal(out.totalReturn1y, undefined, "沒有 adjclose 就不得拿 raw 假裝成總報酬");
});

test("a short history is not publishable as a one-year return", () => {
  assert.equal(hasFullYear(yahooReturns(chart([100, 108], { startDays: 200 }))), false);
  assert.equal(hasFullYear(yahooReturns(chart([100, 108], { startDays: 365 }))), true);
  assert.equal(hasFullYear({ skip: "whatever" }), false);
  assert.equal(hasFullYear(null), false);
});

// ── 2026-12-23 審查：以下每一條都對應線上實際出現過的錯數字 ──

const dayBefore = (n) => new Date(Date.parse("2026-08-06T00:00:00Z") - n * 86400000).toISOString().slice(0, 10);

test("a large dividend is not mistaken for an impossible price move", () => {
  // 00917 2026-01-19 配 3.5 元，那一步價格比 0.8257；舊寫法把它之前全部截掉
  const raw = [20, 20, 16.5, 17];
  const options = { dividends: [{ date: dayBefore(125), dps: 3.5 }] };
  assert.ok(yahooReturns(chart(raw, { adj: raw })).skip, "沒有配息紀錄時維持不猜");
  const out = yahooReturns(chart(raw, { adj: raw }), options);
  assert.ok(!out.skip);
  assert.equal(out.priceReturn1y, -15);
});

test("a dividend Yahoo forgot is added back, one it already has is not added twice", () => {
  const raw = [20, 20, 18.5, 19];
  const dividends = [{ date: dayBefore(125), dps: 1 }];
  const missing = yahooReturns(chart(raw, { adj: raw }), { dividends });
  assert.equal(missing.dividendsAdded, 1);
  assert.equal(missing.totalReturn1y, 0, "19 ÷ (20 × 0.95) − 1");
  const present = yahooReturns(chart(raw, { adj: [19, 19, 18.5, 19] }), { dividends });
  assert.equal(present.dividendsAdded, undefined);
  assert.equal(present.totalReturn1y, 0);
});

test("a dividend the exchange never saw is taken out, but only inside the confirmed period", () => {
  const raw = [20, 20, 19.8, 20];
  const adj = [19, 19, 19.8, 20];
  const inside = yahooReturns(chart(raw, { adj }), { confirmed: { from: "2024-11-01", to: "2026-08-06" } });
  assert.equal(inside.dividendsDropped, 1);
  assert.equal(inside.totalReturn1y, 0);
  const outside = yahooReturns(chart(raw, { adj }), { confirmed: { from: "2026-08-01", to: "2026-08-06" } });
  assert.equal(outside.dividendsDropped, undefined, "官方沒窮舉過的期間不可以說它是假的");
});

test("inside the confirmed period the size of the step is the exchange's, not Yahoo's", () => {
  // 00917 2026-01-19：前收 31.80、配 3.5 元該跳 1.124 倍，Yahoo 跳了兩次、一年總報酬印成 +14.2%
  const confirmed = { from: "2024-11-01", to: "2026-08-06" };
  const dividends = [{ date: dayBefore(125), dps: 1 }];
  const raw = [20, 20, 18.5, 19];
  const twice = yahooReturns(chart(raw, { adj: [18, 18, 18.5, 19] }), { dividends, confirmed });
  assert.equal(twice.dividendsResized, 1);
  assert.equal(twice.totalReturn1y, 0, "19 ÷ (20 × 0.95) − 1");
  const right = yahooReturns(chart(raw, { adj: [19, 19, 18.5, 19] }), { dividends, confirmed });
  assert.equal(right.dividendsResized, undefined);
  assert.equal(right.totalReturn1y, 0);
  const none = yahooReturns(chart(raw, { adj: raw }), { dividends, confirmed });
  assert.equal(none.dividendsAdded, 1);
  assert.equal(none.totalReturn1y, 0);
  // 缺還原價的標的照舊不發總報酬，不可以因為有配息紀錄就自己造一條出來
  assert.equal(yahooReturns(chart(raw, { adj: [null, null, null, null] }), { dividends, confirmed }).totalReturn1y, undefined);
});

test("the exchange's split record wins when the split day itself moved", () => {
  // 0053 在 2026-12-08 1 拆 8、當天跌 7%：0.1162 不貼近 1/8 也不貼近 1/9
  const raw = [200, 210, 24.4, 24];
  assert.ok(yahooReturns(chart(raw, { adj: raw })).skip);
  const out = yahooReturns(chart(raw, { adj: raw }), { splits: [{ date: dayBefore(122), ratio: 8 }] });
  assert.equal(out.splitsApplied, 1);
  assert.equal(out.priceReturn1y, -4, "24 ÷ (200 ÷ 8) − 1");
});

test("a crash in a fund without price limits stays in the record", () => {
  // 00757 2025-04-07 一天 −16%。截掉它等於把最糟的一天從回撤裡拿掉
  const raw = [100, 100, 83.9, 88];
  assert.ok(yahooReturns(chart(raw, { adj: raw })).skip, "有漲跌幅限制的仍然視為資料異常");
  const out = yahooReturns(chart(raw, { adj: raw }), { noLimit: true });
  assert.equal(out.wideMoves, 1);
  assert.equal(out.maxDrawdown1y, -16.1);
  // 隔一筆就彈回原位的是壞報價，不是行情（009828 2026-11-24：6.28 → 8.05 → 6.21）
  const spike = [6.28, 6.28, 8.05, 6.21];
  assert.ok(yahooReturns(chart(spike, { adj: spike }), { noLimit: true }).skip);
  // 一天 −20% 不可以被當成 5 併 4 的「分割」校正掉
  assert.equal(snapSplitRatio(0.8), null);
});

test("only a portfolio of Taiwan stocks is assumed to have the 10% limit", () => {
  assert.equal(hasNoPriceLimit({ sectorMix: { coveredWeight: 70, unclassifiedWeight: 0 } }), false);
  assert.equal(hasNoPriceLimit({ sectorMix: { coveredWeight: 94.7, unclassifiedWeight: 94.7 } }), true);
  assert.equal(hasNoPriceLimit({}), true, "債券、期貨沒有成分股資料，也沒有漲跌幅限制");
});

test("a dividend that merely aged out of the archive is not called fake", () => {
  // 官方確認從 2024-11-01 起，存檔卻已剪到 2024-11-26：中間那幾週什麼都不能斷言
  const history = { start: "2024-11-26", official: { twse: { from: "2024-11-01", to: "2026-12-23" } } };
  assert.deepEqual(confirmedPeriod(history, "twse"), { from: "2024-12-07", to: "2026-12-23" });
  assert.equal(confirmedPeriod(history, "tpex"), null);
  assert.equal(confirmedPeriod({}, "twse"), null);
});

// 0053 於 2026-12-08 1 拆 8、當天又跌 7%：價格比 0.1162，光看比例認不出來，整檔報酬被丟掉
test("an official split record explains a split day that also moved", async () => {
  const { knownSplitFactor } = await import("../../scripts/update-etf-returns.mjs");
  const splits = [{ date: "2026-12-08", ratio: 8 }];
  assert.equal(knownSplitFactor(0.1162, "2026-12-08", splits), 1 / 8);
  assert.equal(knownSplitFactor(0.1162, "2026-08-08", splits), null, "日期對不上不能套");
  assert.equal(knownSplitFactor(0.05, "2026-12-08", splits), null, "扣掉分割還是不合法的漲跌");
  assert.equal(knownSplitFactor(0.1162, "2026-12-08", undefined), null);
});
