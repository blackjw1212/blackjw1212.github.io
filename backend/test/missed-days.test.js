// 掉班的交易日要補回月桶。2026-12-23 對帳發現 11 個交易日從沒進過存檔，
// 而現有的檢查（feed 的高低點＝月桶極值）看不見——兩邊一起少，仍然互相一致。
import test from "node:test";
import assert from "node:assert/strict";
import { weekdaysBetween, parseTpexDailyQuotes, mergeDay, syncMissedDays, MAX_PER_RUN } from "../../scripts/missed-days.mjs";

const store = () => ({
  adjusted: { "6669@2026-09-02": { f: 0.335, k: "stock" } },
  stocks: { 2330: { m: { "2026-08": [2445, 2310] } }, 6669: { m: { "2026-08": [2400, 2200] } } },
});
const tpex = (date, data) => ({ tables: [{ date, fields: ["代號", "名稱", "收盤 ", "最高 ", "最低"], data }] });
const parseTwse = (payload) => ({ date: payload.date, rows: payload.rows || [] });
const run = (acc, overrides) => syncMissedDays(acc, {
  previousDates: null, marketDates: { twse: "2026-12-23", tpex: "2026-12-22" }, floorMonth: "2025-12",
  parseTwse, delayMs: 0, fetchJson: async () => { throw new Error("unexpected fetch"); }, ...overrides,
});

test("the gap between two runs is every weekday strictly between them", () => {
  assert.deepEqual(weekdaysBetween("2026-10-19", "2026-10-22"), ["2026-10-20", "2026-10-21"]);
  assert.deepEqual(weekdaysBetween("2026-10-16", "2026-10-19"), [], "週末不是掉班");
  assert.deepEqual(weekdaysBetween("2026-10-19", "2026-10-19"), []);
  assert.deepEqual(weekdaysBetween("2025-01-01", "2026-10-19"), [], "隔太久代表 feed 重建過");
});

test("a backfilled day widens the bucket in today's share basis", () => {
  const acc = store();
  mergeDay(acc, "2026-08-21", [
    { code: "2330", high: 2500, low: 2320 },
    { code: "6669", high: 7800, low: 6000 },      // 9/2 除權之前的原始價，要 ×0.335
    { code: "9999", high: 10, low: 9 },            // 存檔沒有的不憑空建立
  ]);
  assert.deepEqual(acc.stocks["2330"].m["2026-08"], [2500, 2310]);
  assert.deepEqual(acc.stocks["6669"].m["2026-08"], [2613, 2010]);
  assert.equal(acc.stocks["9999"], undefined);
});

test("a skipped session is queued, fetched and crossed off; a holiday is only crossed off", async () => {
  const acc = store();
  const asked = [];
  const out = await run(acc, {
    previousDates: { twse: "2026-10-08", tpex: "2026-10-08" }, marketDates: { twse: "2026-10-13", tpex: "2026-10-13" },
    fetchJson: async (url) => {
      asked.push(url);
      if (/MI_INDEX/.test(url) && /20261009/.test(url)) return { stat: "很抱歉，沒有符合條件的資料!" };
      if (/MI_INDEX/.test(url)) return { date: "2026-10-12", rows: [{ code: "2330", high: 2400, low: 2300 }] };
      return tpex("115/10/12", [["6669", "x", "1", "1,000", "900"]]);
    },
  });
  assert.deepEqual(out.errors, []);
  assert.deepEqual(acc.pendingDays, { twse: [], tpex: [] });
  assert.deepEqual(acc.stocks["2330"].m["2026-10"], [2400, 2300]);
  assert.equal(asked.filter((u) => /tpex/.test(u)).length, 1, "證交所說 10/9 休市就不必再問櫃買");
});

test("a failed or mismatched answer keeps the day queued and lets the others through", async () => {
  const days = ["2026-08-19", "2026-08-20", "2026-08-21", "2026-08-24"];
  const acc = { ...store(), pendingDays: { twse: days, tpex: [] } };
  const first = await run(acc, { fetchJson: async () => ({ stat: "OK", date: "2026-12-23", rows: [{ code: "2330", high: 9999, low: 1 }] }) });
  assert.equal(first.errors.length, MAX_PER_RUN);
  assert.deepEqual(acc.pendingDays.twse, days, "回的是別天的資料，不可以併進來也不可以劃掉");
  assert.deepEqual(acc.stocks["2330"].m["2026-08"], [2445, 2310]);
  const asked = [];
  await run(acc, { fetchJson: async (url) => { asked.push(url); throw new Error("307"); } });
  assert.match(asked[0], /20260824/, "失敗過的排後面，沒試過的先試");
});

test("an unreadable TPEX table is an error, not a holiday", () => {
  assert.throws(() => parseTpexDailyQuotes({ tables: [] }), /no table/);
  assert.throws(() => parseTpexDailyQuotes({ tables: [{ fields: ["foo"], data: [] }] }), /代號/);
  assert.deepEqual(parseTpexDailyQuotes(tpex("115/08/18", [["8299", "群聯", "1", "1,000", "900"], ["00888", "x", "1", "2", "1"]])),
    { date: "2026-08-18", rows: [{ code: "8299", high: 1000, low: 900 }] });
});
