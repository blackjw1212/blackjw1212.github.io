// 掉班的交易日，補進 data/market-52w.json 的月桶。
//
// 月桶只吃「這一班抓到的最新交易日」。某一天所有班次都失敗或推不上去，那天的最高最低就
// 永遠不會進來，而且沒有任何東西會紅——月桶與 feed 仍然互相一致。2026-12-23 用 git 歷史
// 逐日對帳才看見：8/19～8/27、10/14、10/20、10/21、10/23 共 11 個交易日從沒進過存檔，
// 其餘每一天的極值都與月桶逐檔相同（1,733／1,733 檔）。
//
// 做法：每班比對前一班與這一班的收盤日，中間跳過的平日記進存檔的 pendingDays，
// 每班最多補 MAX_PER_RUN 天（證交所會限速，見 CLAUDE.md），補到或確認是休市日才劃掉。
// 抓不到就留著下一班再試，不猜。
import { rocDateToIso } from "./corporate-actions.mjs";

export const MAX_PER_RUN = 3;
const MARKETS = ["twse", "tpex"];
const GIVE_UP_GAP_DAYS = 60;   // 前後兩班差這麼多代表 feed 本身剛重建，不當成掉班

const URLS = {
  twse: (iso) => `https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?date=${iso.replace(/-/g, "")}&type=ALLBUT0999&response=json`,
  tpex: (iso) => `https://www.tpex.org.tw/www/zh-tw/afterTrading/dailyQuotes?date=${iso.replace(/-/g, "%2F")}&id=&response=json`,
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 兩個收盤日之間（不含兩端）的平日。國定假日也會列進來，抓的時候才由交易所的回應排除。
export function weekdaysBetween(from, to) {
  const start = Date.parse(from + "T00:00:00Z");
  const end = Date.parse(to + "T00:00:00Z");
  if (!Number.isFinite(start) || !Number.isFinite(end) || end - start > GIVE_UP_GAP_DAYS * 86400000) return [];
  const out = [];
  for (let t = start + 86400000; t < end; t += 86400000) {
    if (new Date(t).getUTCDay() % 6) out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

// 上櫃「每日收盤行情」。以欄位名稱錨定；讀不出代號與高低價就丟例外，不可以當成休市。
export function parseTpexDailyQuotes(payload) {
  const tables = payload && Array.isArray(payload.tables) ? payload.tables : [];
  if (!tables.length) throw new Error("TPEX: no table in response");
  const date = rocDateToIso(tables[0].date) || isoFromCompact(payload.date);
  const rows = [];
  let recognised = false;
  for (const table of tables) {
    const fields = (table.fields || []).map((f) => String(f).replace(/\s+/g, ""));
    const at = { code: fields.indexOf("代號"), high: fields.indexOf("最高"), low: fields.indexOf("最低") };
    if (at.code < 0 || at.high < 0 || at.low < 0) continue;
    recognised = true;
    for (const row of table.data || []) {
      const code = String(row[at.code]).trim();
      const high = Number(String(row[at.high]).replace(/,/g, ""));
      const low = Number(String(row[at.low]).replace(/,/g, ""));
      if (/^\d{4}$/.test(code) && !code.startsWith("00") && high > 0 && low > 0) rows.push({ code, high, low });
    }
  }
  if (!recognised) throw new Error("TPEX: daily quotes table has no 代號/最高/最低 columns");
  return { date, rows };
}
function isoFromCompact(value) {
  const match = /^(\d{4})\/?(\d{2})\/?(\d{2})$/.exec(String(value || "").trim());
  return match ? `${match[1]}-${match[2]}-${match[3]}` : null;
}

// 把某一天的高低價併進月桶。那天之後若有股數事件，價格要先換算到現在的基準；
// 事件當月本來就用整月日資料重算過，再併一次是冪等的（max／min）。
export function mergeDay(accumulator, iso, rows) {
  const later = {};
  for (const [id, record] of Object.entries(accumulator.adjusted || {})) {
    const [code, date] = id.split("@");
    if (date > iso) later[code] = (later[code] || 1) * record.f;
  }
  const month = iso.slice(0, 7);
  let changed = 0;
  for (const row of rows) {
    const entry = accumulator.stocks[row.code];
    if (!entry || !entry.m || !(row.high > 0) || !(row.low > 0)) continue;
    const factor = later[row.code] || 1;
    const high = Math.round(row.high * factor * 100) / 100;
    const low = Math.round(row.low * factor * 100) / 100;
    const bucket = entry.m[month];
    if (!bucket) { entry.m[month] = [high, low]; changed += 1; continue; }
    if (high > bucket[0]) { bucket[0] = high; changed += 1; }
    if (low < bucket[1]) { bucket[1] = low; changed += 1; }
  }
  return changed;
}

export async function syncMissedDays(accumulator, { previousDates, marketDates, floorMonth, fetchJson, parseTwse, delayMs = 5000 }) {
  const errors = [];
  const filled = [];
  const pending = accumulator.pendingDays || {};
  const closedDays = new Set();
  const failedByMarket = {};
  for (const market of MARKETS) {
    const queue = new Set(pending[market] || []);
    const from = previousDates && previousDates[market];
    if (from && marketDates[market]) for (const day of weekdaysBetween(from, marketDates[market])) queue.add(day);
    pending[market] = [...queue].filter((day) => day.slice(0, 7) >= floorMonth && !closedDays.has(day)).sort();

    // 已經失敗過的排到後面，否則三個一直抓不到的日子會把名額佔滿、後面的永遠輪不到
    const failed = new Set((accumulator.pendingFailed && accumulator.pendingFailed[market]) || []);
    const order = [...pending[market]].sort((a, b) => failed.has(a) - failed.has(b) || a.localeCompare(b));
    for (const day of order.slice(0, MAX_PER_RUN)) {
      await sleep(delayMs);
      try {
        const payload = await fetchJson(URLS[market](day));
        // 證交所休市日回 200 ＋「很抱歉，沒有符合條件的資料!」；忙碌時也回 200 但是別的字
        const closed = market === "twse" && /沒有符合條件/.test(String(payload && payload.stat));
        const parsed = closed ? { date: day, rows: [] } : (market === "twse" ? parseTwse(payload) : parseTpexDailyQuotes(payload));
        // 上櫃休市日回空表。日期對不上＝它給的是別天，不可以併進來
        if (parsed.rows.length && parsed.date !== day) throw new Error(`asked for ${day}, got ${parsed.date}`);
        // 空表要有理由才算休市：上市要有「沒有符合條件」，上櫃要回的正是那一天的空表
        if (!parsed.rows.length && !closed && (market === "twse" || parsed.date !== day)) throw new Error(`no closing rows for ${day}`);
        // 兩個市場的休市日相同，證交所說休市就不必再問櫃買
        if (closed) closedDays.add(day);
        if (parsed.rows.length) {
          const changed = mergeDay(accumulator, day, parsed.rows);
          filled.push(`${market} ${day} (${parsed.rows.length} rows, ${changed} bucket edges)`);
        }
        pending[market] = pending[market].filter((d) => d !== day);
        failed.delete(day);
      } catch (error) {
        failed.add(day);
        errors.push({ source: "missed-days", message: `${market} ${day}: ${error.message}` });
      }
    }
    failedByMarket[market] = [...failed].filter((day) => pending[market].includes(day));
  }
  if (Object.values(failedByMarket).some((days) => days.length)) accumulator.pendingFailed = failedByMarket;
  else delete accumulator.pendingFailed;
  accumulator.pendingDays = pending;
  return { errors, filled };
}
