// 2026-12-25 全站審查修掉的錯，每一條都先重現過才修。
import assert from "node:assert";
import test from "node:test";
import vm from "node:vm";
import { readFile } from "node:fs/promises";

import { deriveDividend } from "../../scripts/update-etf-feed.mjs";
import { carryShareBasis, dropIfOlder, withTimeout } from "../../scripts/update-market-feed.mjs";
import { fetchMisQuotes, mergeFeed } from "../../scripts/update-stock-risk-feed.mjs";
import { decodeCueBytes, detectCueEncoding, trackFileName } from "../../split/lib/cue.mjs";
import weatherWorker from "../../weather-proxy/src/index.js";

const read = (path) => readFile(new URL(`../../${path}`, import.meta.url), "utf8");

async function helpersOf(page, app, skip) {
  const html = await read(`${page}/index.html`);
  const script = html.match(/<script>((?:(?!<\/script>)[\s\S])*)<\/script>\s*<\/body>/)[1];
  const window = { [skip]: true, addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) };
  const context = vm.createContext({
    console, window, setTimeout, clearTimeout, Intl, URL, TextDecoder,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    navigator: {}, location: { href: "http://localhost/", search: "" },
    document: { readyState: "complete", addEventListener() {}, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] },
  });
  vm.runInContext(script, context);
  return window[app].helpers;
}

/* ---------------- 資料管線 ---------------- */

test("a dividend is not dropped while this year's ex-date is a few days late", () => {
  const ev = (dps) => ({ pay: "2026-01-20", dps });
  const annual = { events: { "2025-01-17": ev(3), "2026-01-16": ev(3.5) } };
  assert.equal(deriveDividend(annual, "2024-11-01", "2027-01-19").totalDps, 3.5, "年配不可以整筆消失");
  assert.equal(deriveDividend(annual, "2024-11-01", "2027-02-10"), null, "寬限期過了就當作停配");
  annual.events["2027-01-20"] = ev(4);
  assert.equal(deriveDividend(annual, "2024-11-01", "2027-01-20").totalDps, 4, "今年的來了就換掉，不可以兩筆都算");

  const monthly = { events: {} };
  for (let i = 0; i < 24; i += 1) monthly.events[new Date(Date.UTC(2025, i, 16)).toISOString().slice(0, 10)] = ev(0.1);
  assert.equal(deriveDividend(monthly, "2024-11-01", "2026-12-16").count, 12);
  delete monthly.events["2026-12-16"];
  assert.equal(deriveDividend(monthly, "2024-11-01", "2026-12-17").count, 12, "月配晚一天，仍是 12 次");
});

test("an older close never replaces a newer one", () => {
  const row = (date, close) => ({ code: "2330", date, close });
  const kept = mergeFeed({ eod: [row("2026-12-08", 1500)] }, { eod: [row("2026-12-07", 1480)], errors: [] }, "2026-12-08T21:09:00Z");
  assert.equal(kept.eod.find((r) => r.code === "2330").close, 1500);
  const moved = mergeFeed({ eod: [row("2026-12-08", 1500)] }, { eod: [row("2026-12-09", 1520)], errors: [] }, "2026-12-09T08:00:00Z");
  assert.equal(moved.eod.find((r) => r.code === "2330").close, 1520);

  const rows = [{ code: "2330", date: "2026-12-07" }];
  assert.equal(dropIfOlder(rows, "2026-12-08").length, 0);
  assert.equal(dropIfOlder(rows, "2026-12-07").length, 1);
  assert.equal(dropIfOlder(rows, undefined).length, 1);
});

test("before the open, yesterday's settled MIS close is usable but today's live price is not", async () => {
  const reply = (d) => async () => ({ ok: true, json: async () => ({ msgArray: [{ c: "2330", z: "1500", y: "1490", d, t: "13:30:00" }] }) });
  const night = new Date("2026-12-08T21:09:00Z"); // 台北 12-09 05:09
  assert.equal((await fetchMisQuotes(["2330"], reply("20261208"), night)).get("2330")?.date, "2026-12-08");
  const session = new Date("2026-12-09T02:00:00Z"); // 台北 10:00
  assert.equal((await fetchMisQuotes(["2330"], reply("20261209"), session)).size, 0);
});

test("a stalled upstream is abandoned and the share-basis flag needs a valuation after the event", async () => {
  const never = (signal) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));
  await assert.rejects(withTimeout(never, "https://example.test", 20), (error) => error.fatal === true && /timed out/.test(error.message));

  const flag = { pe: { date: "2026-12-10", kind: "stock", ratio: 1.2 } };
  const row = { code: "6669", pe: 14 };
  const adjusted = { "6669@2026-12-10": {} };
  assert.ok(carryShareBasis(flag, row, adjusted, "2026-12-10"));
  assert.equal(carryShareBasis(flag, row, adjusted, "2026-12-09"), null);
});

/* ---------------- 天氣 ---------------- */

test("weather decisions never turn missing or old data into a green light", async () => {
  const h = await helpersOf("weather", "WeatherApp", "__WEATHER_SKIP_AUTO_INIT__");
  assert.equal(h.boatDecisionFromRules(0.3, 2, true).main, "資料不足");
  assert.equal(h.boatDecisionFromRules(9, 2, true).main, "暫緩", "已經超標時不可以因為缺資料就變成不知道");
  assert.equal(h.shoreDecisionFromRules(0.3, 2, true).cls, "unknown");
  assert.equal(h.shoreDecisionFromRules(0.3, 8, true).cls, "danger");
  assert.equal(h.shoreDecisionFromRules(0.3, 2, false).cls, "ok");

  const now = new Date("2026-12-25T04:00:00Z");
  const at = (hours) => new Date(now.getTime() + hours * 3600000);
  assert.equal(h.isFreshObs(at(-1), now), true);
  assert.equal(h.isFreshObs(at(-5), now), false);
  assert.equal(h.isFreshObs(new Date("x"), now), false);
  assert.equal(h.marineCoversWindow([at(-1), at(2), at(5)], now), true);
  assert.equal(h.marineCoversWindow([at(-1), at(5)], now), false, "中間缺一段");
  assert.equal(h.marineCoversWindow([at(-1), at(2)], now), false, "預報太短");
});

test("the weather proxy drops unknown parameters and survives a dead upstream", async (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.caches = { default: { async match() { return null; }, async put() {} } };
  t.after(() => { globalThis.fetch = originalFetch; delete globalThis.caches; });
  const ctx = { waitUntil() {} };
  const env = { CWA_API_KEY: "test" };
  const base = "https://proxy.test/api/";
  const ask = (path) => weatherWorker.fetch(new Request(base + path), env, ctx);

  let asked = "";
  globalThis.fetch = async (url) => { asked = String(url); return new Response("{}", { headers: { "Content-Type": "application/json" } }); };
  const ok = await ask("F-D0047-057?LocationName=A&x=1");
  if (ok.status === 200) { assert.match(asked, /LocationName=A/); assert.doesNotMatch(asked, /[?&]x=1/); }
  else assert.fail(`測試的端點路徑不對：HTTP ${ok.status}`);

  assert.equal((await ask("%E0%A4%A")).status, 404);
  globalThis.fetch = async () => { throw new TypeError("fetch failed"); };
  assert.equal((await ask("F-D0047-057")).status, 502);
  globalThis.fetch = async () => { throw new DOMException("x", "TimeoutError"); };
  assert.equal((await ask("F-D0047-057")).status, 504);
});

/* ---------------- 騎乘儀表 ---------------- */

test("riding at 25 km/h with ordinary GPS accuracy counts as moving", async () => {
  const html = await read("dash/index.html");
  const script = html.match(/<script>((?:(?!<\/script>)[\s\S])*)<\/script>\s*<\/body>/)[1];
  const window = { __DASH_SKIP_AUTO_INIT__: true, addEventListener() {} };
  const context = vm.createContext({ console, window, globalThis: window, setTimeout, clearTimeout, navigator: {}, document: { readyState: "loading", addEventListener() {}, getElementById: () => null } });
  vm.runInContext(script, context);
  const app = window.DashApp || context.DashApp;
  const { stepAnchor } = app.helpers;
  const run = (kmh, accuracy, seconds) => {
    let track = null, meters = 0;
    for (let s = 0; s <= seconds; s += 1) {
      const fix = { lat: 23.5 + (kmh / 3.6 * s) / 111320, lon: 120.4, accuracy, t: s * 1000 };
      track = stepAnchor(track, fix, kmh);
      if (track.moving) meters += track.leg;
    }
    return meters;
  };
  const real = 25 / 3.6 * 120;
  assert.ok(run(25, 8, 120) > real * 0.85, `只記到 ${run(25, 8, 120).toFixed(0)} m，實際 ${real.toFixed(0)} m`);
  assert.equal(run(0, 8, 300), 0);
});

/* ---------------- 工具頁 ---------------- */

test("convert keeps CSV text intact, output names unique and page ranges literal", async () => {
  const h = await helpersOf("convert", "ConvertApp", "__CONVERT_SKIP_AUTO_INIT__");
  for (const text of ["0912345678", "001", "1234567890123456789", "3-4", "2026/1/5", "1.50", ""]) assert.equal(h.csvCellValue(text), text);
  assert.equal(h.csvCellValue("-12.5"), -12.5);
  assert.equal(h.uniqueName("a.png", ["A.png", "a (2).png"]), "a (3).png");
  assert.deepEqual([...h.parsePageRanges("1 - 3", 5)], [0, 1, 2]);
  assert.throws(() => h.parsePageRanges("-", 5));
  assert.match(h.friendlyError(new Error("No password given")), /加密/);
  assert.doesNotMatch(await read("convert/index.html"), /ignoreEncryption/, "加密的 PDF 硬讀會輸出空白頁還說完成");
});

test("subtitle keeps the centre channel and converts Chinese cues next to one Japanese line", async () => {
  const h = await helpersOf("subtitle", "SubtitleApp", "__SUBTITLE_SKIP_AUTO_INIT__");
  const channels = Array.from({ length: 6 }, (_, c) => Float32Array.from([c === 2 ? 0.5 : 0]));
  assert.equal(h.downmixToMono({ numberOfChannels: 6, getChannelData: (c) => channels[c] })[0], 0.5);
  assert.deepEqual([...h.traditionalMask(["我们看视频", "君の名は", "鼠标"])], [true, false, true]);
  assert.deepEqual([...h.traditionalMask(["今日は", "東京都", "会議です"])], [false, false, false], "日文內容整份不動");
});

test("split reads Japanese and Western cue sheets and keeps dollar signs", () => {
  const sjis = Uint8Array.from([0x83, 0x58, 0x83, 0x73, 0x83, 0x62, 0x83, 0x63]); // スピッツ
  assert.equal(detectCueEncoding(sjis), "shift_jis");
  const bjork = Uint8Array.from([...Buffer.from('PERFORMER "Bj'), 0xf6, ...Buffer.from('rk"')]);
  assert.equal(decodeCueBytes(bjork, "auto").text, 'PERFORMER "Björk"');
  assert.equal(trackFileName("num-title", { number: 1, title: "Money $$ $& {artist}", artist: "A" }, 9), "01 - Money $$ $& {artist}.flac");
});

test("bait's minus button never adds, and a backup carries what was deleted", async () => {
  const h = await helpersOf("bait", "BaitApp", "__BAIT_SKIP_AUTO_INIT__");
  for (const amount of [31, 6, 2, 0.1, 50, 120]) assert.ok(h.steppedAmount(amount, -1, 50) <= amount && h.steppedAmount(amount, -1, 50) > 0, String(amount));
  assert.equal(h.steppedAmount(120, -1, 50), 70);
  assert.deepEqual([...h.exportPayload({ items: [], recipes: [], dismissedSeedIds: ["x"], appliedFixes: ["y"] }).dismissedSeedIds], ["x"]);
});

/* ---------------- 離線 ---------------- */

test("the service worker keeps other caches, skips error pages and ignores query strings", async () => {
  const handlers = {}, store = new Map(), deleted = [];
  const cache = { add: async () => {}, put: async (key, value) => { store.set(String(key.url || key), value); } };
  let network;
  vm.runInNewContext(await read("sw.js"), {
    URL, Promise, console,
    self: { addEventListener: (name, fn) => { handlers[name] = fn; }, location: { origin: "https://x.test" }, clients: { claim() {} }, skipWaiting() {} },
    caches: { open: async () => cache, keys: async () => ["bjkw-old", "transformers-cache"], delete: async (k) => { deleted.push(k); }, match: async (key) => store.get(String(key.url || key)) },
    fetch: () => network(),
  });
  let waited;
  handlers.activate({ waitUntil: (p) => { waited = p; } });
  await waited;
  assert.deepEqual(deleted, ["bjkw-old"], "字幕模型的快取不可以被清掉");

  const response = (body, ok = true) => ({ ok, body, type: "basic", clone() { return this; } });
  const go = async (url, mode) => {
    let answer;
    handlers.fetch({ request: { method: "GET", url: `https://x.test${url}`, mode }, respondWith: (p) => { answer = p; } });
    const result = await answer;
    await new Promise((resolve) => setTimeout(resolve, 0));
    return result;
  };
  network = async () => response("good");
  await go("/stocks/", "navigate");
  network = async () => response("503", false);
  await go("/stocks/", "navigate");
  network = async () => response("feed");
  await go("/data/market-feed.json?v=2026-12-24", "cors");
  network = async () => { throw new Error("offline"); };
  assert.equal((await go("/stocks/?watch=2330", "navigate")).body, "good");
  assert.equal((await go("/data/market-feed.json?v=2026-12-25", "cors")).body, "feed");
});
