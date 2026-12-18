import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

class FakeElement {
  constructor(id = "") {
    this.id = id;
    this._textContent = "";
    this._innerHTML = "";
    this.value = "";
    this.checked = false;
    this.className = "";
    this.style = {};
    this.dataset = {};
    this.listeners = new Map();
    this.children = [];
  }

  get textContent() {
    return this._textContent;
  }

  set textContent(value) {
    this._textContent = String(value);
  }

  get innerHTML() {
    return this._innerHTML;
  }

  set innerHTML(value) {
    this._innerHTML = String(value);
    this.children = parseSyntheticChildren(this._innerHTML);
  }

  addEventListener(name, callback) {
    this.listeners.set(name, callback);
  }

  appendChild(child) {
    this.children.push(child);
    if (child.innerHTML && child.className) {
      this._innerHTML += `<div class="${child.className}">${child.innerHTML}</div>`;
    } else if (child.innerHTML) {
      this._innerHTML += child.innerHTML;
    } else if (child.className) {
      this._innerHTML += `<div class="${child.className}"></div>`;
    } else {
      this._innerHTML += child.textContent || "";
    }
    return child;
  }

  querySelectorAll(selector) {
    const requiredClasses = selector.startsWith(".") ? selector.slice(1).split(".").filter(Boolean) : [];
    const results = [];
    const visit = (node) => {
      const classes = String(node.className || "").split(/\s+/).filter(Boolean);
      if (requiredClasses.length && requiredClasses.every((name) => classes.includes(name))) {
        results.push(node);
      }
      for (const child of node.children || []) visit(child);
    };
    for (const child of this.children) visit(child);
    return results;
  }
}

function parseSyntheticChildren(html) {
  const children = [];
  const elementPattern = /<(button|a)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
  let match;
  while ((match = elementPattern.exec(html))) {
    const child = new FakeElement();
    const attrs = match[2];
    child._innerHTML = match[3];
    child.textContent = match[3].replace(/<[^>]+>/g, "");
    const classMatch = attrs.match(/\bclass="([^"]*)"/i);
    if (classMatch) child.className = classMatch[1];
    const dataMatches = attrs.matchAll(/\bdata-([a-z0-9_-]+)="([^"]*)"/gi);
    for (const dataMatch of dataMatches) {
      child.dataset[dataMatch[1].replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = dataMatch[2];
    }
    const ariaMatch = attrs.match(/\baria-label="([^"]*)"/i);
    if (ariaMatch) child.ariaLabel = ariaMatch[1];
    children.push(child);
  }
  return children;
}

function createDocument() {
  const elements = new Map();
  const document = {
    readyState: "complete",
    addEventListener() {},
    createElement() {
      return new FakeElement();
    },
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, new FakeElement(id));
      return elements.get(id);
    },
  };
  return { document, elements };
}

function seedDocumentIds(document, html) {
  const idPattern = /<([a-z0-9-]+)\b([^>]*)\bid="([^"]+)"([^>]*)>([\s\S]*?)<\/\1>/gi;
  let match;
  while ((match = idPattern.exec(html))) {
    const attrs = `${match[2]} ${match[4]}`;
    const element = document.getElementById(match[3]);
    element.innerHTML = match[5];
    element.textContent = match[5].replace(/<[^>]+>/g, "").trim();
    const classMatch = attrs.match(/\bclass="([^"]*)"/i);
    if (classMatch) element.className = classMatch[1];
  }
}

function response(data, headers = {}, init = {}) {
  const status = init.status || 200;
  return {
    ok: init.ok ?? (status >= 200 && status < 300),
    status,
    headers: new Headers(headers),
    json: async () => data,
  };
}

function createLocalStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return data.has(key) ? data.get(key) : null;
    },
    setItem(key, value) {
      data.set(key, String(value));
    },
    removeItem(key) {
      data.delete(key);
    },
    clear() {
      data.clear();
    },
  };
}

async function loadApp(fetchMock, windowOverrides = {}) {
  const htmlFile = windowOverrides.htmlFile || "../../stocks/index.html";
  const htmlPath = fileURLToPath(new URL(htmlFile, import.meta.url));
  const html = await readFile(htmlPath, "utf8");
  const script = html.match(/<script>((?:(?!<\/script>)[\s\S])*)<\/script>\s*<\/body>/)?.[1];
  assert.ok(script, "inline script should be present");

  const { document, elements } = createDocument();
  const localStorage = windowOverrides.localStorage || createLocalStorage();
  const window = {
    __PORTFOLIO_CONSOLE_SKIP_AUTO_INIT__: true,
    location: { href: "https://local.test/", hostname: "local.test", search: "" },
    localStorage,
    ...windowOverrides,
  };
  if (!window.location.hostname) window.location.hostname = "local.test";
  if (!window.location.search) window.location.search = "";

  const context = vm.createContext({
    AbortController,
    clearTimeout,
    console,
    document,
    fetch: fetchMock,
    Headers,
    Intl,
    localStorage: window.localStorage,
    setTimeout,
    URL,
    URLSearchParams,
    window,
  });

  vm.runInContext(script, context, { filename: "index.html" });
  return { context, document, elements, html };
}

function staticFeed(overrides = {}) {
  return {
    // 時戳必須相對於現在。原本寫死 2026-06-05，隨時間自然腐化成「過期資料」——
    // 加上過期警示後這份「正常 feed」的 fixture 會讓首頁亮 warn 而測試莫名其妙失敗。
    // 要測過期的測試自己用 overrides 傳舊時戳。
    updatedAt: hoursAgo(2),
    eodUpdatedAt: hoursAgo(3),
    eod: [
      { code: "2330", name: "台積電", close: "2,400.25", change: "+5.25" },
      { code: "2308", name: "台達電", close: 2250, change: -10 },
    ],
    yield10y: {
      date: "2026-06-05",
      value: 4.44,
      updatedAt: "2026-06-05T22:00:00.000Z",
      source: "US Treasury Daily Treasury Yield Curve",
    },
    ...overrides,
  };
}

function completeMisClosingQuotes() {
  return [
    { code: "2330", name: "TSMC", price: 2295, change: -70, previousClose: 2365, high: 2370, low: 2230, open: 2350, time: "2026-06-08T13:30:00+08:00" },
    { code: "2317", name: "Foxconn", price: 269.5, change: -15, previousClose: 284.5, high: 285, low: 264, open: 280, time: "2026-06-08T13:30:00+08:00" },
    { code: "6669", name: "Wiwynn", price: 5275, change: -385, previousClose: 5660, high: 5660, low: 5150, open: 5600, time: "2026-06-08T13:30:00+08:00" },
    { code: "3017", name: "Asia Vital", price: 2570, change: -30, previousClose: 2600, high: 2650, low: 2450, open: 2600, time: "2026-06-08T13:30:00+08:00" },
    { code: "3324", name: "Auras", price: 1095, change: -15, previousClose: 1110, high: 1130, low: 1050, open: 1105, time: "2026-06-08T13:30:00+08:00" },
    { code: "2382", name: "Quanta", price: 376.5, change: -14, previousClose: 390.5, high: 395, low: 360, open: 390, time: "2026-06-08T13:30:00+08:00" },
    { code: "1519", name: "Fortune", price: 815, change: -36, previousClose: 851, high: 860, low: 780, open: 850, time: "2026-06-08T13:30:00+08:00" },
    { code: "2308", name: "Delta", price: 2255, change: -45, previousClose: 2300, high: 2305, low: 2090, open: 2260, time: "2026-06-08T13:30:00+08:00" },
    { code: "3231", name: "Wistron", price: 156, change: -4, previousClose: 160, high: 162, low: 150, open: 160, time: "2026-06-08T13:30:00+08:00" },
    { code: "3661", name: "Alchip", price: 4105, change: -95, previousClose: 4200, high: 4250, low: 4000, open: 4200, time: "2026-06-08T13:30:00+08:00" },
    { code: "2356", name: "Inventec", price: 64.3, change: 1, previousClose: 63.3, high: 67, low: 63.8, open: 64, time: "2026-06-08T13:30:00+08:00" },
    { code: "2376", name: "Gigabyte", price: 325, change: 5.5, previousClose: 319.5, high: 330, low: 320, open: 320, time: "2026-06-08T13:30:00+08:00" },
    { code: "6239", name: "PTI", price: 288, change: -28.5, previousClose: 316.5, high: 325, low: 286.5, open: 320.5, time: "2026-06-08T13:30:00+08:00" },
  ];
}

const EOD_CACHE_KEY = "bjkw-portfolio-console-v2:eod:2330,2317,2382,3231,6669,3017,3324,3661,2356,2376,6239,1519,2308";
const STATE_KEY = "bjkw-portfolio-console-v2";

// 2026-09-09 實測踩到：新增 /sky/ 時只在 sw.js 加了註解、沒有真的把 "/sky/" 加進
// PRECACHE，而**沒有任何測試釘 sw.js 的內容**，所以錯誤一路活到合併衝突才現形。
// 症狀很輕（頁面仍可用，只是第一次離線拿不到），因此更不會有人發現。
// 首頁連得出去的每一頁都該被預載，這條把那件事變成機器判準。
test("every primary entry is precached by the service worker", async () => {
  const html = await readFile(fileURLToPath(new URL("../../index.html", import.meta.url)), "utf8");
  const serviceWorker = await readFile(fileURLToPath(new URL("../../sw.js", import.meta.url)), "utf8");
  const precache = serviceWorker.match(/const PRECACHE = \[([\s\S]*?)\];/)?.[1];
  assert.ok(precache, "sw.js 應該有 PRECACHE 陣列");

  const entries = [...html.matchAll(/<a\b[^>]*data-primary-entry="[^"]+"[^>]*href="([^"]+)"/g)]
    .map((match) => match[1]);
  assert.ok(entries.length >= 12, `首頁入口只抓到 ${entries.length} 個`);
  for (const href of entries) {
    assert.ok(precache.includes(`"${href}"`), `${href} 沒有進 sw.js 的 PRECACHE`);
  }
});

test("root index is an entry console", async () => {
  const htmlPath = fileURLToPath(new URL("../../index.html", import.meta.url));
  const html = await readFile(htmlPath, "utf8");
  const primaryLinks = [...html.matchAll(/<a\b[^>]*data-primary-entry="([^"]+)"[^>]*href="([^"]+)"/g)]
    .map((match) => [match[1], match[2]]);

  assert.match(html, /<html lang="zh-Hant">/);
  assert.match(html, /<meta charset="UTF-8"/);
  assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1.0"/);
  assert.match(html, /<title>BJKW Console<\/title>/);
  assert.match(html, /<meta name="description" content="BJKW Console，/);
  assert.match(html, /<link rel="canonical" href="\/"/);
  assert.match(html, /property="og:title" content="BJKW Console"/);
  assert.match(html, /name="theme-color" content="#101418"/);
  assert.match(html, /<main class="shell">/);
  assert.match(html, /href="\/stocks\/"/);
  assert.match(html, /href="\/weather\/"/);
  assert.match(html, /href="\/esp32\/"/);
  assert.match(html, /href="\/forscan\/"/);
  assert.match(html, /href="\/flight\/"/);
  assert.match(html, /href="\/dash\/"/);
  assert.match(html, /href="\/coupon\/"/);
  assert.match(html, /href="\/subtitle\/"/);
  assert.match(html, /href="\/convert\/"/);
  assert.match(html, /href="\/bait\/"/);
  assert.match(html, /href="\/float\/"/);
  assert.match(html, /href="\/sky\/"/);
  assert.match(html, /href="\/sonar\/"/);
  assert.match(html, /href="\/split\/"/);
  assert.deepEqual(primaryLinks, [["stocks", "/stocks/"], ["weather", "/weather/"], ["esp32", "/esp32/"], ["forscan", "/forscan/"], ["flight", "/flight/"], ["dash", "/dash/"], ["coupon", "/coupon/"], ["subtitle", "/subtitle/"], ["convert", "/convert/"], ["bait", "/bait/"], ["float", "/float/"], ["sky", "/sky/"], ["sonar", "/sonar/"], ["split", "/split/"]]);
  assert.match(html, /股票觀測/);
  assert.doesNotMatch(html, /href="\/ai\/"|data-primary-entry="ai"|AI Feed/);
  assert.match(html, /天氣與海象/);
  // 三張狀態卡（持股監控 / 美國 10Y 公債 / Weather Proxy）整組移除。這頁的職責是
  // 把人送進六個觀察台，那三個數字在各自的內頁都講得更完整：檔數與收盤日在
  // /stocks/、天氣代理能不能用進 /weather/ 就知道，而 10Y 根本沒有任何頁面拿它
  // 算東西。留在首頁的代價是每次載入多打兩個網路請求、外加一塊會顯示
  // 「讀取中／待更新」的區域。不要再加回來。
  assert.doesNotMatch(html, /id="(stockFeed|yield|weather)(Status|Meta)"/, "status card ids must stay gone");
  assert.doesNotMatch(html, /class="status-(board|card|value|meta)"/, "status board markup must stay gone");
  assert.doesNotMatch(html, /aria-label="輕量資料狀態"|aria-live="polite"/, "the live region went with the cards");
  // 卡片沒了，首頁就不該再有任何 runtime 抓取（<head> 的 service worker 註冊不算）。
  assert.doesNotMatch(html, /stock-risk-feed\.json|bjkw-weather-proxy[^"]*\/health/, "the root page must not fetch at runtime");
  // 「Static Site：可進入」是永不改變的常數——上游全掛時它照樣說可進入，
  // 讀得到這頁本身就已經證明靜態站活著。零資訊量，已移除，不要再加回來。
  assert.doesNotMatch(html, /id="deployStatus"|id="deployMeta"/, "the tautological Static Site card must stay gone");
  // 遷移期留下的空洞數字（4 保留工具 / 0 舊站入口 / 1 click）也不要回來
  assert.doesNotMatch(html, /保留工具|舊站入口|1 click/, "migration-era vanity metrics must stay gone");
  // 憑證設定狀態是內部資訊，不對訪客揭露
  assert.doesNotMatch(html, /CWA secret/, "credential state must not be published");
  // 狀態卡上的三顆 chip（DATA / YIELD / CWA）用同一個樣式承載三種語義——類別、
  // 指標種類、上游機關——而且每一顆都跟頁面上已有的東西重複：前兩顆被標題
  // 「持股監控」「美國 10Y 公債」與 4.73% 這個百分比數值說完了，CWA 則在底下
  // 天氣入口卡的「資料：CWA through weather proxy」講過一次。移除，不要再加回來。
  assert.doesNotMatch(html, /class="tag"/, "status card chips duplicate what the page already says");
  // 右上那排 /stocks/ /weather/ … 與每張卡右下的「開啟 /xxx/」按鈕講的是同一份清單，
  // 已整組移除：整張卡片本身就是連結。靜態契約那邊釘的是同兩件事。
  assert.doesNotMatch(html, /class="topnav"/, "the duplicated path nav must stay gone");
  assert.doesNotMatch(html, /class="entry-button"/, "per-card CTA buttons must stay gone");
  assert.match(html, /focus-visible/);
  assert.doesNotMatch(html, /year-archive|categories|tags|works|Blackjw's Blog|Minimal Mistakes|Jekyll|Hackintosh|HomeSpan|Resume/);
});

test("weather page uses the Worker proxy without exposing CWA credentials", async () => {
  const htmlPath = fileURLToPath(new URL("../../weather/index.html", import.meta.url));
  const html = await readFile(htmlPath, "utf8");

  assert.match(html, /WEATHER_PROXY_BASE/);
  assert.match(html, /bjkw-weather-proxy\.a0926043323\.workers\.dev/);
  assert.match(html, /\/api\//);
  assert.match(html, /\/file\//);
  assert.doesNotMatch(html, /CWA-|Authorization:\s*API_KEY|opendata\.cwa\.gov\.tw\/api|opendata\.cwa\.gov\.tw\/fileapi/);
});

test("weather page links out to the Windy radar for the located point", async () => {
  const htmlPath = fileURLToPath(new URL("../../weather/index.html", import.meta.url));
  const html = await readFile(htmlPath, "utf8");

  assert.match(html, /www\.windy\.com\/-Weather-radar-radar\?radar,/);
  assert.match(html, /class="current-region-label radar-link"[\s\S]*?rel="noopener noreferrer"/);
  assert.match(html, /aria-label="\$\{esc\(radarHint\)\}"/);
  // 標籤要指向雷達真正對準的點，不是天氣卡的鄉鎮
  assert.match(html, /radarPt\?\.gps \? currentRegionLabel : selectedCoast\.label/);
  // 座標必須來自 GPS 或選單地區，不得寫死
  assert.match(html, /function radarPoint\(weatherInfo, coastCfg\)/);
  assert.doesNotMatch(html, /radar,\d+\.\d+,\d+\.\d+,/);
});

test("weather page picks the sea area from GPS, not a hard-coded default", async () => {
  const htmlPath = fileURLToPath(new URL("../../weather/index.html", import.meta.url));
  const html = await readFile(htmlPath, "utf8");
  const has = (snippet) => assert.ok(html.includes(snippet), `weather page is missing: ${snippet}`);
  const lacks = (snippet) => assert.ok(!html.includes(snippet), `weather page should no longer contain: ${snippet}`);

  has("function autoCoastConfig(configs, weatherInfo)");
  // 三層：同鄉鎮 → 同縣市（內陸市對照）→ 全台最近
  has("const sameTown = pts.find(c => c.county === weatherInfo.county && c.baseTown === weatherInfo.location);");
  has("const county = INLAND_COUNTY_COAST[weatherInfo.county] || weatherInfo.county;");
  has("return nearest(pts);");
  // 原始定位座標必須離開 resolveGpsWeatherForecast，否則挑不了海域
  has("return { ...nearest, gps: true, gpsPos: pos };");
  // 舊的「使用者偏好」key 必須整組移除，否則舊值會把人永遠釘在東石
  for (const dead of ["SELECTED_COAST_KEY", "getStoredCoastName", "saveSelectedCoastName"]) lacks(dead);
  // 手動選取只存記憶體，不得寫進 localStorage（會污染定位失敗時的退路）
  has("manualCoastLabel = e.target.value;");
  assert.doesNotMatch(html, /manualCoastLabel[^\n]{0,80}localStorage/);
  // 只有定位成功且非手動時才回寫
  has("if (weatherInfo.gpsPos && !manualCoastLabel) saveAutoCoastName(selectedCoast.label);");
});

test("legacy weather page redirects to the retained weather route", async () => {
  const htmlPath = fileURLToPath(new URL("../../bjkw_weather.html", import.meta.url));
  const html = await readFile(htmlPath, "utf8");

  assert.match(html, /url=\/weather\//);
  assert.match(html, /window\.location\.replace\(target\)/);
  assert.doesNotMatch(html, /CWA-|中央氣象署 API/);
});

test("legacy weather redirect preserves query string and hash", async () => {
  const htmlPath = fileURLToPath(new URL("../../bjkw_weather.html", import.meta.url));
  const html = await readFile(htmlPath, "utf8");
  const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  const redirects = [];

  assert.ok(script, "legacy redirect script should be present");
  vm.runInContext(script, vm.createContext({
    window: {
      location: {
        search: "?from=home",
        hash: "#coast",
        replace(target) {
          redirects.push(target);
        },
      },
    },
  }));

  assert.deepEqual(redirects, ["/weather/?from=home#coast"]);
});

test("index.html keeps required static DOM ids and global helper contract", async () => {
  const { context, html } = await loadApp(async () => response(staticFeed()));
  const requiredIds = [
    "scoreTable", "scoreBody", "stockCards", "dataSource",
    "watchAdd", "watchAddBtn", "watchReset", "watchShare",
    "watchCount", "watchShared", "watchNote",
    "headerMarketQuotes", "headerQuoteTaiex", "headerQuoteTaiexValue", "headerQuoteTaiexChange",
    "headerQuoteTaiexStatus", "headerQuoteTpex", "headerQuoteTpexValue", "headerQuoteTpexChange",
    "headerQuoteTpexStatus", "headerQuoteStatus",
  ];

  for (const id of requiredIds) {
    assert.match(html, new RegExp(`id=["']${id}["']`), `${id} should exist in static HTML`);
  }
  // 頁面已收斂成「頁首指數卡 + 觀察清單」：決策卡、自動檢核表、配置分層區、
  // 狀態列、分層與觀察價全部移除。留著任何一個 id 就代表死碼又長回來了。
  for (const gone of [
    "verdictLight", "verdictTitle", "verdictDesc", "actionNext", "actionAvoid",
    "signalSummary", "conds", "buckets", "watchChips", "refresh", "stamp", "watchTier",
  ]) {
    assert.doesNotMatch(html, new RegExp(`id=["']${gone}["']`), `${gone} should be gone`);
  }
  // 欄位與 /market/ 對齊，且每欄都可點表頭排序
  for (const key of ["code", "name", "close", "dayPct", "pe", "pbRatio",
    "dividendYield", "fromHi", "turnover"]) {
    assert.match(html, new RegExp(`data-sort="${key}"`), `${key} column should be sortable`);
  }
  // 分層與觀察價已整套移除，欄位不得復活（只看可見標記，註解不算）
  const markup = html.slice(html.indexOf("<body>"), html.lastIndexOf("<script>"));
  assert.doesNotMatch(html, /data-sort="tier"|data-sort="pctFromObservation"/);
  assert.doesNotMatch(markup, /距離觀察基準|系統觀察價|預設參考值|分層/);
  assert.doesNotMatch(html, /function suggestObservationPrice|function marketDefenseMode|function tierSelectHtml/);
  assert.match(html, /rel="icon" href="\/assets\/images\/favicon\.ico"/);
  assert.match(html, /rel="icon" href="\/assets\/images\/favicon\.svg" type="image\/svg\+xml"/);
  assert.match(html, /rel="apple-touch-icon" href="\/assets\/images\/apple-touch-icon\.png"/);
  assert.match(html, /rel="manifest" href="\/assets\/images\/site\.webmanifest"/);
  assert.match(html, /name="theme-color" content="#101418"/);
  assert.match(html, /\.header-shell\{display:flex/);
  assert.match(html, /\.header-markets\{width:min\(360px,100%\)/);
  assert.match(html, /\.market-card\{/);
  assert.match(html, /aria-label="市場指數"/);
  assert.match(html, /@media \(max-width:760px\)[\s\S]*\.header-shell\{flex-direction:column/);
  // 移除鈕不是 .btn，窄螢幕的 44px 觸控目標要另外補
  assert.match(html, /@media \(max-width:760px\)[\s\S]*\.row-del\{min-height:44px\}/);
  assert.doesNotMatch(html, /vs 個人參考基準|個人參考基準/);

  assert.equal(typeof context.window.PortfolioConsoleApp.init, "function");
  assert.equal(typeof context.window.PortfolioConsoleApp.refresh, "function");
  assert.equal(typeof context.window.PortfolioConsoleApp.getState, "function");
  for (const name of [
    "normalizeClosingQuoteRows",
    "normalizeEodPayload",
    "normalizeMarketIndexPayload",
    "parseNumber",
    "proxyBase",
    "sanitizeState",
    "sanitizeWatchlist",
    "parseWatchParam",
    "watchlistToParam",
    "tradingViewUrl",
    "stockMetrics",
  ]) {
    assert.equal(typeof context.window.PortfolioConsoleApp.helpers[name], "function");
  }
  const tvUrl = new URL(context.window.PortfolioConsoleApp.helpers.tradingViewUrl("2330"));
  assert.equal(tvUrl.protocol, "https:");
  assert.equal(tvUrl.hostname, "tw.tradingview.com");
  assert.equal(tvUrl.pathname, "/chart/");
  assert.equal(tvUrl.searchParams.get("symbol"), "TWSE:2330");
  assert.match(context.window.PortfolioConsoleApp.helpers.tradingViewUrl("2330"), /symbol=TWSE%3A2330/);
  assert.equal(context.window.PortfolioConsoleApp.helpers.tradingViewUrl("2330/../../evil"), "", "unknown codes stay unlinked");
});

test("frontend normalizers round EOD, index, and closing-quote rows", async () => {
  const { context } = await loadApp(async () => response(staticFeed()));
  const { normalizeClosingQuoteRows, normalizeEodPayload, normalizeMarketIndexPayload } = context.window.PortfolioConsoleApp.helpers;
  const plain = (value) => JSON.parse(JSON.stringify(value));

  assert.deepEqual(plain(normalizeEodPayload([
    { Code: "2330", Name: "TSMC", ClosingPrice: "1,010.123", Change: "+5.257", HighestPrice: "1,020.25", LowestPrice: "998.75", OpeningPrice: "1,005.50" },
    { Code: "bad", Name: "Bad", ClosingPrice: "1" },
    { Code: "2308", Name: "Delta", ClosingPrice: "--" },
  ])), [
    { code: "2330", name: "TSMC", close: 1010.12, change: 5.26, high: 1020.25, low: 998.75, open: 1005.5 },
  ]);

  assert.deepEqual(plain(normalizeMarketIndexPayload({
    indices: [
      { id: "tpex", name: "櫃買指數", price: "397.81", change: "+33.26", pctChange: "+9.12", time: "2026-06-08T09:33:00+08:00" },
      { id: "taiex", name: "發行量加權股價指數", price: "42,686.84", change: "2387.10", pctChange: "5.92", time: "2026-06-08T09:33:00+08:00" },
      { id: "evil", price: "999" },
    ],
  })), [
    { id: "taiex", label: "加權", price: 42686.84, change: 2387.1, pctChange: 5.92, time: "2026-06-08T09:33:00+08:00" },
    { id: "tpex", label: "櫃買", price: 397.81, change: 33.26, pctChange: 9.12, time: "2026-06-08T09:33:00+08:00" },
  ]);
  assert.deepEqual(plain(normalizeClosingQuoteRows({
    quotes: [
      { code: "2330", name: "TSMC", price: "2,295.00", previousClose: "2,365.00", high: "2,370.00", low: "2,230.00", open: "2,350.00", time: "2026-06-08T13:30:00+08:00" },
      { code: "3324", name: "Auras", price: "1,095.00", change: "-15.00", high: "1,130.00", low: "1,050.00", open: "1,105.00", time: "2026-06-08T13:30:00+08:00" },
      { code: "2317", name: "Foxconn", price: "269.50", change: "-15.00", time: "2026-06-08T10:15:00+08:00" },
      { code: "9999", name: "Ignored", price: "1", change: "0", time: "2026-06-08T13:30:00+08:00" },
    ],
  })), [
    { code: "2330", name: "TSMC", close: 2295, change: -70, time: "2026-06-08T13:30:00+08:00", date: "2026-06-08", previousClose: 2365, high: 2370, low: 2230, open: 2350 },
    { code: "3324", name: "Auras", close: 1095, change: -15, time: "2026-06-08T13:30:00+08:00", date: "2026-06-08", high: 1130, low: 1050, open: 1105 },
  ]);
  // 交易日要跟著每一列走：靜態 feed 與 STOCK_DAY_ALL 形狀的列各有自己的日期欄
  assert.equal(normalizeEodPayload([{ code: "2330", name: "台積電", close: 2400, change: 5, date: "2026-11-09" }])[0].date, "2026-11-09");
  assert.equal(normalizeEodPayload([{ Code: "2330", Name: "台積電", ClosingPrice: "2400", Date: "1151109" }])[0].date, "2026-11-09");
});

test("proxy allowlist ignores unapproved query-string proxy", async () => {
  const { context } = await loadApp(async () => response(staticFeed()), {
    location: {
      href: "https://blackjw1212.github.io/?proxy=https%3A%2F%2Fevil.example",
      hostname: "blackjw1212.github.io",
      search: "?proxy=https%3A%2F%2Fevil.example",
    },
  });

  const { proxyBase } = context.window.PortfolioConsoleApp.helpers;
  assert.equal(proxyBase(), "https://taiwan-risk-tracker-proxy.a0926043323.workers.dev");
});

test("page renders the watchlist table, cards, and source labels from static fallback", async () => {
  const calls = [];
  const { context, document } = await loadApp(async (url) => {
    const href = String(url);
    calls.push(href);
    if (href.startsWith("/data/stock-risk-feed.json")) return response(staticFeed());
    throw new Error(`unavailable: ${href}`);
  });

  await context.window.PortfolioConsoleApp.init();

  const scoreHtml = document.getElementById("scoreBody").innerHTML;
  const cardHtml = document.getElementById("stockCards").innerHTML;
  assert.match(scoreHtml, /2330/);
  assert.match(scoreHtml, /2,400.25/);
  assert.match(cardHtml, /台積電/);
  // 觀察價那一整套已移除，任何殘留字樣都代表死碼長回來
  assert.doesNotMatch(scoreHtml, /觀察價|預設參考值|個人參考基準|防守模式/);
  assert.doesNotMatch(cardHtml, /觀察價|預設參考值|個人參考基準|防守模式/);
  assert.match(scoreHtml, /https:\/\/tw\.tradingview\.com\/chart\/\?symbol=TWSE%3A2330/);
  assert.match(cardHtml, /https:\/\/tw\.tradingview\.com\/chart\/\?symbol=TWSE%3A2330/);
  assert.doesNotMatch(scoreHtml, /\/technicals\//);
  assert.match(scoreHtml, /target="_blank"/);
  assert.match(cardHtml, /rel="noopener noreferrer"/);
  assert.match(scoreHtml, /aria-label="在 TradingView 開啟 2330 台積電完整圖表觀察（外部連結）"/);
  // 移除鈕在每一列上；分層選單已整套移除
  assert.match(scoreHtml, /data-watch-del="2330"/);
  assert.match(cardHtml, /data-watch-del="2330"/);
  assert.doesNotMatch(scoreHtml, /data-watch-tier|tier-pick/);
  assert.doesNotMatch(cardHtml, /data-watch-tier|tier-pick/);
  assert.match(document.getElementById("dataSource").textContent, /靜態 stock-risk-feed\.json/);
  assert.match(document.getElementById("watchCount").textContent, /13 檔/);
  // 證交所 openapi 不回 Access-Control-Allow-Origin（2026-10-20 以正式站網域實測），
  // 從瀏覽器直接打必定被擋——那一步在正式站從來沒成功過，只留下一筆 CORS 錯誤
  assert.ok(!calls.some((href) => href.includes("openapi.twse.com.tw")), "不可以再從瀏覽器直接打證交所");
  assert.ok(calls.some((href) => href.startsWith("/data/stock-risk-feed.json")));
});

// 取代那條死路徑的是同源的 market-feed.json：CI 每天四班用 MI_INDEX 產生，
// 跟 STOCK_DAY_ALL 同一類官方收盤，而且當天就到位（STOCK_DAY_ALL 會落後一天）。
// 它排在靜態 stock-risk-feed 之後——那份交易時段每 30 分鐘更新，比較新——所以只在兩者都拿不到時補位。
test("when the Worker and the static feed are both down, closing prices come from the market feed", async () => {
  const calls = [];
  const { context, document } = await loadApp(async (url) => {
    const href = String(url);
    calls.push(href);
    if (href.includes("workers.dev")) return response({}, {}, { status: 502 });
    if (href.startsWith("/data/market-feed.json")) {
      return response({ tradeDate: "2026-10-19", updatedAt: "2026-10-19T09:00:00.000Z",
        stocks: [{ code: "2330", name: "台積電", market: "twse", close: 2420, change: 15, high: 2430, low: 2400 }] });
    }
    if (href.startsWith("/data/stock-risk-feed.json")) return response({}, {}, { status: 503 });
    throw new Error(`unexpected: ${href}`);
  }, {
    location: { href: "https://blackjw1212.github.io/stocks/", hostname: "blackjw1212.github.io", search: "" },
  });
  await context.window.PortfolioConsoleApp.init();
  assert.match(document.getElementById("scoreBody").innerHTML, /2,420/);
  assert.match(document.getElementById("dataSource").textContent, /全市場 feed/, "來源要講是 market feed，不是靜態備援");
  assert.ok(!calls.some((href) => href.includes("openapi.twse.com.tw")));
});

test("the watchlist is user-definable and defaults to the built-in list", async () => {
  const { context } = await loadApp(async () => response(staticFeed()));
  const h = context.window.PortfolioConsoleApp.helpers;

  // 預設等於內建清單
  const builtIn = h.builtInCodes();
  assert.equal(builtIn.length, 13);
  assert.deepEqual(h.stockCodes(), builtIn, "未自訂時清單＝內建");

  // 自訂清單：可增、可刪
  h.setMarketRowsForTest({ "2454": { code: "2454", name: "聯發科", close: 3865, pe: 64.57 } });
  const stocks = h.setWatchlistForTest([{ code: "2330" }, { code: "2454" }]);
  assert.deepEqual(Array.from(h.stockCodes()), ["2330", "2454"]);
  const custom = stocks.find((s) => s.code === "2454");
  assert.equal(custom.name, "聯發科", "名稱由 market-feed 補");
  assert.equal(custom.custom, true);
  // 數字一律不寫進 STOCKS：收盤／PE／PB／殖利率全部在 render 時取，
  // 寫死在標的物件上只會過期
  assert.equal(custom.pe, undefined);
  const kept = stocks.find((s) => s.code === "2330");
  assert.equal(kept.pe, undefined);
  assert.equal(kept.base, undefined);
  assert.equal(kept.tier, undefined, "分層已移除");
  assert.match(kept.role, /先進製程/, "內建保留的只有人工那句說明");
});

test("sanitizeWatchlist rejects junk and never silently empties the list", async () => {
  const { context } = await loadApp(async () => response(staticFeed()));
  const { sanitizeWatchlist } = context.window.PortfolioConsoleApp.helpers;

  // 非陣列或全部無效 → 回 null，代表「沒自訂」而非「空清單」，
  // 否則使用者存到壞資料就會看到一張空表
  assert.equal(sanitizeWatchlist(null), null);
  assert.equal(sanitizeWatchlist("2330"), null);
  assert.equal(sanitizeWatchlist([]), null);
  assert.equal(sanitizeWatchlist([{ code: "abc" }, { code: "12" }, { code: "" }]), null);

  // 去重、代碼格式；舊存檔帶的 tier 忽略但代碼要留下
  const out = sanitizeWatchlist([
    { code: "2330", tier: "core" },          // 舊欄位 → 忽略 tier，收代碼
    { code: "2330", tier: "wait" },          // 重複 → 丟掉
    { code: "2454" },
    { code: "00878" },                        // 5 碼 ETF → 不是個股代碼，丟掉
    "3231",                                   // 純字串也接受
  ]);
  assert.deepEqual(Array.from(out).map((e) => e.code), ["2330", "2454", "3231"]);
  assert.equal(out[0].tier, undefined, "舊存檔的分層不得被搬進來");

  // 上限保護
  const many = Array.from({ length: 80 }, (_, i) => ({ code: String(1000 + i) }));
  assert.ok(sanitizeWatchlist(many).length <= 40, "清單要有上限");
});

// 自行加入的標的沒有任何人工欄位，所有數字都得從 market-feed 算出來，
// 否則使用者加了一檔就得到一整列「—」
test("a user-added stock gets every metric from the market feed", async () => {
  const { context } = await loadApp(async () => response(staticFeed()));
  const h = context.window.PortfolioConsoleApp.helpers;
  h.setMarketRowsForTest({ "2454": {
    code: "2454", name: "聯發科", market: "twse", close: 1395, change: 15,
    pe: 18.62, pbRatio: 3.41, dividendYield: 4.73, hi52: 1650, volume: 5_000_000,
  } });
  const stock = h.setWatchlistForTest([{ code: "2454" }])[0];
  const m = h.stockMetrics(stock, { close: 1395 });
  assert.equal(m.market, "上市");
  assert.equal(m.pe, 18.62);
  assert.equal(m.pbRatio, 3.41);
  assert.equal(m.dividendYield, 4.73);
  assert.equal(m.fromHi, -15.5, "(1395-1650)/1650 = -15.45% → -15.5");
  assert.equal(m.turnover, 69.75, "1395 × 5,000,000 / 1e8 = 69.75 億");
});

// 上市未滿一年時 market-feed 不發布 hi52，改帶 w52Months。少了這一欄，
// 這一頁只能印出含糊的「—」，看起來跟「上游掛了」沒有分別。
test("a stock listed under a year carries its coverage instead of a silent dash", async () => {
  const { context } = await loadApp(async () => response(staticFeed()));
  const h = context.window.PortfolioConsoleApp.helpers;
  h.setMarketRowsForTest({ "7825": {
    code: "7825", name: "和亞智慧", market: "tpex", close: 81, change: -11.4,
    pe: 40.3, pbRatio: 4.47, dividendYield: 1.73, volume: 1_148_254, w52Months: 1,
  } });
  const stock = h.setWatchlistForTest([{ code: "7825" }])[0];
  const m = h.stockMetrics(stock, { close: 81 });
  assert.equal(m.fromHi, null, "沒有 hi52 就算不出距高，不可以生一個數字出來");
  assert.equal(m.w52Months, 1, "累積了幾個月要帶下去，畫面才說得出「累積中」");
  assert.equal(m.pe, 40.3, "距高算不出來不影響其他欄位");
});

// PB／殖利率整張表都取自 market-feed，而估值來源比收盤晚一步發佈。
// 這件事以前完全沒被講出來，使用者無從分辨那兩欄是哪一天的股價算的。
test("the source line discloses when market-feed valuation lags the close", async () => {
  const feedWith = (extra) => async (url) => {
    const href = String(url);
    if (href.startsWith("/data/market-feed.json")) {
      return response(Object.assign({
        updatedAt: "2026-08-06T01:30:00.000Z",
        tradeDate: "2026-08-05",
        count: 1,
        stocks: [{ code: "2330", name: "台積電", market: "twse", close: 2405, change: 85, pe: 31.19, pbRatio: 10.21, dividendYield: 0.95, hi52: 2535, volume: 1000 }],
        errors: [],
      }, extra));
    }
    if (href.startsWith("/data/stock-risk-feed.json")) return response(staticFeed());
    throw new Error(`unavailable: ${href}`);
  };

  // 上市收盤 08-06、估值 08-05，差一個交易日 → 換算得回來，要說「已換算」並附原始日期。
  // 注意頂層 tradeDate 與 valuationDate 都會是 08-05（各取最小值），
  // 只比那兩個欄位會完全漏報，所以這裡刻意讓它們相等。
  const lag = await loadApp(feedWith({
    valuationDate: "2026-08-05",
    marketDates: { twse: "2026-08-06", tpex: "2026-08-05" },
    valuationDates: { twse: "2026-08-05", tpex: "2026-08-05" },
  }));
  await lag.context.window.PortfolioConsoleApp.init();
  assert.match(lag.document.getElementById("dataSource").textContent,
    /PE／PB／殖利率已換算至本頁收盤/);

  // 落差超過可換算的範圍（close-change 已不是估值那天的收盤）→ 只揭露、不換算。
  // 說成「已換算」會是假的。
  const wide = await loadApp(feedWith({
    valuationDate: "2026-07-20",
    marketDates: { twse: "2026-08-06", tpex: "2026-08-06" },
    valuationDates: { twse: "2026-07-20", tpex: "2026-07-20" },
  }));
  await wide.context.window.PortfolioConsoleApp.init();
  const wideText = wide.document.getElementById("dataSource").textContent;
  assert.match(wideText, /PE／PB／殖利率為 上市 2026-07-20、上櫃 2026-07-20 的估值/);
  assert.doesNotMatch(wideText, /已換算/);
  assert.match(wide.document.getElementById("scoreBody").innerHTML, /<td class="num">31\.19<\/td>/, "不可換算時照原值顯示");

  // 對齊時不加噪音
  const aligned = await loadApp(feedWith({
    valuationDate: "2026-08-05",
    marketDates: { twse: "2026-08-05", tpex: "2026-08-05" },
    valuationDates: { twse: "2026-08-05", tpex: "2026-08-05" },
  }));
  await aligned.context.window.PortfolioConsoleApp.init();
  assert.doesNotMatch(aligned.document.getElementById("dataSource").textContent, /估值/);

  // 舊 feed（沒有 valuationDates）不得炸掉也不得憑空講落差
  const legacy = await loadApp(feedWith({ marketDates: { twse: "2026-08-05" } }));
  await legacy.context.window.PortfolioConsoleApp.init();
  assert.doesNotMatch(legacy.document.getElementById("dataSource").textContent, /估值|undefined/);
});

test("watchlist state survives a save/load round trip", async () => {
  const { context } = await loadApp(async () => response(staticFeed()));
  const { sanitizeState } = context.window.PortfolioConsoleApp.helpers;
  const saved = sanitizeState({
    watchlist: [{ code: "2330", tier: "core" }, { code: "2454", tier: "sat" }],
    today: { "2454": { close: 3865, change: 10 } },
    base: { "2454": 3600 },
  });
  assert.deepEqual(Array.from(saved.watchlist).map((e) => e.code), ["2330", "2454"]);
  // 自行加入的代碼其價格要留得住——早期版本只認內建代碼，一存檔就被清掉
  assert.equal(saved.today["2454"].close, 3865);
  // 分層與觀察價的預設值已移除，舊存檔帶的這兩個欄位不得被搬進來
  assert.equal(saved.base, undefined);
  assert.equal(saved.watchlist[0].tier, undefined);
});

// PE 以前有兩個來源：stock-risk-feed 的 valuation（只有內建 13 檔）優先、
// market-feed（1,463 檔）墊底，兩邊給不同數字而畫面說不出原因。實際上那不是兩個
// 來源——都出自 BWIBBU_ALL，差別只在抓取時機造成的分母不同。換算到同一個收盤後
// 兩者相等，所以只留涵蓋面大的那一份。
test("PE comes from market-feed alone and is rescaled to the page's close", async () => {
  const mock = async (url) => {
    const href = String(url);
    if (href.startsWith("/data/market-feed.json")) {
      return response({
        updatedAt: "2026-08-06T01:30:00.000Z",
        tradeDate: "2026-08-05",
        marketDates: { twse: "2026-08-06", tpex: "2026-08-05" },
        valuationDates: { twse: "2026-08-05", tpex: "2026-08-05" },
        count: 1,
        // 這一列就是實測值：收盤 2,405、漲跌 +85 → 前一日收盤 2,320，
        // 而 pe 31.19 正是以 2,320 為分母算的。
        stocks: [{ code: "2330", name: "台積電", market: "twse", close: 2405, change: 85,
                   pe: 31.19, pbRatio: 10.21, dividendYield: 0.95, hi52: 2535, volume: 1000 }],
        errors: [],
      });
    }
    if (href.startsWith("/data/stock-risk-feed.json")) {
      // 舊的第二來源即使還在 feed 裡也不得被採用
      return response(staticFeed({ valuation: { "2330": { code: "2330", pe: 25.3 } } }));
    }
    throw new Error(`unavailable: ${href}`);
  };
  const { context, document } = await loadApp(mock);
  await context.window.PortfolioConsoleApp.init();
  const html = document.getElementById("scoreBody").innerHTML;

  // 分子是**畫面正在顯示的收盤**，不是 market-feed 的收盤：本頁優先用 13:30 快照
  // （這裡 staticFeed 給的 2,400.25），比 market-feed 的 2,405 更新一步。
  // 顯示的 PE 必須對應顯示的收盤，否則同一列的兩個數字互相矛盾。
  //   31.19 × 2400.25/2320 = 32.27
  assert.match(html, /<td class="num">32\.27<\/td>/, "PE 要換算到畫面上的收盤");
  assert.doesNotMatch(html, /31\.19/, "不得顯示以前一日收盤為分母的原值");
  assert.doesNotMatch(html, /25\.3/, "stock-risk-feed 的第二份 PE 已移除，不得復活");
  // PB 與股價同向、殖利率反向
  assert.match(html, /<td class="num">10\.56<\/td>/, "10.21 × 2400.25/2320 = 10.56");
  assert.match(html, /<td class="num">0\.92<\/td>/, "0.95 × 2320/2400.25 = 0.92");

  // 完全沒有 market-feed → 顯示破折號，不得退回任何寫死的靜態標籤
  const noFeed = await loadApp(async (url) => {
    const href = String(url);
    if (href.startsWith("/data/stock-risk-feed.json")) return response(staticFeed());
    throw new Error(`unavailable: ${href}`);
  });
  await noFeed.context.window.PortfolioConsoleApp.init();
  const bare = noFeed.document.getElementById("scoreBody").innerHTML;
  assert.doesNotMatch(bare, /~32|~19/, "寫死的靜態 PE 標籤已移除");
  assert.match(bare, /<td class="num">—<\/td>/);
});

// 不變量：顯示的 PE 永遠對應顯示的收盤。分母已經等於顯示價時 k=1，不得再乘一次。
test("valuation is left alone when its denominator already equals the shown close", async () => {
  const mock = (feedClose, pageClose, dates) => async (url) => {
    const href = String(url);
    if (href.startsWith("/data/market-feed.json")) {
      return response(Object.assign({
        updatedAt: "2026-08-06T14:00:00.000Z", tradeDate: "2026-08-06", count: 1,
        stocks: [{ code: "2330", name: "台積電", market: "twse", close: feedClose, change: 85,
                   pe: 32.33, pbRatio: 10.59, dividendYield: 0.91, hi52: 2535, volume: 1000 }],
        errors: [],
      }, dates));
    }
    if (href.startsWith("/data/stock-risk-feed.json")) {
      return response(staticFeed({ eod: [{ code: "2330", name: "台積電", close: pageClose, change: 85 }] }));
    }
    throw new Error(`unavailable: ${href}`);
  };
  const aligned = { marketDates: { twse: "2026-08-06", tpex: "2026-08-06" },
                    valuationDates: { twse: "2026-08-06", tpex: "2026-08-06" } };

  // 估值日＝feed 收盤日，且本頁收盤就是 feed 收盤 → 分母已對齊，照原值
  const same = await loadApp(mock(2405, 2405, aligned));
  await same.context.window.PortfolioConsoleApp.init();
  assert.match(same.document.getElementById("scoreBody").innerHTML, /<td class="num">32\.33<\/td>/, "分母已對齊就照原值");
  assert.doesNotMatch(same.document.getElementById("dataSource").textContent, /換算|估值/);

  // feed 內部日期一致，但本頁收盤更新一步（13:30 快照）→ 仍要換算，
  // 否則同一列顯示的收盤與 PE 各自對應不同的價格。這正是 3324 的情形：
  // 畫面 1,060、feed 965，只看 feed 內部日期會誤判成「不必換算」。
  const fresher = await loadApp(mock(965, 1060, aligned));
  await fresher.context.window.PortfolioConsoleApp.init();
  const html = fresher.document.getElementById("scoreBody").innerHTML;
  assert.match(html, /<td class="num">35\.51<\/td>/, "32.33 × 1060/965 = 35.51");
  assert.doesNotMatch(html, /32\.33/, "不得留著以 feed 舊收盤為分母的原值");
  assert.match(fresher.document.getElementById("dataSource").textContent, /已換算至本頁收盤/);
});

// 原本 PE 與人工說明散在配置分層區；配置區移除後這些要在同一列（或同一張卡）
// 上看得到，否則等於功能被刪掉而不是被合併。
test("each row carries live PE, live close, and the manual role note", async () => {
  const { context, document } = await loadApp(async (url) => {
    const href = String(url);
    if (href.startsWith("/data/market-feed.json")) {
      return response({
        updatedAt: "2026-08-05T14:00:00.000Z",
        tradeDate: "2026-08-05",
        marketDates: { twse: "2026-08-05", tpex: "2026-08-05" },
        valuationDates: { twse: "2026-08-05", tpex: "2026-08-05" },
        count: 1,
        stocks: [{ code: "2308", name: "台達電", market: "twse", close: 1905, change: -5, pe: 66.7, volume: 1000 }],
        errors: [],
      });
    }
    if (href.startsWith("/data/stock-risk-feed.json")) {
      return response(staticFeed({
        eod: [{ code: "2308", name: "台達電", close: 1905, change: -5, high: 1950, low: 1880 }],
      }));
    }
    throw new Error(`unavailable: ${href}`);
  });
  await context.window.PortfolioConsoleApp.init();
  const scoreHtml = document.getElementById("scoreBody").innerHTML;
  const cardHtml = document.getElementById("stockCards").innerHTML;
  assert.match(scoreHtml, /<td class="num">66\.7<\/td>/);               // live feed PE
  assert.match(scoreHtml, /1,905/);                                     // live close
  assert.match(scoreHtml, /data-watch-del="2308"/);
  assert.match(cardHtml, /電源、散熱/);                                   // manual role text retained
});

// 全部來源都失敗時要老實說「待更新」，不能拿舊值或 0 充數
test("rows fall back to 待更新 when no closing data is available", async () => {
  const { context, document } = await loadApp(async (url) => {
    throw new Error(`unavailable: ${url}`);
  });

  await context.window.PortfolioConsoleApp.init();

  const scoreHtml = document.getElementById("scoreBody").innerHTML;
  const cardHtml = document.getElementById("stockCards").innerHTML;
  assert.match(scoreHtml, /<span class="stale">待更新<\/span>/);
  assert.match(scoreHtml, /<td class="num flat">—<\/td>/, "漲跌%無資料要顯示破折號而不是 0");
  assert.match(cardHtml, /待更新/);
  assert.doesNotMatch(scoreHtml, /NaN|undefined|>0<\/td>/);
  assert.match(document.getElementById("dataSource").textContent, /收盤資料待更新|收盤來源/);
});

// 頂端兩張大盤卡片原本要排在個股報價（正式站實測 3.8 秒）與 market feed 之後才去抓，
// 打開頁面好幾秒都寫「待更新」。兩者互不相依，指數不必等。
test("market indices are requested without waiting for the stock quotes", async () => {
  const calls = [];
  let releaseEod;
  const eodGate = new Promise((resolve) => { releaseEod = resolve; });
  const { context } = await loadApp(async (url) => {
    const href = String(url);
    calls.push(href);
    if (href.endsWith("/eod")) {
      await eodGate;
      return response([{ code: "2330", name: "台積電", close: 2410, change: 10 }], { "X-Data-Source": "Worker mock EOD" });
    }
    if (href.includes("/quote?indices=taiex,tpex")) return response({ indices: [] }, {}, { status: 502 });
    if (href.startsWith("/data/stock-risk-feed.json")) return response(staticFeed());
    throw new Error(`unexpected: ${href}`);
  }, {
    location: { href: "https://blackjw1212.github.io/", hostname: "blackjw1212.github.io", search: "" },
  });
  const done = context.window.PortfolioConsoleApp.init();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(calls.some((href) => href.includes("/quote?indices=taiex,tpex")),
    "個股報價還沒回來，指數請求就該已經發出去");
  releaseEod();
  await done;
});

// Worker /eod 排在兩份同源 feed 之後：它背後的 STOCK_DAY_ALL 沒有上櫃、每列不帶交易日、
// 收盤後要到深夜才換日。這裡讓兩份 feed 都拿不到，才輪到它。
test("page uses Worker EOD and market indices on GitHub Pages default proxy", async () => {
  const calls = [];
  const { context, document } = await loadApp(async (url) => {
    const href = String(url);
    calls.push(href);
    if (href.startsWith("/data/stock-risk-feed.json") || href.startsWith("/data/market-feed.json")) return response({}, {}, { status: 503 });
    if (href.endsWith("/eod")) {
      return response([
        { code: "2330", name: "台積電", close: 2410, change: 10 },
      ], {
        "X-Data-Source": "Worker mock EOD",
        "X-Data-Delay": "mock EOD",
        "X-Data-Updated-At": "2026-06-05T08:00:00.000Z",
      });
    }
    if (href.includes("/quote?indices=taiex,tpex")) {
      return response({
        indices: [
          { id: "taiex", name: "發行量加權股價指數", price: 42686.84, change: 2387.1, pctChange: 5.92, time: "2026-06-08T09:33:00+08:00" },
          { id: "tpex", name: "櫃買指數", price: 397.81, change: -3.26, pctChange: -0.81, time: "2026-06-08T09:33:00+08:00" },
        ],
      }, {
        "X-Data-Source": "TWSE MIS public quote feed",
        "X-Data-Delay": "mock intraday",
        "X-Data-Updated-At": "2026-06-08T09:33:05.000Z",
      });
    }
    throw new Error(`unexpected: ${href}`);
  }, {
    location: {
      href: "https://blackjw1212.github.io/",
      hostname: "blackjw1212.github.io",
      search: "",
    },
  });

  await context.window.PortfolioConsoleApp.init();

  assert.ok(calls.includes("https://taiwan-risk-tracker-proxy.a0926043323.workers.dev/eod"));
  assert.ok(calls.includes("https://taiwan-risk-tracker-proxy.a0926043323.workers.dev/quote?indices=taiex,tpex"));
  // 10Y 已從這頁移除：既不再打 Worker，也不再留在 state 裡
  assert.ok(!calls.some((href) => href.endsWith("/yield10y")));
  assert.match(document.getElementById("scoreBody").innerHTML, /2,410/);
  assert.equal(context.window.PortfolioConsoleApp.getState().cond, undefined);
  // 指數卡才是指數的去處；狀態列已移除
  assert.equal(document.getElementById("headerQuoteTaiexValue").textContent, "42,686.84");
  assert.equal(document.getElementById("headerQuoteTaiexChange").textContent, "+2,387.10 / +5.92%");
  assert.match(document.getElementById("headerQuoteTaiexChange").className, /pos/);
  assert.equal(document.getElementById("headerQuoteTpexValue").textContent, "397.81");
  assert.match(document.getElementById("headerQuoteTpexChange").className, /neg/);
  assert.match(document.getElementById("headerQuoteTaiexStatus").textContent, /TWSE MIS/);
});

test("page prefers MIS 13:30 closing quotes when EOD OpenAPI lags", async () => {
  const calls = [];
  const { context, document } = await loadApp(async (url) => {
    const href = String(url);
    calls.push(href);
    if (href.includes("/quote?codes=")) {
      return response({ quotes: completeMisClosingQuotes() });
    }
    if (href.endsWith("/yield10y")) return response({ value: 4.55 });
    if (href.includes("/quote?indices=taiex,tpex")) return response({ indices: [] }, {}, { status: 502 });
    if (href.endsWith("/eod")) return response([{ code: "2330", name: "TSMC", close: 2365, change: -20 }]);
    if (href.startsWith("/data/stock-risk-feed.json")) return response(staticFeed());
    throw new Error(`unexpected: ${href}`);
  }, {
    location: {
      href: "https://blackjw1212.github.io/",
      hostname: "blackjw1212.github.io",
      search: "",
    },
  });

  await context.window.PortfolioConsoleApp.init();

  const scoreHtml = document.getElementById("scoreBody").innerHTML;
  assert.ok(calls.some((href) => href.includes("/quote?codes=")));
  assert.doesNotMatch(scoreHtml, /2,365/, "OpenAPI 那份較舊的收盤不得出現");
  assert.match(scoreHtml, /2,295/);
  assert.match(scoreHtml, /1,095/);
  // 收盤來源對整張表都一樣，改成放一次；不可因為「看起來重複」就整個拿掉
  assert.match(document.getElementById("dataSource").textContent, /收盤來源：.*TWSE MIS closing quote/);
});

// 大盤重挫時指數卡要照實顯示紅字，不得因為「看起來不好看」而被吞掉
test("falling market indices render as negative on the header cards", async () => {
  const { context, document } = await loadApp(async (url) => {
    const href = String(url);
    if (href.includes("/quote?codes=")) return response({ quotes: completeMisClosingQuotes() });
    if (href.includes("/quote?indices=taiex,tpex")) {
      return response({
        indices: [
          { id: "taiex", name: "發行量加權股價指數", price: 42100, change: -1200, pctChange: -2.8, time: "2026-06-08T13:30:00+08:00" },
          { id: "tpex", name: "櫃買指數", price: 381, change: -13, pctChange: -3.2, time: "2026-06-08T13:30:00+08:00" },
        ],
      });
    }
    if (href.endsWith("/eod")) return response([{ code: "2330", name: "TSMC", close: 2365, change: -20 }]);
    if (href.startsWith("/data/stock-risk-feed.json")) return response(staticFeed());
    throw new Error(`unexpected: ${href}`);
  }, {
    location: {
      href: "https://blackjw1212.github.io/",
      hostname: "blackjw1212.github.io",
      search: "",
    },
  });

  await context.window.PortfolioConsoleApp.init();

  assert.equal(document.getElementById("headerQuoteTaiexValue").textContent, "42,100");
  assert.equal(document.getElementById("headerQuoteTaiexChange").textContent, "-1,200.00 / -2.80%");
  assert.match(document.getElementById("headerQuoteTaiexChange").className, /neg/);
  assert.match(document.getElementById("headerQuoteTpexChange").className, /neg/);
});

test("incomplete MIS closing quotes fall through instead of mixing old rows", async () => {
  const { context, document } = await loadApp(async (url) => {
    const href = String(url);
    if (href.includes("/quote?codes=")) {
      return response({
        quotes: [
          { code: "2330", name: "TSMC", price: 2295, change: -70, time: "2026-06-08T13:30:00+08:00" },
          { code: "3324", name: "Auras", price: 1095, change: -15, time: "2026-06-08T13:30:00+08:00" },
        ],
      });
    }
    if (href.endsWith("/eod")) return response([{ code: "2330", name: "TSMC", close: 2365, change: -20 }]);
    if (href.endsWith("/yield10y")) return response({ value: 4.55 });
    if (href.includes("/quote?indices=taiex,tpex")) return response({ indices: [] }, {}, { status: 502 });
    if (href.startsWith("/data/stock-risk-feed.json")) return response(staticFeed());
    throw new Error(`unexpected: ${href}`);
  }, {
    location: {
      href: "https://blackjw1212.github.io/",
      hostname: "blackjw1212.github.io",
      search: "",
    },
  });

  await context.window.PortfolioConsoleApp.init();

  // 只拿到 2 檔的 MIS 不得跟舊列混著用，整批落到下一個來源（靜態 stock-risk-feed）
  assert.match(document.getElementById("scoreBody").innerHTML, /2,400\.25/);
  assert.doesNotMatch(document.getElementById("scoreBody").innerHTML, /2,295/);
});

test("market index quote failure does not block dashboard refresh", async () => {
  const { context, document } = await loadApp(async (url) => {
    const href = String(url);
    if (href.endsWith("/eod")) {
      return response([{ code: "2330", name: "TSMC", close: 2410, change: 10 }]);
    }
    if (href.endsWith("/yield10y")) {
      return response({ value: 4.12 });
    }
    if (href.includes("/quote?indices=taiex,tpex")) {
      return response({ error: "upstream unavailable" }, {}, { status: 502 });
    }
    if (href.startsWith("/data/stock-risk-feed.json")) return response(staticFeed());
    throw new Error(`unexpected: ${href}`);
  }, {
    location: {
      href: "https://blackjw1212.github.io/",
      hostname: "blackjw1212.github.io",
      search: "",
    },
  });

  await context.window.PortfolioConsoleApp.init();

  // 指數掛掉不得連坐清單：收盤照顯示，指數卡自己講「暫無法更新」
  assert.match(document.getElementById("scoreBody").innerHTML, /2,400\.25/);
  assert.equal(document.getElementById("headerQuoteTaiexValue").textContent, "待更新");
  assert.match(document.getElementById("headerQuoteTaiexStatus").textContent, /暫無法更新/);
  assert.match(document.getElementById("headerQuoteTaiexStatus").className, /error/);
  assert.doesNotMatch(document.getElementById("dataSource").textContent, /NaN|undefined/);
});

// 舊存檔還留著已移除的 10Y／條件／觀察價欄位；sanitizeState 要把它們丟掉
// 而不是原樣搬進來，否則死欄位會一直跟著存檔複製下去。
test("legacy 10Y, checklist, and observation fields are dropped from stored state", async () => {
  const { context } = await loadApp(async (url) => {
    const href = String(url);
    if (href.endsWith("/eod")) return response([{ code: "2330", name: "台積電", close: 2410 }]);
    if (href.startsWith("/data/stock-risk-feed.json")) return response(staticFeed());
    throw new Error(`unexpected: ${href}`);
  }, {
    PROXY_BASE: "https://taiwan-risk-tracker-proxy.a0926043323.workers.dev",
    localStorage: createLocalStorage({
      "bjkw-portfolio-console-v2": JSON.stringify({
        cond: { yield: 5.12 },
        condSource: { yield: "手動" },
        yieldManual: true,
        yieldMeta: { source: "手動" },
        base: { "2330": 2310 },
        watchlist: [{ code: "2330", tier: "core" }, { code: "2454", tier: "wait" }],
      }),
    }),
  });

  await context.window.PortfolioConsoleApp.init();

  const state = context.window.PortfolioConsoleApp.getState();
  for (const gone of ["cond", "condSource", "yieldManual", "yieldMeta", "base"]) {
    assert.equal(state[gone], undefined, `${gone} 應該被丟掉`);
  }
  // 清單本身要活下來，只是分層被丟掉
  assert.deepEqual(Array.from(state.watchlist).map((e) => e.code), ["2330", "2454"]);
  assert.equal(state.watchlist[0].tier, undefined);
  assert.equal(state.today["2330"].close, 2400.25, "還在用的欄位不能被一起清掉");
});

test("empty static EOD can fall through to localStorage cache", async () => {
  const storage = createLocalStorage({
    [EOD_CACHE_KEY]: JSON.stringify({
      savedAt: "2026-06-05T08:00:00.000Z",
      source: "cache mock",
      delay: "cache delay",
      updatedAt: "2026-06-05T08:00:00.000Z",
      rows: [{ code: "2330", name: "台積電", close: 2399 }],
    }),
  });
  const { context, document } = await loadApp(async (url) => {
    const href = String(url);
    if (href.startsWith("/data/stock-risk-feed.json")) return response(staticFeed({ eod: [] }));
    throw new Error(`unavailable: ${href}`);
  }, { localStorage: storage });

  await context.window.PortfolioConsoleApp.init();

  assert.match(document.getElementById("scoreBody").innerHTML, /2,399/);
  assert.match(document.getElementById("dataSource").textContent, /本機快取/);
});

test("local observation log UI is removed from the static page", async () => {
  const { html } = await loadApp(async () => response(staticFeed()));
  const removedIds = [
    "trancheHeading",
    "planN",
    "doneN",
    "prog",
    "trancheStatus",
    "tDate",
    "tStep",
    "tTarget",
    "tPrice",
    "tNote",
    "addT",
    "tLog",
  ];

  for (const id of removedIds) {
    assert.doesNotMatch(html, new RegExp(`id=["']${id}["']`), id + " should be removed from static HTML");
  }
  assert.doesNotMatch(html, /LOCAL LOG|trancheHeading|trancheStatus|delete-tranche/);
});

test("malformed or legacy localStorage state does not break app initialization", async () => {
  const { context, document } = await loadApp(async () => response(staticFeed()), {
    localStorage: createLocalStorage({
      [STATE_KEY]: JSON.stringify({
        planN: 5,
        tranches: [{ target: "legacy row", note: "legacy note" }],
      }),
    }),
  });

  await context.window.PortfolioConsoleApp.init();

  assert.equal(context.window.PortfolioConsoleApp.getState().tranches, undefined);
  assert.equal(context.window.PortfolioConsoleApp.getState().planN, undefined);
  assert.match(document.getElementById("scoreBody").innerHTML, /2330/);
  assert.equal(document.getElementById("tLog").innerHTML, "");
});

// ── 資料過期警示 ────────────────────────────────────────────────
// 起因：feed workflow 用 GITHUB_TOKEN 推的 commit 不會觸發 on:push 的 pages-deploy，
// 資料進得了 repo 卻上不了線。實測 2026-08-10 線上停在 08-07、repo 已是當日，
// 3 天沒人發現。這幾條測的是「下次會被看見」。

// 用相對於現在的時間造樣本，就不必去 mock 時鐘
const hoursAgo = (h) => new Date(Date.now() - h * 3600000).toISOString();

// 兩頁各有一份 helper（本站無打包器，isPreviousTradingDay 本來就是這樣重複的）。
// 這條擋的是日後只改其中一份造成的分叉——比照 dividendCv() 在資料層與前端互驗的做法。
// 首頁曾經是第三份；三張狀態卡移除後它不再顯示任何資料，也就沒有陳舊度可判。
async function stalenessHelpers() {
  const stocks = await loadApp(async () => response(staticFeed()));
  const marketPath = fileURLToPath(new URL("../../market/index.html", import.meta.url));
  const marketHtml = await readFile(marketPath, "utf8");
  const marketScript = marketHtml.match(/<script>((?:(?!<\/script>)[\s\S])*)<\/script>\s*<\/body>/)?.[1];
  assert.ok(marketScript, "market inline script should be present");
  const marketWindow = { __MARKET_SKIP_AUTO_INIT__: true, location: { href: "https://local.test/", search: "" } };
  const marketCtx = vm.createContext({
    console, document: createDocument().document, fetch: async () => response({}),
    Headers, Intl, URL, URLSearchParams, setTimeout, clearTimeout, window: marketWindow,
  });
  vm.runInContext(marketScript, marketCtx, { filename: "market-index.html" });
  return {
    "stocks/index.html": stocks.context.window.PortfolioConsoleApp.helpers.stalenessNote,
    "market/index.html": marketWindow.MarketApp.helpers.stalenessNote,
  };
}

test("both data pages agree on when data counts as stale", async () => {
  const helpers = await stalenessHelpers();
  const names = Object.keys(helpers);
  assert.equal(names.length, 2);
  for (const name of names) {
    assert.equal(typeof helpers[name], "function", `${name} 缺少 stalenessNote`);
  }
  // 逐個時點比對三份輸出必須逐字相同，任何一頁被改動都會當場失敗
  for (const h of [1, 24, 59, 71, 73, 100, 200]) {
    const at = hoursAgo(h);
    const outputs = names.map((n) => helpers[n](at));
    assert.equal(new Set(outputs).size, 1,
      `${h} 小時前的判定三頁不一致：${JSON.stringify(Object.fromEntries(names.map((n, i) => [n, outputs[i]])))}`);
  }
});

test("a normal weekend gap does not raise a false alarm", async () => {
  const helpers = await stalenessHelpers();
  for (const [name, fn] of Object.entries(helpers)) {
    // 最長的正常間隔：週五 22:00 → 週一 09:00 台北 ＝ 59 小時
    assert.equal(fn(hoursAgo(59)), "", `${name}: 正常週末不可誤報，否則每週一都在喊狼來了`);
    assert.equal(fn(hoursAgo(71)), "", `${name}: 門檻 72 小時之內都不該亮`);
  }
});

test("a genuinely broken pipeline is called out with how old the data is", async () => {
  const helpers = await stalenessHelpers();
  for (const [name, fn] of Object.entries(helpers)) {
    const note = fn(hoursAgo(80));
    assert.match(note, /3 天未更新/, `${name}: 要說得出過期幾天，只說「過期」使用者無從判斷嚴重性`);
    // 連假期間資料確實就是那麼舊，警示是誠實的——但要讓人分得出兩種可能
    assert.match(note, /連假/, `${name}: 要說明也可能是連假，否則使用者以為系統壞了`);
    assert.match(note, /中斷/, `${name}: 也要說明可能是更新流程中斷`);
  }
});

test("a missing or unparsable timestamp stays silent instead of guessing", async () => {
  const helpers = await stalenessHelpers();
  for (const [name, fn] of Object.entries(helpers)) {
    assert.equal(fn(""), "", `${name}: 沒有時戳就無從判斷，不可猜`);
    assert.equal(fn(null), "", `${name}: null 不可當成很舊`);
    assert.equal(fn("not a date"), "", `${name}: 解析不了不可當成很舊`);
  }
});


// ── 2026-11-10 資料審查補的幾條 ────────────────────────────────────────────

// 市場 feed 的一列（2026-11-10 實抓值）。value 是交易所公布的成交金額（元）。
const FEED_1110 = {
  updatedAt: hoursAgo(1), tradeDate: "2026-11-10",
  marketDates: { twse: "2026-11-10", tpex: "2026-11-10" },
  valuationDates: { twse: "2026-11-10", tpex: "2026-11-10" },
  errors: [],
};
const feed1110 = (stocks) => ({ ...FEED_1110, count: stocks.length, stocks });
const ROW_2330 = { code: "2330", name: "台積電", market: "twse", close: 2285, change: 50, high: 2285, low: 2230,
  volume: 36575797, value: 82847295812, pe: 26.49, dividendYield: 0.96, pbRatio: 9.21, hi52: 2590, lo52: 1375, fromHi: -11.8 };

function mockFeeds({ market, risk }) {
  return async (url) => {
    const href = String(url);
    if (href.startsWith("/data/market-feed.json")) return market ? response(market) : response({}, {}, { status: 503 });
    if (href.startsWith("/data/stock-risk-feed.json")) return risk ? response(risk) : response({}, {}, { status: 503 });
    throw new Error(`unavailable: ${href}`);
  };
}

// state.today 存進 localStorage，而 fillFromMarketRows 原本只補「還沒有價格」的代碼——
// 自行加入的標的從加入那天起價格就再也沒動過，PE／PB／殖利率還被換算到那個舊價格。
test("a user-added stock keeps following the market feed on later visits", async () => {
  const storage = createLocalStorage({
    [STATE_KEY]: JSON.stringify({
      watchlist: [{ code: "2330" }, { code: "2454" }, { code: "2603" }],
      today: {
        "2454": { close: 1000, change: 5, time: "2026-10-01", src: "market", date: "2026-10-01" },
        // 改版前的存檔沒有 date／src，只有 time
        "2603": { close: 50, change: 1, time: "2026-09-01" },
      },
    }),
  });
  const { context, document } = await loadApp(mockFeeds({
    market: feed1110([
      ROW_2330,
      { code: "2454", name: "聯發科", market: "twse", close: 1395, change: 15, pe: 18.62, pbRatio: 3.41, dividendYield: 4.73, hi52: 1650, volume: 5000000, value: 6950000000 },
      { code: "2603", name: "長榮", market: "twse", close: 190.5, change: -1, pe: 6.1, hi52: 220, volume: 20000000, value: 3800000000 },
    ]),
    risk: staticFeed({ eod: [{ code: "2330", name: "台積電", close: 2285, change: 50, date: "2026-11-10" }] }),
  }), { localStorage: storage });
  await context.window.PortfolioConsoleApp.init();

  const html = document.getElementById("scoreBody").innerHTML;
  assert.match(html, /1,395/, "加入那天的 1,000 不可以一直留著");
  assert.doesNotMatch(html, /<td class="px">1,000<\/td>/);
  assert.match(html, /190\.5/, "舊格式的存檔（沒有 date）也要被換掉");
  assert.match(html, /<td class="num">18\.62<\/td>/, "估值分母就是 feed 的收盤，不可以被換算到舊價格");
  const state = context.window.PortfolioConsoleApp.getState();
  assert.equal(state.today["2454"].date, "2026-11-10");
  assert.equal(state.today["2454"].src, "market");
  // 來源列要講出這兩檔不是主來源報的
  assert.match(document.getElementById("dataSource").textContent, /2 檔取自全市場 feed（TWSE MI_INDEX／TPEx 收盤）（交易日 2026-11-10）/);
});

// 主來源報過價、但日期確定比 feed 舊的列要被換掉；同一天的不動（13:30 快照比較精準）
test("a live quote is only replaced when the feed is provably newer", async () => {
  const run = async (riskDate) => {
    const app = await loadApp(mockFeeds({
      market: feed1110([ROW_2330]),
      risk: staticFeed({ eod: [{ code: "2330", name: "台積電", close: 2235, change: 100, date: riskDate }] }),
    }));
    await app.context.window.PortfolioConsoleApp.init();
    return app;
  };
  const older = await run("2026-11-09");
  assert.match(older.document.getElementById("scoreBody").innerHTML, /2,285/, "11-09 的收盤比 feed 的 11-10 舊");
  const olderSource = older.document.getElementById("dataSource").textContent;
  assert.match(olderSource, /全市場 feed（TWSE MI_INDEX／TPEx 收盤）（交易日 2026-11-10）/);
  assert.doesNotMatch(olderSource, /stock-risk-feed/, "主來源一列都沒留下時不可以把它的名字掛在新數字上");
  const same = await run("2026-11-10");
  assert.match(same.document.getElementById("scoreBody").innerHTML, /2,235/, "同一天就留著主來源報的價");
});

// 成交額原本是「本頁收盤 × feed 的成交股數」：不是成交金額，而且收盤比 feed 新一天時
// 是今天的價格乘昨天的量。改成交易所公布的成交金額，日期對不上就講出來。
test("turnover is the exchange's traded value and is dated when the close is newer", async () => {
  const run = async (riskRow, row = ROW_2330) => {
    const app = await loadApp(mockFeeds({ market: feed1110([row]), risk: staticFeed({ eod: [riskRow] }) }));
    await app.context.window.PortfolioConsoleApp.init();
    return app.document.getElementById("scoreBody").innerHTML;
  };
  const aligned = await run({ code: "2330", name: "台積電", close: 2285, change: 50, date: "2026-11-10" });
  assert.match(aligned, /<td class="num">828\.47<\/td>/, "82,847,295,812 元 = 828.47 億，不是 2,285 × 36,575,797 = 835.76 億");

  const newer = await run({ code: "2330", name: "台積電", close: 2300, change: 15, high: 2310, date: "2026-11-11" });
  assert.match(newer, /title="這是 2026-11-10 的成交金額[^"]*">828\.47 ⚠/, "日期對不上時照印但要講是哪一天的");

  const { value, ...legacy } = ROW_2330;
  const estimated = await run({ code: "2330", name: "台積電", close: 2285, change: 50, date: "2026-11-10" }, legacy);
  assert.match(estimated, /title="全市場 feed 這一版沒有成交金額[^"]*">835\.76 ⚠/, "舊 feed 退回估算時要標成估算");
});

// 本頁收盤比 feed 新一天時，feed 的 hi52 還不含今天。創新高那天原本會印出正的「距一年高」。
test("distance from the one-year high is never positive", async () => {
  const app = await loadApp(mockFeeds({
    market: feed1110([ROW_2330]),
    risk: staticFeed({ eod: [{ code: "2330", name: "台積電", close: 2700, change: 415, high: 2720, date: "2026-11-11" }] }),
  }));
  await app.context.window.PortfolioConsoleApp.init();
  const html = app.document.getElementById("scoreBody").innerHTML;
  assert.match(html, /<td class="num neg">-0\.7%<\/td>/, "(2700 − 2720) ÷ 2720：今天的高點就是新的一年高");
  assert.doesNotMatch(html, /<td class="num pos">\+?4\.2%<\/td>/, "不可以拿舊的 hi52 2,590 算出 +4.2%");
});

// 6669 緯穎 9/2 除權（股數約 ×2.98），證交所的殖利率仍用除權前的每股股利，畫面上是 9.78%。
test("a share-basis flag from the pipeline is shown on the affected cell only", async () => {
  const app = await loadApp(mockFeeds({
    market: feed1110([{ code: "6669", name: "緯穎", market: "twse", close: 1680, change: 35, volume: 3476178, value: 5865205780,
      pe: 14.82, dividendYield: 9.78, pbRatio: 5.22, hi52: 2875, lo52: 1102.99,
      basis: { dividendYield: { date: "2026-09-02", kind: "stock", ratio: 2.983 } } }]),
    risk: staticFeed({ eod: [{ code: "6669", name: "緯穎", close: 1680, change: 35, date: "2026-11-10" }] }),
  }));
  await app.context.window.PortfolioConsoleApp.init();
  const html = app.document.getElementById("scoreBody").innerHTML;
  const cards = app.document.getElementById("stockCards").innerHTML;
  assert.match(html, /<td class="num"><span class="stale" title="2026-09-02 配股除權後，股數約為原本的 2\.98 倍（依參考價推算）；交易所的殖利率仍以變動前的每股現金股利計算，數字偏高。[^"]*">9\.78 ⚠<\/span><\/td>/);
  assert.match(html, /<td class="num">14\.82<\/td>/, "Q3 財報已對齊，PE 不標");
  assert.match(cards, /9\.78% ⚠/, "手機卡片也要標");
  assert.match(cards, /<div class="data-line">⚠ <b>殖利率<\/b> 2026-09-02 配股除權後/, "觸控螢幕看不到 title，卡片上要直接寫出原因");
  assert.doesNotMatch(cards, /⚠ <b>PE<\/b>/, "沒被標的欄位不寫說明");
  assert.doesNotMatch(html + cards, /投資建議|買進|賣出|保證/, "說明不可以變成建議");
});

// 說明寫「欄位與全市場清單一致」，殖利率欄卻少了 /market/ 那個隱含配發率記號
test("/stocks/ and /market/ word the valuation flags identically", async () => {
  const stocks = await loadApp(async () => response(staticFeed()));
  const marketHtml = await readFile(fileURLToPath(new URL("../../market/index.html", import.meta.url)), "utf8");
  const marketScript = marketHtml.match(/<script>((?:(?!<\/script>)[\s\S])*)<\/script>\s*<\/body>/)?.[1];
  const marketWindow = { __MARKET_SKIP_AUTO_INIT__: true, location: { href: "https://local.test/", search: "" } };
  vm.runInContext(marketScript, vm.createContext({
    console, document: createDocument().document, fetch: async () => response({}),
    Headers, Intl, URL, URLSearchParams, setTimeout, clearTimeout, window: marketWindow,
  }));
  const s = stocks.context.window.PortfolioConsoleApp.helpers;
  const m = marketWindow.MarketApp.helpers;
  const reduction = { date: "2026-09-21", kind: "reduction", ratio: 0.873 };
  const bases = [
    { dividendYield: { date: "2026-09-02", kind: "stock", ratio: 2.983 } },
    { pe: reduction, pbRatio: reduction, dividendYield: reduction },
    { pe: { date: "2026-08-28", kind: "stock", ratio: 1.129 }, dividendYield: { date: "2026-08-28", kind: "stock", ratio: 1.3, events: 2 } },
    { pe: { date: "bad", kind: "stock", ratio: 2 } },
    { pe: "junk" },
    null,
  ];
  for (const basis of bases) {
    for (const key of ["pe", "pbRatio", "dividendYield"]) {
      assert.equal(s.shareBasisNote(basis, key), m.shareBasisNote(basis, key), `${JSON.stringify(basis)} / ${key}`);
    }
  }
  assert.match(s.shareBasisNote(bases[1], "pe"), /減資後，股數約為原本的 0\.87 倍.*本益比仍以變動前的每股盈餘計算，數字偏高/, "減資：PE 的分母是舊股數的每股盈餘，偏高");
  assert.match(s.shareBasisNote(bases[1], "dividendYield"), /偏低/, "減資：殖利率的分子是舊股數的每股股利，偏低");
  assert.match(s.shareBasisNote(bases[2], "dividendYield"), /配股除權等 2 次股數變動後，股數約為原本的 1\.30 倍/);
  // 分母可能被換算到畫面上的收盤，所以不可以宣稱數字「照原樣」
  assert.doesNotMatch(s.shareBasisNote(bases[0], "dividendYield"), /原樣/);
  for (const row of [{ pe: 6.65, dividendYield: 102.66 }, { pe: 20, dividendYield: 10 }, { pe: null, dividendYield: 8 }]) {
    assert.deepEqual(JSON.parse(JSON.stringify(s.payoutFlag(row))), JSON.parse(JSON.stringify(m.payoutFlag(row))));
  }
});

// MIS 的 13:30 是臺灣時間；用裝置時區格式化的話，在國外開這頁會看到「05:30 收盤」
test("the source line shows Taipei time and the trading day", async () => {
  const quotes = completeMisClosingQuotes().map((q) => ({ ...q, time: "2026-11-10T13:30:00+08:00" }));
  const app = await loadApp(async (url) => {
    const href = String(url);
    if (href.includes("/quote?codes=")) return response({ quotes });
    if (href.includes("/quote?indices")) return response({ indices: [] }, {}, { status: 502 });
    if (href.startsWith("/data/stock-risk-feed.json")) return response(staticFeed());
    throw new Error(`unexpected: ${href}`);
  }, { location: { href: "https://blackjw1212.github.io/stocks/", hostname: "blackjw1212.github.io", search: "" } });
  await app.context.window.PortfolioConsoleApp.init();
  const text = app.document.getElementById("dataSource").textContent;
  // zh-TW 的 toLocaleString 在日期與時間之間放的是 U+2009（窄空格），不是一般空白
  assert.match(text, /TWSE MIS closing quote \/ 2026\/11\/10\s13:30:00（交易日 2026-11-10）/);
});

// 說明寫「點代碼開 TradingView」，但代號表只有內建 13 檔
test("user-added stocks get a TradingView link from their market", async () => {
  const { context } = await loadApp(async () => response(staticFeed()));
  const h = context.window.PortfolioConsoleApp.helpers;
  h.setMarketRowsForTest({ "6488": { code: "6488", name: "環球晶", market: "tpex" }, "2454": { code: "2454", name: "聯發科", market: "twse" } });
  assert.match(h.tradingViewUrl("6488"), /symbol=TPEX%3A6488/);
  assert.match(h.tradingViewUrl("2454"), /symbol=TWSE%3A2454/);
  assert.equal(h.tradingViewUrl("9999"), "", "不在 feed 裡的代碼不連");
});

// 只有 +08:00 的時間剛好前 10 碼就是臺灣日期；UTC 的 22:30 在臺灣已經是隔天
test("trading dates from timestamps are taken in Taipei time", async () => {
  const { context } = await loadApp(async () => response(staticFeed()));
  const { isoDateOf } = context.window.PortfolioConsoleApp.helpers;
  assert.equal(isoDateOf("2026-11-10T13:30:00+08:00"), "2026-11-10");
  assert.equal(isoDateOf("2026-11-09T22:30:00Z"), "2026-11-10");
  assert.equal(isoDateOf("2026-11-09T15:59:59.000Z"), "2026-11-09");
  assert.equal(isoDateOf("2026-11-10"), "2026-11-10");
  assert.equal(isoDateOf("1151110"), "2026-11-10");
  assert.equal(isoDateOf("junk"), "");
});

// 盤前（MIS 約 07:50 換日後、開盤後第一筆成交前）Worker 的指數 price 是 null，只剩昨收。
// 原本整列丟掉，頁首兩張卡從換日紅字「即時指數暫無法更新」一路到 09:00。
// 下面是 2026-11-11 07:50 實抓的 Worker 回應。
test("before the first trade the index cards show yesterday's close, not an error", async () => {
  const preOpen = {
    indices: [
      { id: "taiex", name: "發行量加權股價指數", price: null, previousClose: 42711.92, change: null, pctChange: null, exchange: "tse", time: "2026-11-11T07:50:00+08:00" },
      { id: "tpex", name: "櫃買指數", price: null, previousClose: 332.97, change: null, pctChange: null, exchange: "otc", time: "2026-11-11T07:50:00+08:00" },
    ],
  };
  const { context, document } = await loadApp(async (url) => {
    const href = String(url);
    if (href.includes("/quote?indices=taiex,tpex")) return response(preOpen, { "X-Data-Source": "TWSE MIS public quote feed" });
    if (href.includes("/quote?codes=")) return response({ quotes: [] });
    if (href.startsWith("/data/stock-risk-feed.json")) return response(staticFeed());
    throw new Error(`unavailable: ${href}`);
  }, { location: { href: "https://blackjw1212.github.io/stocks/", hostname: "blackjw1212.github.io", search: "" } });
  await context.window.PortfolioConsoleApp.init();

  assert.equal(document.getElementById("headerQuoteTaiexValue").textContent, "42,711.92");
  assert.equal(document.getElementById("headerQuoteTpexValue").textContent, "332.97");
  assert.equal(document.getElementById("headerQuoteTaiexChange").textContent, "昨收 · 今日尚無成交");
  assert.match(document.getElementById("headerQuoteTaiexStatus").textContent, /TWSE MIS 昨收/);
  assert.doesNotMatch(document.getElementById("headerQuoteTaiexStatus").className, /error/, "資料在，不是上游壞了");
  assert.doesNotMatch(document.getElementById("headerQuoteTaiexChange").textContent, /0\.00/, "昨收減昨收不是平盤");

  // 純函式：有成交時照舊算漲跌；連昨收都沒有才丟掉
  const { normalizeMarketIndexPayload } = context.window.PortfolioConsoleApp.helpers;
  const rows = JSON.parse(JSON.stringify(normalizeMarketIndexPayload(preOpen)));
  assert.deepEqual(rows[0], { id: "taiex", label: "加權", price: 42711.92, change: null, pctChange: null, time: "2026-11-11T07:50:00+08:00", previousCloseOnly: true });
  assert.equal(normalizeMarketIndexPayload({ indices: [{ id: "taiex", price: null, previousClose: null }] }).length, 0);
  assert.equal(normalizeMarketIndexPayload({ indices: [{ id: "taiex", price: 43000, previousClose: 42711.92 }] })[0].previousCloseOnly, undefined);
});
