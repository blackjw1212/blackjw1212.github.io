// 全市場（上市+上櫃主板）每日快照引擎。
// 4 個 bulk 請求即可涵蓋全市場：TWSE/TPEX 收盤 + TWSE/TPEX 估值；
// 動態個股清單由 bulk 回應附送，新上市/下市自動反映。
// 52 週高低採「月 bucket」滾動累積（data/market-52w.json，前端不載入），
// 快照輸出已算好 hi52/lo52/fromHi（data/market-feed.json，minified 控制體積）。
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { field, parseNumber, roundNumber } from "./update-stock-risk-feed.mjs";
import { pruneAdjusted, syncCorporateActions } from "./corporate-actions.mjs";
import { syncMissedDays } from "./missed-days.mjs";

const FEED_FILE = new URL("../data/market-feed.json", import.meta.url);
const ACC_FILE = new URL("../data/market-52w.json", import.meta.url);

const SOURCES = {
  // 上市收盤主來源。openapi 的 STOCK_DAY_ALL 發佈很慢——實測 2026-07-29 台灣 21:47
  // （收盤後 8 小時）仍只有 07-28 的資料，導致頁面顯示的價比使用者帳面舊一天。
  // 同一交易所的 MI_INDEX 當日就到位，且與 MIS 即時、券商帳面三方一致。
  // 不帶 date 參數即回最新交易日，不必自己維護交易日曆。
  twseEodFast: "https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?type=ALLBUT0999&response=json",
  twseEod: "https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL",
  tpexEod: "https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes",
  // 估值主來源是「指定日期」的逐日表，openapi 那兩支退為備援。實測 2026-11-03～11-10：
  // openapi 的 BWIBBU_ALL 每天都要到次日早上才換日，四班裡有三班拿到的是前一交易日的估值，
  // 頁面只好用 close/(close−change) 換算分母——那個換算假設 EPS 沒變，而 11-10 一天就有
  // 99 檔上市股換了財報季（3017 奇鋐換算出 PE 37.19，證交所當日公布 30.84）。
  // 逐日表同一天 18:44 就有當日資料，而且多帶「股利年度」「財報年/季」，配股後基準
  // 不一致的判斷（shareBasisFlag）靠的就是這兩欄。
  twseValuationDaily: (isoDate) => `https://www.twse.com.tw/rwd/zh/afterTrading/BWIBBU_d?response=json&date=${isoDate.replace(/-/g, "")}&selectType=ALL`,
  tpexValuationDaily: (isoDate) => `https://www.tpex.org.tw/www/zh-tw/afterTrading/peQryDate?date=${isoDate.replace(/-/g, "%2F")}&response=json`,
  twseValuation: "https://openapi.twse.com.tw/v1/exchangeReport/BWIBBU_ALL",
  tpexValuation: "https://www.tpex.org.tw/openapi/v1/tpex_mainboard_peratio_analysis",
};

// 每個請求 60 秒就放棄（含讀完 body）。沒有這個上限時，一個慢慢滴資料的連線會把整步的
// 時間吃完：2026-12-22 那班行情跑了 4.5 分鐘、ETF 那步被 3 分鐘上限砍掉，另一班行情差 41 秒
// 就整班失敗。逾時不重試——再等一次只會更慢。用自己的 setTimeout，AbortSignal.timeout 的
// 計時器是 unref 的，撐不住 event loop（同 update-industry-map.mjs）。
export const REQUEST_TIMEOUT_MS = 60000;
export async function withTimeout(run, url, timeoutMs = REQUEST_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await run(controller.signal);
  } catch (error) {
    if (!controller.signal.aborted) throw error;
    throw Object.assign(new Error(`${url} timed out after ${Math.round(timeoutMs / 1000)}s`), { fatal: true });
  } finally {
    clearTimeout(timer);
  }
}

// TPEX 回 10,000+ 列、耗時近 1 秒，在 runner 上常見連線被中斷（undici 的 "terminated"）。
// 實測 2026-07-28 兩班都因此丟失全部上櫃資料。4xx 不重試（重試也不會變好），
// 其餘以指數退避重試，比照 fetch-etf-holdings.mjs 的既有做法。
export async function fetchJson(url, attempt = 1, maxAttempt = 3, baseDelayMs = 800) {
  try {
    return await withTimeout(async (signal) => {
      const response = await fetch(url, { headers: { Accept: "application/json" }, signal });
      if (response.status >= 400 && response.status < 500) {
        throw Object.assign(new Error(`${url} returned HTTP ${response.status}`), { fatal: true });
      }
      if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}`);
      return await response.json();
    }, url);
  } catch (error) {
    if (error.fatal || attempt >= maxAttempt) throw error;
    await new Promise((resolve) => setTimeout(resolve, baseDelayMs * Math.pow(2, attempt - 1)));
    return fetchJson(url, attempt + 1, maxAttempt, baseDelayMs);
  }
}

// TPEX Date 欄位是民國年 (1150717)；TWSE STOCK_DAY_ALL 的 Date 同樣民國年。
export function rocToIso(value) {
  const match = String(value == null ? "" : value).trim().match(/^(\d{2,3})(\d{2})(\d{2})$/);
  if (!match) return null;
  const year = Number(match[1]) + 1911;
  return `${year}-${match[2]}-${match[3]}`;
}

// MI_INDEX 的漲跌方向藏在 HTML 裡（紅 + 漲、綠 - 跌），「漲跌價差」欄一律是絕對值。
// 只讀價差欄會讓 961 檔下跌股全部變成上漲。除權息（X）當日無從比較，記 null 而非 0。
export function parseMiChange(signCell, diffCell) {
  const magnitude = parseNumber(String(diffCell == null ? "" : diffCell).replace(/,/g, ""));
  const sign = String(signCell == null ? "" : signCell);
  if (/>X</.test(sign) || /^\s*X\s*$/.test(sign)) return null;
  if (magnitude == null) return null;
  if (/color:\s*red|\+/.test(sign)) return magnitude;
  if (/color:\s*green|-/.test(sign)) return -magnitude;
  return 0; // 平盤：<p> </p>
}

// 以 title 與 fields 名稱錨定，不用固定的 tables 索引與欄位位置——
// 比照 fetch-etf-holdings 的 parseHoldings，讓上游改版時是「解析不到」而非「解析錯」。
export function normalizeMiIndex(payload) {
  const empty = { rows: [], date: null };
  if (!payload || typeof payload !== "object") return empty;
  if (payload.stat && payload.stat !== "OK") return empty;
  const table = (Array.isArray(payload.tables) ? payload.tables : [])
    .find((t) => /每日收盤行情/.test(String(t && t.title || "")) && Array.isArray(t.data) && t.data.length);
  if (!table) return empty;
  const fields = Array.isArray(table.fields) ? table.fields.map((f) => String(f).trim()) : [];
  const at = (label) => fields.indexOf(label);
  const iCode = at("證券代號");
  const iClose = at("收盤價");
  if (iCode < 0 || iClose < 0) return empty;
  const idx = {
    name: at("證券名稱"), open: at("開盤價"), high: at("最高價"), low: at("最低價"),
    volume: at("成交股數"), value: at("成交金額"), sign: at("漲跌(+/-)"), diff: at("漲跌價差"),
  };
  const num = (cell) => parseNumber(String(cell == null ? "" : cell).replace(/,/g, ""));
  // 日期在 payload 層（20260729），不在每一列。轉回民國年塞進列裡，
  // 下游 normalizeMarketRows 就能沿用既有的 Date 解析，不必為這個來源開特例。
  const ymd = /^(\d{4})(\d{2})(\d{2})$/.exec(String(payload.date || "").trim());
  const rocDate = ymd ? `${Number(ymd[1]) - 1911}${ymd[2]}${ymd[3]}` : null;
  const rows = [];
  for (const row of table.data) {
    if (!Array.isArray(row)) continue;
    // 無成交的列收盤是 "--"，不能當成價格
    const close = num(row[iClose]);
    if (close == null || !(close > 0)) continue;
    const entry = {
      Code: String(row[iCode] == null ? "" : row[iCode]).trim(),
      Name: idx.name >= 0 ? String(row[idx.name] == null ? "" : row[idx.name]).trim() : "",
      ClosingPrice: close,
    };
    if (rocDate) entry.Date = rocDate;
    const change = idx.sign >= 0 ? parseMiChange(row[idx.sign], row[idx.diff]) : null;
    if (change != null) entry.Change = change;
    for (const [key, label] of [["OpeningPrice", "open"], ["HighestPrice", "high"], ["LowestPrice", "low"], ["TradeVolume", "volume"], ["TradeValue", "value"]]) {
      if (idx[label] < 0) continue;
      const value = num(row[idx[label]]);
      if (value != null) entry[key] = value;
    }
    rows.push(entry);
  }
  // 標題形如「115年07月29日 每日收盤行情(...)」；payload.date 是 20260729
  const iso = /^(\d{4})(\d{2})(\d{2})$/.exec(String(payload.date || "").trim());
  return { rows, date: iso ? `${iso[1]}-${iso[2]}-${iso[3]}` : null };
}

export function normalizeMarketRows(rows, market) {
  if (!Array.isArray(rows)) throw new Error(`${market} EOD payload is not an array`);
  const out = [];
  for (const row of rows) {
    const code = String(field(row, ["Code", "SecuritiesCompanyCode", "code"]) || "").trim();
    // 僅收 4 碼一般個股；排除權證(6碼)、ETF/ETN(00 開頭 5-6 碼)——本頁定位是「個股」篩選
    if (!/^\d{4}$/.test(code) || code.startsWith("00")) continue;
    const close = parseNumber(field(row, ["ClosingPrice", "Close", "close"]));
    // 收盤 0 代表當日無成交，不是有效價格（會讓距離觀察基準、股數計算失真）
    if (close == null || !(close > 0)) continue;
    const entry = {
      code,
      name: String(field(row, ["Name", "CompanyName", "name"]) || "").trim(),
      market,
      close: roundNumber(close, 2),
      change: roundNumber(parseNumber(field(row, ["Change", "change"])), 2),
    };
    const open = parseNumber(field(row, ["OpeningPrice", "Open", "open"]));
    const high = parseNumber(field(row, ["HighestPrice", "High", "high"]));
    const low = parseNumber(field(row, ["LowestPrice", "Low", "low"]));
    const volume = parseNumber(field(row, ["TradeVolume", "TradingShares", "volume"]));
    // 成交金額（元）照上游原值。頁面原本用「收盤 × 成交股數」估成交額，那不是成交金額：
    // 實測 2026-11-10 上市 1,089 檔與官方值的差距中位 0.74%、最大 7.19%。
    // MI_INDEX 的「成交金額」、STOCK_DAY_ALL 的 TradeValue、TPEX 的 TransactionAmount 都是元。
    const value = parseNumber(field(row, ["TradeValue", "TransactionAmount", "value"]));
    if (open != null) entry.open = roundNumber(open, 2);
    if (high != null) entry.high = roundNumber(high, 2);
    if (low != null) entry.low = roundNumber(low, 2);
    if (volume != null) entry.volume = Math.round(volume);
    if (value != null) entry.value = Math.round(value);
    const date = rocToIso(field(row, ["Date", "date"]));
    if (date) entry.date = date;
    out.push(entry);
  }
  return out;
}

// 估值來源自己帶資料日（BWIBBU_ALL 與 TPEX 本益比分析都有 Date，民國年、全檔同一值），
// 而且它**發佈得比收盤慢**：實測 2026-08-05 台灣 23:54 那班抓到的仍是 08-04 的估值，
// 卻和當天 08-05 的收盤寫在同一列。PE/PB/殖利率的分母是股價，錯一天就整排數字失準
// （2330：PE 31.19 對應 2,320，32.33 才對應當日的 2,405，EPS 同為 74.38）。
// 因此把資料日一起帶出來，讓 feed 說得出「這欄是哪一天的」。
export function normalizeMarketValuation(rows) {
  if (!Array.isArray(rows)) throw new Error("Valuation payload is not an array");
  const entries = {};
  const dates = new Set();
  for (const row of rows) {
    const code = String(field(row, ["Code", "SecuritiesCompanyCode", "code"]) || "").trim();
    if (!/^\d{4,6}$/.test(code) || entries[code]) continue;
    const pe = parseNumber(field(row, ["PEratio", "PriceEarningRatio", "PERatio", "PER"]));
    const dividendYield = parseNumber(field(row, ["DividendYield", "YieldRatio"]));
    const pbRatio = parseNumber(field(row, ["PBratio", "PriceBookRatio", "PBRatio"]));
    const date = rocToIso(field(row, ["Date", "date"]));
    if (date) dates.add(date);
    if (pe == null && dividendYield == null && pbRatio == null) continue;
    const entry = {};
    if (pe != null) entry.pe = roundNumber(pe, 2);
    if (dividendYield != null) entry.dividendYield = roundNumber(dividendYield, 2);
    if (pbRatio != null) entry.pbRatio = roundNumber(pbRatio, 2);
    entries[code] = entry;
  }
  // 同一份 payload 理論上只有一個日期；真的混了就取最舊的，
  // 與 tradeDate 一樣採「這份資料至少完整到這一天」的保守解讀。
  const date = [...dates].sort()[0] || null;
  return { entries, date };
}

// 逐日估值表（上市 BWIBBU_d、上櫃 peQryDate）。兩邊欄位名稱一致，只是外殼不同：
// 上市是 {stat, date:"20261110", fields, data}，上櫃是 {tables:[{date:"115/11/10", fields, data}]}。
// 以欄名錨定（同 normalizeMiIndex），找不到關鍵欄位就回空，讓呼叫端退回 openapi。
// 「股利年度」是民國年整數（114）；「財報年/季」上市寫 "115/3"、上櫃寫 "115Q3"，統一成 "115/3"。
function valuationTable(fields, data, isoDate) {
  const empty = { entries: {}, date: null };
  const names = (Array.isArray(fields) ? fields : []).map((f) => String(f).replace(/\s+/g, ""));
  const at = (label) => names.indexOf(label);
  const iCode = at("證券代號") >= 0 ? at("證券代號") : at("股票代號");
  const iPe = at("本益比");
  const iYield = at("殖利率(%)");
  const iPb = at("股價淨值比");
  if (iCode < 0 || iPe < 0 || iYield < 0 || iPb < 0 || !isoDate || !Array.isArray(data)) return empty;
  const iYear = at("股利年度");
  const iPeriod = at("財報年/季");
  const entries = {};
  for (const row of data) {
    if (!Array.isArray(row)) continue;
    const code = String(row[iCode] == null ? "" : row[iCode]).trim();
    if (!/^\d{4,6}[A-Z]?$/.test(code) || entries[code]) continue;
    const pe = parseNumber(row[iPe]);
    const dividendYield = parseNumber(row[iYield]);
    const pbRatio = parseNumber(row[iPb]);
    if (pe == null && dividendYield == null && pbRatio == null) continue;
    const entry = {};
    if (pe != null) entry.pe = roundNumber(pe, 2);
    if (dividendYield != null) entry.dividendYield = roundNumber(dividendYield, 2);
    if (pbRatio != null) entry.pbRatio = roundNumber(pbRatio, 2);
    const year = iYear >= 0 ? Number(String(row[iYear]).trim()) : NaN;
    if (Number.isInteger(year) && year > 0) entry.divYear = year;
    const period = iPeriod >= 0 ? /^(\d{2,3})\s*(?:\/|Q)\s*([1-4])$/i.exec(String(row[iPeriod] || "").trim()) : null;
    if (period) entry.finPeriod = `${period[1]}/${period[2]}`;
    entries[code] = entry;
  }
  return { entries, date: isoDate };
}

export function normalizeTwseValuationDaily(payload) {
  if (!payload || typeof payload !== "object" || payload.stat !== "OK") return { entries: {}, date: null };
  const ymd = /^(\d{4})(\d{2})(\d{2})$/.exec(String(payload.date || "").trim());
  return valuationTable(payload.fields, payload.data, ymd ? `${ymd[1]}-${ymd[2]}-${ymd[3]}` : null);
}

export function normalizeTpexValuationDaily(payload) {
  const table = payload && Array.isArray(payload.tables) ? payload.tables[0] : null;
  if (!table) return { entries: {}, date: null };
  const roc = /^(\d{2,3})\/(\d{2})\/(\d{2})$/.exec(String(table.date || "").trim());
  return valuationTable(table.fields, table.data, roc ? `${Number(roc[1]) + 1911}-${roc[2]}-${roc[3]}` : null);
}

// ── 股數事件後的估值基準 ──────────────────────────────────────────────
// 證交所與櫃買的本益比／殖利率／淨值比，分子分母來自不同時點：分母是當日收盤
// （已經是事件後的股數），分子是「財報上的每股盈餘、淨值」與「股利年度的每股現金股利」
// ——那是事件**之前**宣告的每股金額，配股與上市減資之後都不會重算（哪些會、哪些不會見下方）。
// 實測（2026-05-04 與 11-10 兩份逐日表、加上 feed 的 git 歷史）：
//   6669 緯穎 9/2 除權、股數約 ×2.98，每股股利 05-04 是 165.24、11-10 仍是 164.30，
//        殖利率因此從 2.3% 跳到 9.98%；PE 從 25 掉到 7.4，直到 Q3 財報（115/3）上線才回到 14.5。
//   2614 東森、9917 中保科、3706 神達、6874 倍力（上櫃）……每股股利在除權前後一分不差。
//   1563 巧新 9/7 減資（股數 ×0.78）是反方向：每股股利還是 2.00，殖利率被低估。
// 所以這不是個別離群值，是兩個交易所定義上的時間差。**只標示、不改數字**（同 payoutFlag
// 與 CLAUDE.md「上游的估值離群值要標示，不是拿掉」）：比例取自除權參考價 ÷ 前收，
// 「權息」同日時那個比例混著現金那一小段，換算出來的數字不會精確，標出來讓人知道就夠了。
//
// 判準只用資料自己說得出來的時點：
//   殖利率 — 股利年度 Y 的每股股利，最晚在 Y+1912 年 6/30（股東會期限）前定案，
//            之後的股數事件必然在宣告之後。配股（kind "stock"）要股東會通過才除權，
//            所以從 Y+1912 年 1/1 起的配股都算——那一年的現金股利必定已經提案。
//   PE／PB — 財報年/季的法定申報期限（Q1 5/15、Q2 8/14、Q3 11/14、年報次年 3/31）之後
//            的事件，那份財報必定早於事件，每股數字是舊股數（IAS 33.64：事件發生在報表
//            發布前才會回溯調整）。
// 期限之前的事件留白不標——報表或宣告可能已經採用新股數，猜錯比不標更糟。
//
// **只有兩種事件確定不會被上游重算，標記只認這兩種**（同樣是 git 歷史逐日比對出來的）：
//   配股（kind "stock"）  上市、上櫃都不重算：6669、2614、9917、3706、1519／6874、6590。
//   減資（kind "reduction"）只有上市確定不重算：2321、3356、1441、6550 的每股淨值事件前後一分不差。
// 上櫃的減資有的重算、有的沒有（3710、8277、6129 的淨值跟著比例變，8059 沒變），
// 面額變更上櫃會重算（5904 寶雅、4747 強生的殖利率與淨值比都已換成新股數）。上市的面額變更
// 存檔裡只有兩筆，都驗證不了：6949 事件前沒有淨值比可比、7780 的股利年度在事件之後才宣告。
// 這幾種**不標**——標錯一列就等於教人忽略這個記號。
//
// 門檻看的是**同一欄累計的**股數變動，不是逐筆：兩次 5% 的配股加起來的偏差跟一次 10% 一樣，
// 而方向相反的事件（配股後又減資）會互相抵銷、偏差真的變小。門檻 10%：上市 11-10 實算，
// 5% 會標到 58 列殖利率，10% 是 32 列；標太多會讓人學會忽略記號。
export const SHARE_EVENT_MIN = 0.1;
export function shareEventUnadjusted(kind, market) {
  return kind === "stock" || (kind === "reduction" && market === "twse");
}

export function filingDeadline(finPeriod) {
  const match = /^(\d{2,3})\/([1-4])$/.exec(String(finPeriod || ""));
  if (!match) return null;
  const year = Number(match[1]) + 1911;
  return { 1: `${year}-05-15`, 2: `${year}-08-14`, 3: `${year}-11-14`, 4: `${year + 1}-03-31` }[match[2]];
}

// market-52w.json 的 adjusted：{"6669@2026-09-02":{f,k}} → {"6669":[{date,f,k}]}
export function shareEventsByCode(adjusted) {
  const out = {};
  for (const [key, value] of Object.entries(adjusted && typeof adjusted === "object" ? adjusted : {})) {
    const at = key.lastIndexOf("@");
    if (at <= 0 || !value || !(value.f > 0)) continue;
    const code = key.slice(0, at);
    (out[code] = out[code] || []).push({ date: key.slice(at + 1), f: value.f, k: value.k });
  }
  return out;
}

// 回傳逐欄的標記：{ pe:{date,kind,ratio[,events]}, dividendYield:{…} }，沒有就回 null。
// 逐欄是因為三欄的判準時點不同（殖利率看股利年度、PE／PB 看財報申報期限），同一個事件
// 可能只碰到其中一欄；兩個事件碰到不同欄時，共用一個比例會讓其中一欄的說明講錯倍數。
export const SHARE_BASIS_FIELDS = ["pe", "pbRatio", "dividendYield"];
export function shareBasisFlag(entry, events, valuationDate, market) {
  if (!entry || !Array.isArray(events) || !events.length || !valuationDate) return null;
  const deadline = filingDeadline(entry.finPeriod);
  const hits = { pe: [], pbRatio: [], dividendYield: [] };
  for (const event of events) {
    if (!(event.f > 0) || !event.date || event.date > valuationDate) continue;
    if (!shareEventUnadjusted(event.k, market)) continue;
    if (entry.dividendYield > 0 && Number.isInteger(entry.divYear)) {
      const year = entry.divYear + 1912;
      if (event.date >= (event.k === "stock" ? `${year}-01-01` : `${year}-07-01`)) hits.dividendYield.push(event);
    }
    if (deadline && event.date > deadline) {
      if (entry.pe != null) hits.pe.push(event);
      if (entry.pbRatio != null) hits.pbRatio.push(event);
    }
  }
  const out = {};
  for (const key of SHARE_BASIS_FIELDS) {
    const list = hits[key];
    if (!list.length) continue;
    // 門檻量的是股數比（＝畫面上那個數字偏離的倍數），不是參考價比：
    // 兩次 5% 配股是參考價比 0.906、股數比 1.104，偏差已經過 10%
    const ratio = 1 / list.reduce((product, event) => product * event.f, 1);
    if (Math.abs(ratio - 1) < SHARE_EVENT_MIN) continue;
    const latest = list.reduce((a, b) => (b.date > a.date ? b : a));
    out[key] = { date: latest.date, kind: latest.k, ratio: roundNumber(ratio, 3) };
    if (list.length > 1) out[key].events = list.length;
  }
  return Object.keys(out).length ? out : null;
}

// 前一班的標記沿用到這一班：只留下這一列還有數字、而且事件還在 adjusted 裡的欄位。
// 沿用時估值可能已經換了來源（例：PE 變成「-」），也可能事件剛被剪枝——
// 指向不存在的數字或事件，schema 測試會擋下整份 feed。
// 估值退回 openapi 時日期可能比前一班舊：事件比估值還晚的標記也不沿用（那一天的估值本來就在事件之前）。
export function carryShareBasis(previous, row, adjusted, valuationDate = null) {
  if (!previous || typeof previous !== "object" || !row) return null;
  const out = {};
  for (const key of SHARE_BASIS_FIELDS) {
    const flag = previous[key];
    if (!flag || typeof flag !== "object" || row[key] == null) continue;
    if (key === "dividendYield" && !(row[key] > 0)) continue;
    if (!adjusted || !adjusted[`${row.code}@${flag.date}`]) continue;
    if (valuationDate && flag.date > valuationDate) continue;
    out[key] = flag;
  }
  return Object.keys(out).length ? out : null;
}

// 保留策略：新抓列數 < 前次 50% 視為上游劣化，沿用前次快照列。
// 這個市場的收盤日：新抓到的看列上的日期，沿用的看前一班記下的日期
export function preservedMarketDate(result, previousDate) {
  return result.preserved ? (previousDate || null) : marketDateOf(result.rows);
}

// 主來源失敗、退回慢一天的備援時，抓到的可能比已發布的還舊。舊的不要蓋掉新的：
// 回空陣列，讓下面的保留機制沿用前一班。
export function dropIfOlder(rows, previousDate) {
  const date = marketDateOf(rows);
  return date && previousDate && date < previousDate ? [] : rows;
}

export function preserveMarketRows(previousStocks, fetchedRows) {
  const prev = Array.isArray(previousStocks) ? previousStocks : [];
  if (fetchedRows.length >= Math.max(50, prev.length * 0.5)) {
    return { rows: fetchedRows, preserved: false };
  }
  if (!prev.length) return { rows: fetchedRows, preserved: false };
  return { rows: prev, preserved: true };
}

// 逐檔 fallback：任一估值來源失敗時（例：TWSE 成功但 TPEX 失敗），
// 只有缺料的那些個股沿用前次值，不會整批歸零也不會誤傷另一個市場。
export function applyValuation(stocks, valuation, previousByCode) {
  const fresh = valuation && typeof valuation === "object" ? valuation : {};
  const previous = previousByCode && typeof previousByCode === "object" ? previousByCode : {};
  let preserved = 0;
  for (const row of stocks) {
    let entry = fresh[row.code];
    if (!entry && previous[row.code]) {
      entry = previous[row.code];
      preserved += 1;
    }
    if (!entry) continue;
    if (entry.pe != null) row.pe = entry.pe;
    if (entry.dividendYield != null) row.dividendYield = entry.dividendYield;
    if (entry.pbRatio != null) row.pbRatio = entry.pbRatio;
  }
  return { preserved };
}

// 一個市場的收盤日：取該市場各列日期的最大值（同一份 bulk 本來就只有一天）
export function marketDateOf(rows) {
  return (Array.isArray(rows) ? rows : []).map((s) => s && s.date).filter(Boolean).sort().pop() || null;
}

export function monthKey(isoDate) {
  return String(isoDate || "").slice(0, 7);
}

// 月桶做不出剛好 52 週：最舊那桶會含到月初，最多多算約 30 天。12 是月桶能做到的
// 最緊界線，**不可以再往內收成 11**——那會把窗口內的日子刪掉，是反方向的錯。
export const WINDOW_MONTHS = 12;

// 保留界線：當月回推 WINDOW_MONTHS 個月的月鍵。這個月**會被保留**，
// 所以留下的是 WINDOW_MONTHS + 1 個桶（12 個完整月 ＋ 當月）。
export function retentionFloor(tradeDate) {
  const cutoff = new Date(tradeDate + "T00:00:00Z");
  if (Number.isNaN(cutoff.getTime())) return "";
  cutoff.setUTCMonth(cutoff.getUTCMonth() - WINDOW_MONTHS);
  return cutoff.toISOString().slice(0, 7);
}

// 月 bucket 滾動累積：只動當月；lastSeen 記 ISO 日，>60 天未見剪整檔（下市）。
// **剪枝界線是「當月回推 12 個完整月」**，保留 13 個桶（12 個完整月 ＋ 當月）。
// 早期版本回推 13 個月且保留界線那一個月，結果留下 14 個整桶——最舊那桶整個月
// 都落在 52 週之外。實測 2026-09-15：1,979 檔裡 343 檔的 hi52 取自那種月份，
// fromHi 中位偏差 4.9pp、最糟的 4585 達明是 −64.1% vs 真值 −35.4%。
export function accumulate52w(accumulator, stocks, tradeDate) {
  const acc = accumulator && typeof accumulator === "object" ? accumulator : {};
  const store = acc.stocks && typeof acc.stocks === "object" ? acc.stocks : {};
  // 股數事件的套用紀錄（corporate-actions.mjs）要一路帶著走：弄丟了，下一班會把
  // 同一個除權再乘一次。seededThrough 是 Yahoo 回填的截止日，回填前的事件不重複縮放。
  const carry = {};
  if (acc.adjusted && typeof acc.adjusted === "object") carry.adjusted = acc.adjusted;
  if (acc.seededThrough) carry.seededThrough = acc.seededThrough;
  if (acc.pendingDays) carry.pendingDays = acc.pendingDays;
  if (acc.pendingFailed) carry.pendingFailed = acc.pendingFailed;
  if (!monthKey(tradeDate)) return { start: acc.start || tradeDate, stocks: store, ...carry };
  const minMonth = retentionFloor(tradeDate);

  for (const row of stocks) {
    const hi = row.high != null ? row.high : row.close;
    const lo = row.low != null ? row.low : row.close;
    // **0 是「當天沒成交」，不是價格。** ETF 那一側早就這樣判了
    // （etf-feed.test.js「a zero close is rejected as no-trade」），個股這側漏了：
    // 實測存檔裡 9110 的 2026-07 桶低點是 0，那會讓它的一年低點變成 0。
    if (!(hi > 0) || !(lo > 0)) continue;
    // 按行內自己的資料日歸桶（TWSE 常落後 TPEX 一日）；max/min 冪等，重複灌同一天無害
    const rowDate = row.date || tradeDate;
    const month = monthKey(rowDate);
    if (!month) continue;
    const entry = store[row.code] || (store[row.code] = { m: {} });
    const bucket = entry.m[month];
    if (!bucket) entry.m[month] = [hi, lo];
    else {
      if (hi > bucket[0]) bucket[0] = hi;
      if (lo < bucket[1]) bucket[1] = lo;
    }
    if (!entry.lastSeen || rowDate > entry.lastSeen) entry.lastSeen = rowDate;
  }

  const staleCutoff = new Date(tradeDate + "T00:00:00Z");
  staleCutoff.setUTCDate(staleCutoff.getUTCDate() - 60);
  const staleIso = staleCutoff.toISOString().slice(0, 10);
  // 剪枝掃全 store，**不是只掃當班抓到的那些列**。早期版本把它寫在逐列迴圈裡，
  // 於是當班沒出現的個股永遠不會被剪：實測 2026-09-15 有 3 檔（2867／5371／6228，
  // lastSeen 停在 8 月中）還揹著 15 個月的桶，只要在 60 天下市清除之前復牌就會上畫面。
  for (const code of Object.keys(store)) {
    if ((store[code].lastSeen || "") < staleIso) {
      delete store[code];
      continue;
    }
    const months = store[code].m || {};
    for (const key of Object.keys(months)) {
      const bucket = months[key];
      // 超界的剪掉；非正數的桶也剪掉——那是舊 seeding 留下的「沒成交」殘渣，
      // 修不回來（不知道那個月真正的低點），所以說不知道，不要留一個 0 在那裡。
      if (key < minMonth || !Array.isArray(bucket) || !(bucket[0] > 0) || !(bucket[1] > 0)) delete months[key];
    }
  }
  pruneAdjusted(carry, minMonth);
  return { start: acc.start || tradeDate, stocks: store, ...carry };
}

// 覆蓋不足時**不得發布高低點**。新上市股只有 1 個月的資料卻標成「一年高低」是
// 假數字：實測 2026-09-15 有 43 檔不足 12 個月，3718 中光電投控與 7825 和亞智慧
// 只有 1 個月，畫面照樣寫著距高 −30.7%／−32.2%。
// ETF 那一側早就有同一條規則（deriveDividend 的 divMonthsCovered／coverageStart，
// 測試名字就叫「a newly listed fund cannot claim a full year」），這裡照抄。
// months 一律回傳，讓呼叫端決定要不要發布——判斷留在一個地方。
export const MIN_WINDOW_MONTHS = 12;
export function derive52w(accEntry) {
  if (!accEntry || !accEntry.m) return null;
  let hi = null;
  let lo = null;
  let months = 0;
  for (const bucket of Object.values(accEntry.m)) {
    if (!Array.isArray(bucket)) continue;
    months += 1;
    if (bucket[0] != null && (hi == null || bucket[0] > hi)) hi = bucket[0];
    if (bucket[1] != null && (lo == null || bucket[1] < lo)) lo = bucket[1];
  }
  if (hi == null || lo == null) return null;
  return { hi52: roundNumber(hi, 2), lo52: roundNumber(lo, 2), months };
}

async function readJsonOr(fileUrl, fallback) {
  try {
    return JSON.parse(await readFile(fileUrl, "utf8"));
  } catch {
    return fallback;
  }
}

const BACKFILL_BUDGET_MS = 6 * 60000;

async function main() {
  const now = new Date().toISOString();
  const startedAt = Date.now();
  const errors = [];
  const previousFeed = await readJsonOr(FEED_FILE, {});
  const previousStocks = Array.isArray(previousFeed.stocks) ? previousFeed.stocks : [];
  const prevByMarket = { twse: previousStocks.filter((s) => s.market === "twse"), tpex: previousStocks.filter((s) => s.market === "tpex") };

  // --emit-bulk <path>：把原始 bulk payload 落檔給 etf 引擎重用，
  // 避免同一班 workflow 對 TWSE/TPEX 重複請求把失敗率疊上去。
  const emitIndex = process.argv.indexOf("--emit-bulk");
  const emitPath = emitIndex >= 0 ? process.argv[emitIndex + 1] : null;
  const bulkRaw = { twse: null, tpex: null, fetchedAt: now };

  // 上市收盤：先取當日就到位的 MI_INDEX，抓不到才退回慢一天的 STOCK_DAY_ALL。
  // 兩條都留著——MI_INDEX 走 www.twse.com.tw，未經 runner 實測；既有教訓是
  // TWSE 會對 GitHub runner IP 回 HTML 錯誤頁，退路必須存在。
  let twseRows = [];
  try {
    const mi = normalizeMiIndex(await fetchJson(SOURCES.twseEodFast));
    if (!mi.rows.length) throw new Error("MI_INDEX returned no closing rows");
    bulkRaw.twse = mi.rows;
    twseRows = normalizeMarketRows(mi.rows, "twse");
  } catch (miError) {
    errors.push({ source: "TWSE MI_INDEX", message: miError.message });
    try {
      bulkRaw.twse = await fetchJson(SOURCES.twseEod);
      twseRows = normalizeMarketRows(bulkRaw.twse, "twse");
      errors.push({ source: "twse-eod-fallback", message: "fell back to STOCK_DAY_ALL (may lag one trading day)" });
    } catch (error) {
      errors.push({ source: "TWSE OpenAPI STOCK_DAY_ALL", message: error.message });
    }
  }
  let tpexRows = [];
  try {
    bulkRaw.tpex = await fetchJson(SOURCES.tpexEod);
    tpexRows = normalizeMarketRows(bulkRaw.tpex, "tpex");
  } catch (error) {
    errors.push({ source: "TPEX OpenAPI daily close quotes", message: error.message });
  }
  if (emitPath) {
    try {
      await writeFile(emitPath, JSON.stringify(bulkRaw), "utf8");
    } catch (error) {
      errors.push({ source: "emit-bulk", message: error.message });
    }
  }

  const publishedDates = previousFeed.marketDates || {};
  twseRows = dropIfOlder(twseRows, publishedDates.twse);
  tpexRows = dropIfOlder(tpexRows, publishedDates.tpex);
  const twse = preserveMarketRows(prevByMarket.twse, twseRows);
  const tpex = preserveMarketRows(prevByMarket.tpex, tpexRows);
  if (twse.preserved) errors.push({ source: "feed-preservation", message: `kept ${twse.rows.length} previous TWSE rows (fetched ${twseRows.length})` });
  if (tpex.preserved) errors.push({ source: "feed-preservation", message: `kept ${tpex.rows.length} previous TPEX rows (fetched ${tpexRows.length})` });

  let valuation = {};
  const valuationDates = {};
  const prevValuationDates = (previousFeed.valuationDates && typeof previousFeed.valuationDates === "object") ? previousFeed.valuationDates : {};
  // 逐日表要指定日期，就用這一班抓到的收盤日——估值與收盤同一天，頁面就不必換算分母。
  // 當日還沒發佈（14:30 那班常見）時回空表，退回 openapi 的前一日估值，跟以前一樣。
  // 逐日表一次回完整一個市場，列數不到這一班收盤列數的一半視同劣化（門檻比照 preserveMarketRows）。
  // 比的是收盤列數不是前一班的估值列數：估值表本來就涵蓋幾乎全部掛牌股（上市 1,087／1,089）。
  const valuationSources = [
    { market: "twse", rows: twse.rows, closeDate: twse.preserved ? null : marketDateOf(twse.rows),
      daily: SOURCES.twseValuationDaily, normalizeDaily: normalizeTwseValuationDaily,
      dailyLabel: "TWSE BWIBBU_d", fallback: SOURCES.twseValuation, fallbackLabel: "TWSE OpenAPI BWIBBU_ALL" },
    { market: "tpex", rows: tpex.rows, closeDate: tpex.preserved ? null : marketDateOf(tpex.rows),
      daily: SOURCES.tpexValuationDaily, normalizeDaily: normalizeTpexValuationDaily,
      dailyLabel: "TPEX peQryDate", fallback: SOURCES.tpexValuation, fallbackLabel: "TPEX OpenAPI peratio analysis" },
  ];
  for (const source of valuationSources) {
    let result = null;
    if (source.closeDate) {
      try {
        const daily = source.normalizeDaily(await fetchJson(source.daily(source.closeDate)));
        const floor = Math.max(50, source.rows.length * 0.5);
        if (daily.date === source.closeDate && Object.keys(daily.entries).length >= floor) result = daily;
        else if (daily.date) errors.push({ source: source.dailyLabel, message: `only ${Object.keys(daily.entries).length} rows for ${daily.date}; using ${source.fallbackLabel}` });
      } catch (error) {
        errors.push({ source: source.dailyLabel, message: error.message });
      }
    }
    if (!result) {
      try {
        result = normalizeMarketValuation(await fetchJson(source.fallback));
      } catch (error) {
        errors.push({ source: source.fallbackLabel, message: error.message });
      }
    }
    if (!result) continue;
    for (const [code, entry] of Object.entries(result.entries)) if (!valuation[code]) valuation[code] = entry;
    if (result.date) valuationDates[source.market] = result.date;
  }
  // 某個來源整個掛掉時，那個市場的估值會沿用前次值（applyValuation 逐檔保留），
  // 日期也必須跟著沿用——標成本次日期等於謊報新鮮度。
  for (const market of ["twse", "tpex"]) {
    if (!valuationDates[market] && prevValuationDates[market]) {
      valuationDates[market] = prevValuationDates[market];
      errors.push({ source: "feed-preservation", message: `kept previous ${market} valuationDate ${prevValuationDates[market]} (this run fetched none)` });
    }
  }
  const stocks = [...twse.rows, ...tpex.rows].sort((a, b) => a.code.localeCompare(b.code));
  const prevValByCode = {};
  const prevBasisByCode = {};
  for (const s of previousStocks) {
    if (s.pe != null || s.pbRatio != null || s.dividendYield != null) {
      prevValByCode[s.code] = { pe: s.pe, dividendYield: s.dividendYield, pbRatio: s.pbRatio };
    }
    if (s.basis) prevBasisByCode[s.code] = s.basis;
  }

  // 交易日必須逐市場算。原本取「全體最大日期」，於是 TPEX 已到 07-29、TWSE 還停在
  // 07-28 時，整份 feed 被標成 07-29——1,083 檔上市股標著它們沒有的日期，
  // 而 errors 是空的。改為取兩市場的最小值（「這份清單至少完整到這一天」），
  // 並把各市場日期一起輸出，讓畫面能誠實說明落差。
  const marketDates = {};
  // 沿用前一班的列不帶日期（列上沒有這個欄位），要用前一班記下的市場日期。2026-12-23 櫃買端點
  // 回 525 那班漏了這一步：marketDates 沒有 tpex、tradeDate 取到上市的 12-23，
  // 858 檔上櫃股掛著 12-23 的日期、印的是 12-22 的收盤。
  const prevDates = (previousFeed.marketDates && typeof previousFeed.marketDates === "object") ? previousFeed.marketDates : {};
  const twseDate = preservedMarketDate(twse, prevDates.twse || previousFeed.tradeDate);
  const tpexDate = preservedMarketDate(tpex, prevDates.tpex || previousFeed.tradeDate);
  if (twseDate) marketDates.twse = twseDate;
  if (tpexDate) marketDates.tpex = tpexDate;
  const known = [twseDate, tpexDate].filter(Boolean).sort();
  const tradeDate = known[0] || previousFeed.tradeDate || now.slice(0, 10);
  if (twseDate && tpexDate && twseDate !== tpexDate) {
    errors.push({ source: "stale-market", message: `TWSE ${twseDate} vs TPEX ${tpexDate} — feed dated to the older one` });
  }

  // 52 週累積：只有在本次抓到「新鮮」資料時才累積（保留模式下不重複灌同一天）。
  const accumulatorLoaded = await readJsonOr(ACC_FILE, {});
  // 股數事件（配股、面額變更、減資）的還原要排在「灌今天的行情」**之前**：
  // 今天的價格已經是事件後的基準，先灌再還原會把它也乘上比例。
  // 每班回看 40 天；已套用的記在 adjusted 裡，重複看到同一筆不會再乘。
  let accumulatorRaw = accumulatorLoaded;
  const marketByCode = {};
  for (const s of stocks) marketByCode[s.code] = s.market;
  try {
    const from = new Date(tradeDate + "T00:00:00Z");
    from.setUTCDate(from.getUTCDate() - 40);
    const sync = await syncCorporateActions(accumulatorLoaded, {
      fromDate: from.toISOString().slice(0, 10), tradeDate, floorMonth: retentionFloor(tradeDate),
      marketOf: (code) => marketByCode[code], fetchJson,
    });
    accumulatorRaw = sync.accumulator;
    errors.push(...sync.errors);
    // 除權息結果表的原始回應交給 ETF 引擎（它讀「息」的列）。raw 裡有的只代表「抓到了」，
    // 不代表格式沒變——能不能用由 ETF 引擎的 normalizeExRightResults 自己驗（讀不出來就丟例外、
    // 那個市場這一班不算確認過）。沒抓到的那張是 null，ETF 引擎會自己再抓一次。
    if (emitPath && sync.raw && (sync.raw.TWT49U || sync.raw.exDailyQ)) {
      bulkRaw.exRights = { from: from.toISOString().slice(0, 10), to: tradeDate, twse: sync.raw.TWT49U || null, tpex: sync.raw.exDailyQ || null };
      try {
        await writeFile(emitPath, JSON.stringify(bulkRaw), "utf8");
      } catch (error) {
        errors.push({ source: "emit-bulk", message: error.message });
      }
    }
    if (sync.applied.length) console.log(`corporate actions applied: ${sync.applied.join(", ")}`);
  } catch (error) {
    errors.push({ source: "corporate-actions", message: error.message });
  }
  const freshRows = [...(twse.preserved ? [] : twse.rows), ...(tpex.preserved ? [] : tpex.rows)];
  const accumulator = freshRows.length
    ? accumulate52w(accumulatorRaw, freshRows, tradeDate)
    : { start: accumulatorRaw.start || tradeDate, stocks: accumulatorRaw.stocks || {},
      ...(accumulatorRaw.adjusted ? { adjusted: accumulatorRaw.adjusted } : {}),
      ...(accumulatorRaw.seededThrough ? { seededThrough: accumulatorRaw.seededThrough } : {}),
      ...(accumulatorRaw.pendingDays ? { pendingDays: accumulatorRaw.pendingDays, pendingFailed: accumulatorRaw.pendingFailed } : {}) };

  // 排程掉班的那幾天要補進月桶（見 missed-days.mjs）。排在股數事件與今天的行情之後。
  try {
    const sync = await syncMissedDays(accumulator, {
      previousDates: previousFeed.marketDates, marketDates, floorMonth: retentionFloor(tradeDate),
      // 補舊日子不可以拖垮今天的行情（這一步 15 分鐘上限、逾時整班不推）。前面已經花掉
      // 6 分鐘就不補了，留在 pendingDays 等下一班。
      fetchJson: (url) => {
        if (Date.now() - startedAt > BACKFILL_BUDGET_MS) throw new Error("skipped: this run is already slow, retry next run");
        return fetchJson(url);
      },
      parseTwse: (payload) => {
        const mi = normalizeMiIndex(payload);
        return { date: mi.date, rows: normalizeMarketRows(mi.rows, "twse") };
      },
    });
    errors.push(...sync.errors);
    if (sync.filled.length) console.log(`missed trading days backfilled: ${sync.filled.join(", ")}`);
  } catch (error) {
    errors.push({ source: "missed-days", message: error.message });
  }

  const { preserved: valuationPreserved } = applyValuation(stocks, valuation, prevValByCode);
  // 股數事件後的估值基準標記（見 shareBasisFlag）。事件清單就是還原月桶用的那份 adjusted，
  // 所以「距一年高已還原」與「這一列的 PE 還沒還原」講的是同一批事件。
  // 這一班的估值若來自 openapi 備援（沒有股利年度／財報年季），判斷不了——沿用前次的標記，
  // 不可因為來源降級就讓標記消失，那等於宣稱數字已經對齊了。
  const eventsByCode = shareEventsByCode(accumulator.adjusted);
  let basisCarried = 0;
  for (const row of stocks) {
    const entry = valuation[row.code];
    const judgeable = entry && (entry.divYear != null || entry.finPeriod != null);
    const flag = judgeable
      ? shareBasisFlag({ ...entry, pe: row.pe, pbRatio: row.pbRatio, dividendYield: row.dividendYield },
        eventsByCode[row.code], valuationDates[row.market], row.market)
      : carryShareBasis(prevBasisByCode[row.code], row, accumulator.adjusted, valuationDates[row.market]);
    if (!judgeable && flag) basisCarried += 1;
    if (flag) row.basis = flag;
  }
  if (basisCarried) errors.push({ source: "feed-preservation", message: `kept previous share-basis flag for ${basisCarried} row(s) (valuation source had no 股利年度/財報年季)` });
  for (const row of stocks) {
    const w = derive52w(accumulator.stocks[row.code]);
    if (w && w.months >= MIN_WINDOW_MONTHS) {
      row.hi52 = w.hi52;
      row.lo52 = w.lo52;
      if (row.close != null && w.hi52 > 0) row.fromHi = roundNumber((row.close - w.hi52) / w.hi52 * 100, 1);
    } else if (w) {
      // 累積中：高低點留白，但把已經累到幾個月講出來，畫面才說得出「還在累積」
      // 而不是含糊的「—」。滿 12 個月的列不帶這個欄位——1,948 列的 minified feed
      // 不該為了 1,900 多列都相同的值變大。
      row.w52Months = w.months;
    }
    delete row.date; // tradeDate 已提升到頂層，行內不重複
  }
  if (valuationPreserved) {
    errors.push({ source: "feed-preservation", message: `kept previous valuation for ${valuationPreserved} row(s) missing from this run` });
  }

  // 估值日與收盤日不同步是常態（估值來源發佈得慢）。頂層取兩市場較舊者，
  // 與 tradeDate 同一套保守解讀。
  const knownValuationDates = [valuationDates.twse, valuationDates.tpex].filter(Boolean).sort();
  const valuationDate = knownValuationDates[0] || null;
  // 但落差必須**逐市場**判斷。只比 valuationDate 與 tradeDate 會漏報：
  // 實測 2026-08-06 早上，TWSE 收盤已是 08-06、TPEX 還停在 08-05，tradeDate 取最小值
  // 也是 08-05，於是「估值日＝tradeDate」成立、報不出任何問題——但那 1,083 檔上市股
  // 的收盤是 08-06、估值是 08-05，落差真實存在。這正是 tradeDate 取最小值時
  // 各市場日期要一起輸出的同一個理由。
  for (const market of ["twse", "tpex"]) {
    const closeDate = marketDates[market];
    const valDate = valuationDates[market];
    if (!closeDate || !valDate || closeDate === valDate) continue;
    errors.push({
      source: "stale-valuation",
      market,
      message: `${market} valuation dated ${valDate} but close is ${closeDate} — PE/PB/yield use the ${valDate < closeDate ? "older" : "newer"} close as denominator`,
    });
  }

  // hiSince 是「開始累積的日子」，剪枝上線之後它不再等於窗口的起點——
  // 存檔從 2025-07 就開始收，但窗口只保留 13 個桶。畫面要講的是**窗口**，
  // 所以另外輸出 hiFrom：存檔還年輕時是 hiSince，滿了之後是剪枝界線。
  const floorMonth = retentionFloor(tradeDate);
  const startMonth = monthKey(accumulator.start || tradeDate);
  const hiFrom = floorMonth && startMonth && startMonth > floorMonth ? startMonth : floorMonth;
  const feed = { updatedAt: now, tradeDate, marketDates, valuationDate, valuationDates, hiSince: accumulator.start, hiFrom, count: stocks.length, stocks, errors };
  await mkdir(new URL("../data/", import.meta.url), { recursive: true });
  // minified：全市場 ~2,200 列，縮排會讓體積翻倍
  await writeFile(FEED_FILE, JSON.stringify(feed), "utf8");
  await writeFile(ACC_FILE, JSON.stringify({ start: accumulator.start, updatedAt: now,
    seededThrough: accumulator.seededThrough, adjusted: accumulator.adjusted || {}, pendingDays: accumulator.pendingDays, pendingFailed: accumulator.pendingFailed, stocks: accumulator.stocks }), "utf8");
  console.log(`market-feed: ${stocks.length} rows, tradeDate ${tradeDate}, valuationDate ${valuationDate || "未取得"}, errors ${errors.length}`);
  if (errors.length) console.warn(JSON.stringify(errors, null, 2));
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
