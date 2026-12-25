// 資料層 Schema 驗證：確保 pipeline 產出的 JSON 結構與型別穩定。
// 這取代 TypeScript 介面的角色——本 repo 無 TS 工具鏈，用執行期驗證達成同一目的：
// 擋住壞資料進入前端與最佳化器。
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import {
  classifyEtf, cleanUnitRatio, cvWindowAmounts, dividendCv, isCoreEtf, sameDividendAmount, splitFactorAfter, splitLikeRatio, srcRank,
  SAME_CYCLE_DAYS,
} from "../../scripts/update-etf-feed.mjs";

const readJson = async (rel) => JSON.parse(await readFile(fileURLToPath(new URL(rel, import.meta.url)), "utf8"));

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const optNum = (v) => v == null || isNum(v);

// 上游一個市場中斷就整批消失，是 2026-07-28 實際發生的事故（ETF 348→231、個股上櫃 853→0）。
// 逐市場下限比「總筆數下限」更有意義：總數掉一半才會觸發，掉一個市場往往還在門檻之上。
const assertBothMarkets = (rows, label, floors) => {
  const byMarket = rows.reduce((acc, row) => ({ ...acc, [row.market]: (acc[row.market] || 0) + 1 }), {});
  assert.ok(byMarket.twse >= floors.twse, `${label}: 上市只剩 ${byMarket.twse || 0} 檔（下限 ${floors.twse}）——上游中斷未被保留？`);
  assert.ok(byMarket.tpex >= floors.tpex, `${label}: 上櫃只剩 ${byMarket.tpex || 0} 檔（下限 ${floors.tpex}）——上游中斷未被保留？`);
};

test("market-feed.json matches the expected schema", async () => {
  const feed = await readJson("../../data/market-feed.json");
  assert.match(feed.updatedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.match(feed.tradeDate, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(feed.tradeDate <= new Date().toISOString().slice(0, 10), "交易日不得在未來");
  assert.ok(Array.isArray(feed.stocks) && feed.stocks.length >= 1500, `expected 1500+ stocks, got ${feed.stocks.length}`);
  assert.equal(feed.count, feed.stocks.length);
  assert.ok(Array.isArray(feed.errors));
  assertBothMarkets(feed.stocks, "market-feed", { twse: 800, tpex: 500 });

  // 估值日：PE/PB/殖利率的分母是股價，來源比收盤晚一天發佈是常態，
  // 所以 feed 必須說得出這些欄位是哪一天的，不能讓人以為＝tradeDate。
  assert.match(feed.valuationDate, /^\d{4}-\d{2}-\d{2}$/, "valuationDate 必須存在且為 ISO 日期");
  assert.ok(feed.valuationDate <= new Date().toISOString().slice(0, 10), "估值日不得在未來");
  assert.equal(typeof feed.valuationDates, "object");
  for (const market of Object.keys(feed.valuationDates)) {
    assert.ok(market === "twse" || market === "tpex", `valuationDates 只該有 twse/tpex，出現 ${market}`);
    assert.match(feed.valuationDates[market], /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(feed.valuationDate <= feed.valuationDates[market], "valuationDate 應為各市場的最舊者");
  }
  // 落差要**逐市場**判斷。只比 valuationDate 與 tradeDate 會漏報：兩者都取最小值，
  // 當 TWSE 收盤比 TPEX 新時最小值會相等，但上市那千餘檔的落差是真的。
  // 這裡不斷言「估值日必定 ≤ 收盤日」——TPEX 收盤保留舊值而估值抓到新的時，
  // 反向落差也會發生，那同樣是要被揭露的事實，不是解析錯誤。
  for (const market of Object.keys(feed.valuationDates)) {
    if (!feed.marketDates || !feed.marketDates[market]) continue;
    if (feed.valuationDates[market] === feed.marketDates[market]) continue;
    assert.ok(
      feed.errors.some((e) => e && e.source === "stale-valuation" && e.market === market),
      `${market} 的估值日 ${feed.valuationDates[market]} 與收盤日 ${feed.marketDates[market]} 不一致時必須寫進 errors[]`,
    );
  }

  const codes = new Set();
  for (const row of feed.stocks) {
    const at = (msg) => `${row.code}: ${msg}`;
    assert.match(row.code, /^\d{4}[A-Z]?$/, at("code shape"));
    assert.ok(!codes.has(row.code), at("duplicate code"));
    codes.add(row.code);
    assert.equal(typeof row.name, "string", at("name"));
    assert.ok(row.market === "twse" || row.market === "tpex", at("market"));
    // close = 0 曾被當成價格寫入（9110），會讓漲跌幅與估值除以零
    assert.ok(isNum(row.close) && row.close > 0, at("close must be a positive number"));
    for (const key of ["change", "open", "high", "low", "volume", "pe", "dividendYield", "pbRatio", "hi52", "lo52", "fromHi"]) {
      assert.ok(optNum(row[key]), at(`${key} must be a number or absent`));
    }
    if (isNum(row.hi52) && isNum(row.lo52)) assert.ok(row.hi52 >= row.lo52, at("52w high must not sit below the low"));
  }

  // 成交金額（元）的定義性檢查：成交金額 ÷ 成交股數就是當日均價，必然落在最低價與最高價之間。
  // 單位一錯（櫃買的逐日表用「仟元」、成交量用「張」）這個比值會差上千倍，肉眼在 minified feed
  // 裡看不出來。鉅額與盤後交易會讓少數列略微出界（2026-11-10 實測上市 1/1,097、上櫃 9/868，
  // 最遠 6664 均價是最低價的 0.96 倍），所以逐列只擋離譜的單位錯，整體再要求 95% 落在區間內。
  const valued = feed.stocks.filter((row) => isNum(row.value) && row.volume > 0 && row.high > 0 && row.low > 0);
  if (valued.length) {
    let inside = 0;
    for (const row of valued) {
      const vwap = row.value / row.volume;
      assert.ok(vwap > row.low * 0.5 && vwap < row.high * 1.5,
        `${row.code}: 成交金額 ${row.value} ÷ 成交股數 ${row.volume} = ${vwap.toFixed(2)}，離當日區間 ${row.low}–${row.high} 太遠——單位錯了？`);
      if (vwap >= row.low * 0.99 && vwap <= row.high * 1.01) inside += 1;
    }
    assert.ok(inside / valued.length >= 0.95, `只有 ${inside}/${valued.length} 列的均價落在當日高低之間`);
    // 一旦開始輸出就不可以半途掉一大批：有成交量的列至少九成五要帶成交金額
    const traded = feed.stocks.filter((row) => row.volume > 0).length;
    assert.ok(valued.length / traded >= 0.95, `有成交量的 ${traded} 列只有 ${valued.length} 列帶成交金額`);
  }
});

// 配股／減資後的估值基準標記（update-market-feed.mjs 的 shareBasisFlag）。
// 每一個 ⚠ 都必須追得到 market-52w.json 裡真的發生過的股數事件——那份清單同時是
// 「距一年高已還原」的依據，兩邊講的必須是同一批事件。標記指向不存在的事件，
// 等於憑空宣稱交易所的數字有問題。
test("market-feed share-basis flags point at real share-count events", async () => {
  const feed = await readJson("../../data/market-feed.json");
  const acc = await readJson("../../data/market-52w.json");
  const adjusted = acc.adjusted || {};
  for (const row of feed.stocks.filter((r) => r.basis)) {
    const at = (msg) => `${row.code}: ${msg}`;
    const keys = Object.keys(row.basis);
    assert.ok(keys.length, at("basis 不可以是空物件"));
    const valuationDate = feed.valuationDates && feed.valuationDates[row.market];
    for (const field of keys) {
      const b = row.basis[field];
      assert.ok(["pe", "pbRatio", "dividendYield"].includes(field), at(`basis 標了不存在的欄位 ${field}`));
      assert.ok(isNum(row[field]), at(`basis 標了 ${field}，但這一列沒有那個數字`));
      assert.match(b.date, /^\d{4}-\d{2}-\d{2}$/, at(`basis.${field}.date`));
      assert.ok(["stock", "reduction"].includes(b.kind), at(`basis.${field}.kind ${b.kind} 不是已知不會被重算的事件種類`));
      assert.ok(isNum(b.ratio) && b.ratio > 0 && Math.abs(b.ratio - 1) >= 0.09, at(`basis.${field}.ratio ${b.ratio}`));
      if (b.events != null) assert.ok(Number.isInteger(b.events) && b.events >= 2, at("events 只在兩次以上時出現"));
      if (valuationDate) assert.ok(b.date <= valuationDate, at("事件日不可以晚於估值日"));
      const event = adjusted[`${row.code}@${b.date}`];
      assert.ok(event, at(`market-52w.json 的 adjusted 沒有 ${row.code}@${b.date} 這個事件`));
      assert.equal(event.k, b.kind, at("事件種類要跟 adjusted 一致"));
      // 只有一次事件時，比例就是那個事件參考價比的倒數——定義性檢查，抄錯方向會當場現形
      if (b.events == null) assert.ok(Math.abs(b.ratio - 1 / event.f) < 0.002, at(`ratio ${b.ratio} 對不上 1 ÷ ${event.f}`));
    }
  }
});

test("etf-feed.json matches the expected schema", async () => {
  const feed = await readJson("../../data/etf-feed.json");
  assert.match(feed.updatedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.match(feed.tradeDate, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(feed.tradeDate <= new Date().toISOString().slice(0, 10), "交易日不得在未來");
  assert.ok(Array.isArray(feed.stocks) && feed.stocks.length >= 300, `expected 300+ ETFs, got ${feed.stocks.length}`);
  assert.equal(feed.count, feed.stocks.length);

  // 交易日必須逐市場算並取最小值。實測 2026-08-06：上市 232 檔停在 08-05
  // （openapi STOCK_DAY_ALL 當日不發佈）、上櫃 116 檔已是 08-06，整份卻被標成
  // 08-06——那 232 檔掛著它們沒有的日期，00631L 顯示 34.15 而券商是 33.85。
  assert.equal(typeof feed.marketDates, "object", "必須逐市場輸出日期，否則落差無從得知");
  assert.deepEqual(Object.keys(feed.marketDates).sort(), ["tpex", "twse"], "少一個市場＝那個市場的列掛著別人的日期");
  for (const market of Object.keys(feed.marketDates)) {
    assert.ok(market === "twse" || market === "tpex", `marketDates 只該有 twse/tpex，出現 ${market}`);
    assert.match(feed.marketDates[market], /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(feed.tradeDate <= feed.marketDates[market], "tradeDate 必須是各市場的最舊者，不可取最大值");
  }
  // 每一列的日期不得比 tradeDate 新——新的話代表 tradeDate 又取回最大值了
  for (const row of feed.stocks) {
    if (!row.date) continue;
    assert.ok(row.date >= feed.tradeDate, `${row.code}: 列日期 ${row.date} 比 tradeDate ${feed.tradeDate} 舊`);
    const market = row.market === "tpex" ? "tpex" : "twse";
    if (feed.marketDates[market]) {
      assert.ok(row.date <= feed.marketDates[market], `${row.code}: 列日期超出該市場的 ${feed.marketDates[market]}`);
    }
  }

  // 產業集中度：比對不到的權重必須獨立計數，不可被吞掉或攤進其他產業。
  // 實測 00712 復華富時不動產前十大 78.6% 全是美國 REITs、比對到 0%——
  // 若被吞掉，它會顯示成「完全沒有產業集中度」，那是最危險的誤導。
  const withMix = feed.stocks.filter((row) => row.sectorMix);
  assert.ok(withMix.length >= 150, `expected 150+ ETFs with sectorMix, got ${withMix.length}`);
  for (const row of withMix) {
    const at = (msg) => `${row.code}: ${msg}`;
    const m = row.sectorMix;
    assert.ok(Array.isArray(m.sectors), at("sectors 必須是陣列"));
    for (const s of m.sectors) {
      assert.ok(s.name && s.weight > 0, at("產業列要有名稱與正權重"));
      assert.notEqual(s.name, "未分類", at("未分類不是產業，不可混進 sectors"));
    }
    const sectorTotal = m.sectors.reduce((sum, s) => sum + s.weight, 0);
    assert.ok(Math.abs(sectorTotal - m.matchedWeight) < 0.35, at(`產業合計 ${sectorTotal} 與 matchedWeight ${m.matchedWeight} 不符`));
    assert.ok(Math.abs(m.matchedWeight + m.unclassifiedWeight - m.coveredWeight) < 0.35,
      at("matched + unclassified 必須等於 covered，否則有權重憑空消失"));
    assert.ok(m.coveredWeight > 0 && m.coveredWeight <= 100.5, at(`coveredWeight ${m.coveredWeight} 超出範圍`));
  }

  // 配息走勢的資料點必須與 CV 同源。若兩邊各自從 history 撈一次，
  // 24 個月窗的邊界會分岔——實測 00939／00940 有 25 筆事件但 CV 只取 24 筆，
  // 結果會是「圖上 25 個點、CV 說 24 筆」，而沒有人看得出哪個對。
  const withSeries = feed.stocks.filter((row) => row.dividendSeries);
  assert.ok(withSeries.length >= 120, `expected 120+ ETFs with dividendSeries, got ${withSeries.length}`);
  for (const row of withSeries) {
    const at = (msg) => `${row.code}: ${msg}`;
    assert.ok(row.dividendSeries.length >= 4, at("少於 4 筆不可輸出序列，兩個點連成一線看起來像趨勢"));
    assert.equal(row.dividendSeries.length, row.dividendCvSamples,
      at(`序列 ${row.dividendSeries.length} 筆與 CV 樣本 ${row.dividendCvSamples} 筆不符——兩邊不同源`));
    let previous = "";
    for (const point of row.dividendSeries) {
      assert.match(point.d, /^\d{4}-\d{2}$/, at(`除息年月格式錯誤：${point.d}`));
      assert.ok(point.a > 0, at(`配息金額 ${point.a} 必須為正`));
      assert.ok(point.d >= previous, at("序列必須依除息日遞增，否則走勢圖的時間軸是亂的"));
      previous = point.d;
    }
  }

  // 無風險利率。Sharpe／Sortino 的分母來源必須說得出出處，
  // 而且**不可為 0**——0 會把超額報酬灌成全額報酬，畫面上看不出異狀。
  assert.ok(feed.riskFree, "feed 必須帶無風險利率，否則 Sharpe／Sortino 整欄消失");
  assert.ok(feed.riskFree.rate > 0 && feed.riskFree.rate < 12,
    `無風險利率 ${feed.riskFree.rate}% 超出合理範圍——多半是解析錯位抓到別的欄`);
  assert.match(feed.riskFree.effectiveFrom, /^\d{4}-\d{2}-\d{2}$/, "要說得出從何時起適用");
  assert.ok(feed.riskFree.source, "要說得出出處");

  // 下檔標準差（Sortino 的分母）。只算下跌但分母用全部樣本數，
  // 所以它在數學上**必然不大於**同期的總波動。若某檔反過來，是計算寫錯了。
  const withDownside = feed.stocks.filter((row) => row.downsideDeviation1y != null);
  assert.ok(withDownside.length >= 250,
    `expected 250+ ETFs with downsideDeviation1y, got ${withDownside.length}`);
  for (const row of withDownside) {
    for (const w of ["1y", "3y", "5y"]) {
      const dd = row["downsideDeviation" + w];
      const vol = row["volatility" + w];
      if (dd == null) continue;
      assert.ok(dd >= 0, `${row.code}: 下檔標準差 ${dd} 不可為負`);
      if (vol != null) {
        assert.ok(dd <= vol + 0.05,
          `${row.code}: ${w} 下檔標準差 ${dd} 大於總波動 ${vol}——只算下跌卻比全部還大，計算有誤`);
      }
    }
  }

  // 近一年總報酬。配息只會讓總報酬高於價格報酬，所以 total < price 一定是算錯了——
  // 實測 0052 沒做分割校正時就是 −73%（真值 +117.7%），這條會當場擋下。
  const withReturn = feed.stocks.filter((row) => row.totalReturn1y != null);
  assert.ok(withReturn.length >= 200, `expected 200+ ETFs with 1y return, got ${withReturn.length}`);
  for (const row of withReturn) {
    const at = (msg) => `${row.code}: ${msg}`;
    assert.ok(isNum(row.priceReturn1y), at("有總報酬就必須有價格報酬"));
    assert.ok(row.totalReturn1y >= row.priceReturn1y - 0.5,
      at(`總報酬 ${row.totalReturn1y}% 低於價格報酬 ${row.priceReturn1y}% —— 配息不可能是負貢獻`));
    // 台股一年不可能翻 10 倍或跌到剩 5%：這種數字只會來自沒校正的分割
    assert.ok(row.totalReturn1y > -95 && row.totalReturn1y < 900, at(`總報酬 ${row.totalReturn1y}% 超出常理`));
    assert.match(row.returnFrom, /^\d{4}-\d{2}-\d{2}$/, at("returnFrom"));
    assert.match(row.returnTo, /^\d{4}-\d{2}-\d{2}$/, at("returnTo"));
    const span = (Date.parse(row.returnTo) - Date.parse(row.returnFrom)) / 86400000;
    assert.ok(span >= 330, at(`區間只有 ${Math.round(span)} 天，不足以稱為「近一年」`));

    // 長窗只能比短窗更悲觀或相等：更長的期間必然包含短期間的那次下跌。
    // 這條擋住「切錯窗」——實測 0050 是 1Y −15.9%／3Y −28.5%／5Y −36.4%。
    if (row.maxDrawdown3y != null) {
      assert.ok(row.maxDrawdown3y <= row.maxDrawdown1y + 0.15,
        at(`3Y 回撤 ${row.maxDrawdown3y}% 竟比 1Y ${row.maxDrawdown1y}% 淺`));
    }
    if (row.maxDrawdown5y != null && row.maxDrawdown3y != null) {
      assert.ok(row.maxDrawdown5y <= row.maxDrawdown3y + 0.15,
        at(`5Y 回撤 ${row.maxDrawdown5y}% 竟比 3Y ${row.maxDrawdown3y}% 淺`));
    }
    // 長窗一定要有 CAGR，否則畫面切到 3Y/5Y 會出現「有總報酬卻沒年化」的空洞
    for (const w of ["3y", "5y"]) {
      if (row["totalReturn" + w] == null) continue;
      assert.ok(isNum(row["cagr" + w]), at(`有 ${w} 總報酬就必須有 CAGR`));
      // CAGR 還原回總報酬要對得上
      const years = w === "3y" ? 3 : 5;
      const rebuilt = (Math.pow(1 + row["cagr" + w] / 100, years) - 1) * 100;
      assert.ok(Math.abs(rebuilt - row["totalReturn" + w]) < Math.max(2, Math.abs(row["totalReturn" + w]) * 0.03),
        at(`${w} CAGR ${row["cagr" + w]}% 還原不回總報酬 ${row["totalReturn" + w]}%`));
    }

    // 風險側與報酬側同進同出：只有一半的資料會讓評分把「不知道」當成「很好」
    assert.ok(isNum(row.volatility1y) && row.volatility1y > 0, at("有報酬就必須有波動度"));
    assert.ok(isNum(row.maxDrawdown1y), at("有報酬就必須有最大回撤"));
    // 回撤是峰谷跌幅：不可能為正，也不可能跌掉超過 100%
    assert.ok(row.maxDrawdown1y <= 0 && row.maxDrawdown1y > -100,
      at(`最大回撤 ${row.maxDrawdown1y}% 不是合法的峰谷跌幅`));
    // 未校正分割會算出 −86% 這種數字（實測 0052 的 1:7）。台股 ETF 一年跌掉七成
    // 幾乎只可能是分割沒處理好，寧可讓測試紅燈也不要靜靜發布錯的風險分數。
    // 槓反與期貨型例外：它們真的跌得到。2026-12-24 原油反1 −67.8%、白銀期貨 −67.0%，
    // 再跌一成多就會讓每日步驟天天推不上去
    const floor = ["槓桿反向", "期貨型"].includes(row.type) ? -95 : -70;
    assert.ok(row.maxDrawdown1y > floor, at(`最大回撤 ${row.maxDrawdown1y}% 過深，疑似分割未校正`));
    assert.ok(row.volatility1y < 200, at(`年化波動 ${row.volatility1y}% 超出常理`));
  }
  assert.ok(Array.isArray(feed.errors));
  assertBothMarkets(feed.stocks, "etf-feed", { twse: 150, tpex: 80 });

  const codes = new Set();
  for (const row of feed.stocks) {
    const at = (msg) => `${row.code}: ${msg}`;
    assert.match(row.code, /^00\d{2,4}[A-Z]?$/, at("code shape"));
    assert.ok(!codes.has(row.code), at("duplicate code"));
    codes.add(row.code);
    assert.equal(typeof row.name, "string", at("name"));
    assert.ok(row.market === "twse" || row.market === "tpex", at("market"));
    assert.ok(isNum(row.close) && row.close > 0, at("close must be a positive number"));
    for (const key of ["change", "volume", "nav", "discountPremium", "aum", "yield", "expenseRatio", "divMonthsCovered", "dividendCv", "yieldEstimated"]) {
      assert.ok(optNum(row[key]), at(`${key} must be a number or absent`));
    }
    // 推估與實績互斥：有完整年度實績就不該再掛推估值，否則畫面會二選一失準
    if (row.yieldEstimated != null) {
      assert.equal(row.yield, null, at("an estimate must only exist where there is no full-year yield"));
      assert.ok(row.yieldBasis && isNum(row.yieldBasis.events) && isNum(row.yieldBasis.months),
        at("an estimate must carry its basis"));
      assert.ok(row.yieldBasis.events >= 2 && row.yieldBasis.months >= 6, at("estimate basis too thin"));
    }
    assert.ok(typeof row.hasHoldingsData === "boolean", at("hasHoldingsData must be a boolean flag"));
    assert.ok(typeof row.isCore === "boolean", at("isCore must be a boolean flag"));
    assert.ok(typeof row.isActive === "boolean", at("isActive must be a boolean flag"));
    assert.ok(!(row.isActive && row.isCore), at("an actively managed fund must never be flagged core"));
    if (row.dps != null) {
      assert.ok(Array.isArray(row.dps), at("dps array"));
      for (const event of row.dps) {
        assert.ok(isNum(event.m) && event.m >= 1 && event.m <= 12, at("dps month in 1..12"));
        assert.ok(isNum(event.a) && event.a > 0, at("dps amount positive"));
      }
    }
    if (row.payMonths != null) {
      assert.ok(Array.isArray(row.payMonths), at("payMonths array"));
      row.payMonths.forEach((m) => assert.ok(isNum(m) && m >= 1 && m <= 12, at("payMonth in 1..12")));
    }
    if (row.topHoldings != null) {
      assert.ok(Array.isArray(row.topHoldings) && row.topHoldings.length <= 10, at("topHoldings <= 10"));
      let sum = 0;
      for (const holding of row.topHoldings) {
        assert.equal(typeof holding.name, "string", at("holding name"));
        assert.ok(isNum(holding.weight) && holding.weight > 0 && holding.weight <= 100, at("holding weight 0..100"));
        sum += holding.weight;
      }
      assert.ok(sum <= 100.01, at(`top holdings sum ${sum.toFixed(2)} exceeds 100%`));
      assert.match(row.holdingsAsOf || "", /^\d{4}-\d{2}-\d{2}$/, at("holdingsAsOf ISO date"));
      assert.ok(row.holdingsSource, at("holdings must carry a source attribution"));
      // 成分股是月頻揭露，資料日必為過去；未來日代表來源解析錯誤
      assert.ok(row.holdingsAsOf <= new Date().toISOString().slice(0, 10), at("holdingsAsOf must not be in the future"));
    }
  }
});

test("derived fields agree with the pipeline's own formulas", async () => {
  const feed = await readJson("../../data/etf-feed.json");
  let checkedCv = 0;
  let checkedCore = 0;
  // CV 的窗（24 月）比 dps 的窗（12 月）長，所以不能用 dps 回推。
  // 改為從版控中的配息歷史重算——這是真正的端到端一致性檢查。
  const history = await readJson("../../data/etf-div-history.json");
  for (const row of feed.stocks) {
    // 價格斷了、分割紀錄還沒到的基金，這一班刻意不發布由配息推得的欄位（見下面那條 basisBreak 的測試）。
    // 這裡要認得那個狀態：不認得的話，分割表抓不到的那一天這條會紅、整份 feed 推不上去。
    if (history.stocks[row.code] && history.stocks[row.code].basisBreak) {
      assert.equal(row.dividendCv, undefined, `${row.code}: 單位還沒對齊，不該有配息穩定度`);
      continue;
    }
    const expectedCv = dividendCv(cvWindowAmounts(history.stocks[row.code], row.date));
    if (expectedCv == null) {
      assert.equal(row.dividendCv, undefined, `${row.code}: cv must be absent when it cannot be computed`);
    } else {
      assert.equal(row.dividendCv, expectedCv, `${row.code}: stored cv drifted from the formula`);
      checkedCv += 1;
    }
    // 波動度必須真的用比殖利率更長的窗，否則這次改動等於沒生效
    const window = cvWindowAmounts(history.stocks[row.code], row.date);
    if (row.dps && row.dps.length) {
      assert.ok(window.length >= row.dps.length, `${row.code}: CV 窗不得短於 dps 窗`);
    }
    assert.equal(row.isCore, isCoreEtf(row), `${row.code}: stored isCore drifted from the rule`);
    if (row.isCore) checkedCore += 1;
    assert.equal(row.hasHoldingsData, Boolean(row.topHoldings && row.topHoldings.length), `${row.code}: hasHoldingsData drifted`);
  }
  assert.ok(checkedCv > 50, `expected many ETFs with a CV, got ${checkedCv}`);
  assert.ok(checkedCore >= 1, "at least one core ETF must be flagged");
});

test("known ETFs land in the expected quality bands", async () => {
  const feed = await readJson("../../data/etf-feed.json");

  // 核心判定綁純函式、用固定 row。
  //
  // 這裡原本寫的是 by["0050"].isCore === true 與 by["006208"].isCore === true，
  // 那是把當下的市價寫成契約：isCoreEtf 要求 yield <= 4.5，而 006208 在 2026-08-28
  // 收 245.1、近 12 月配息 8.198（殖利率 3.34%）——配息一動都不用動，股價跌到 182.2
  // （-25.7%）殖利率就破 4.5，斷言當場翻。0050 要跌 66.8% 才會，但兩條是同一個問題。
  // 00878 的 CV 已經用完全相同的方式讓 update-market-feed 連續失敗、data/ 停更 12 天，
  // 而驗證排在 commit 之前，所以代價是整站價格靜止。同一個坑不踩第二次。
  const coreRow = { code: "0050", name: "元大台灣50", type: "市值型", aum: 5000, yield: 1.5 };
  assert.equal(isCoreEtf(coreRow), true, "大型、低殖利率的被動股票型就是核心");
  assert.equal(isCoreEtf({ ...coreRow, aum: 1000 }), true, "1000 億是含邊界");
  assert.equal(isCoreEtf({ ...coreRow, aum: 999 }), false, "規模不到 1000 億不是核心");
  assert.equal(isCoreEtf({ ...coreRow, yield: 4.5 }), true, "4.5% 是含邊界");
  assert.equal(isCoreEtf({ ...coreRow, yield: 4.51 }), false, "殖利率超過 4.5 是高股息的角色，不是核心");
  // 槓反／期貨／外幣計價原本只是「剛好沒有配息紀錄」才沒被標成核心；
  // 00631L 規模 2,188 億，一次配息就會誤標，必須由規則而非巧合擋住
  assert.equal(isCoreEtf({ ...coreRow, yield: null }), false, "沒有配息紀錄不能當核心");
  assert.equal(isCoreEtf({ ...coreRow, code: "00981A" }), false, "主動型永不擔任核心（代碼 A 結尾）");
  assert.equal(isCoreEtf({ ...coreRow, name: "主動統一台股增長" }), false, "主動型永不擔任核心（名稱起首）");
  for (const type of ["期貨型", "外幣計價", "債券型", "槓桿反向"]) {
    assert.equal(isCoreEtf({ ...coreRow, type }), false, `${type} must never be core`);
  }

  // feed 端只驗結構。「每一列的 isCore 與規則一致」由上一條測試逐檔對過，這裡不重複；
  // 這裡擋的是規則整個失效或上游崩掉——核心集合空掉了要有人喊。
  const cores = feed.stocks.filter((row) => row.isCore);
  assert.ok(cores.length >= 1, "核心集合不得是空的");
  assert.ok(cores.every((row) => row.aum >= 1000), "核心一律是大型標的");
  assert.ok(cores.every((row) => !["債券型", "槓桿反向", "期貨型", "外幣計價"].includes(row.type)),
    "這四類不論規模多大都不該出現在核心集合裡");

  // 穩定配息者 CV 落在安全區、劇烈者被標出來
  // 後綴家族分類（先前 29 檔 A 全被誤歸主題型並已進入產生器候選池）。
  // 直接測純函式：綁 feed 裡的特定代碼會在該檔當日無成交時假性失敗——
  // 00625K 就因為 2026-07-29 沒有成交、收盤為 "--" 被正確剔除而弄倒過這條測試。
  assert.equal(classifyEtf("00403A", "野村臺灣新科技50"), "主動型");
  assert.equal(classifyEtf("00981T", "統一台灣高息動能平衡"), "平衡型");
  assert.equal(classifyEtf("00625K", "富邦上證180+R"), "外幣計價");
  assert.equal(classifyEtf("00840B", "凱基美國非投等債"), "債券型", "IG/非投等債即使名稱沒有『債』字也要歸債券型");
  assert.equal(classifyEtf("00981D", "主動統一台股增長"), "主動型");
  assert.equal(classifyEtf("00631L", "元大台灣50正2"), "槓桿反向");
  assert.equal(classifyEtf("00682U", "元大美元指數"), "期貨型");

  // feed 端只檢查「這些型別確實存在且旗標一致」，不綁單一代碼
  const activeFunds = feed.stocks.filter((row) => row.isActive);
  assert.ok(activeFunds.length >= 20, `expected the active family to be populated, got ${activeFunds.length}`);
  assert.equal(activeFunds.every((row) => row.isCore === false), true, "主動型一律不得為核心");
  for (const type of ["主動型", "債券型", "槓桿反向", "高股息", "市值型"]) {
    assert.ok(feed.stocks.some((row) => row.type === type), `feed 應涵蓋 ${type}`);
  }

  // 波動度不綁單一代碼。分級門檻在 market/index.html 的 cvGrade()：
  // ≤0.15 極穩、≤0.30 穩定、≤0.60 普通、≤1.00 波動、>1.00 很不穩。
  //
  // 這裡原本寫死 00878 < 0.3「should be very safe」。2026-08-18 00878 的官方配息
  // 由 0.66 跳到 1.01（TWSE etfDiv 查得），24 月窗的 CV 隨之由 0.18 升到 0.35，
  // 斷言就此永久失敗——它沒抓到任何 bug，只是把「當時的市場事實」寫成了契約。
  // 代價是 update-market-feed 卡在 Validate feed schemas 連續失敗 11 天，而驗證
  // 排在 commit 之前，所以 data/ 一次都沒更新，feed 凍結在 2026-08-17。
  // 水準跳升正是這個欄位該標出來的東西，測試不該反過來禁止它發生。
  // 分級行為改由下面那條純函式測試鎖住，這裡只驗 feed 的結構性質。
  const graded = feed.stocks.filter((row) => row.dividendCv != null && row.dividendCvSamples >= 4);
  assert.ok(graded.length > 50, `expected many gradable ETFs, got ${graded.length}`);
  assert.ok(graded.every((row) => Number.isFinite(row.dividendCv) && row.dividendCv >= 0),
    "CV 必須是非負有限數");
  // 全市場不可能全部落在同一格：真落在同一格就是 CV 被常數填掉或窗算壞了。
  assert.ok(graded.some((row) => row.dividendCv <= 0.3), "全市場應有配息穩定的標的");
  assert.ok(graded.some((row) => row.dividendCv > 0.6), "全市場應有被標出波動的標的");
});

// 分級行為綁在純函式上、用固定輸入。綁 feed 裡的特定代碼一定會被市場事實推翻——
// 00878 就是這樣把 pipeline 停了 11 天（原委寫在上一條測試裡）。本檔第 315 行
// 還記著 00625K 的同型事故，這已經是第二次。
test("dividendCv stays quiet on steady payers and surfaces level shifts", () => {
  const series = (...amounts) => amounts.map((a, i) => ({ d: `2025-${String((i % 12) + 1).padStart(2, "0")}`, a }));

  // 金額完全相同 → 沒有變異
  assert.equal(dividendCv(series(0.4, 0.4, 0.4, 0.4)), 0);
  // 緩降緩升、幅度有限 → 留在「穩定」帶（≤0.30）
  assert.equal(dividendCv(series(0.55, 0.5, 0.47, 0.4, 0.4, 0.42, 0.66)), 0.18);
  // 00878 的真實序列，補上 2026-08-18 那筆 1.01：一次跳升就該離開安全帶，
  // 但不該被誇大成「波動」（>0.6）——那一格留給 006208 那種數量級的跳升。
  assert.equal(dividendCv(series(0.55, 0.5, 0.47, 0.4, 0.4, 0.42, 0.66, 1.01)), 0.35);
  // 006208：0.989 → 4.75
  assert.ok(dividendCv(series(0.989, 0.989, 4.75, 4.75)) > 0.6);
  // 少於 2 筆無從判斷，必須回 null 而不是 0——回 0 會被 cvGrade 標成「極穩」
  assert.equal(dividendCv([]), null);
  assert.equal(dividendCv(series(0.4)), null);
});

test("curated domicile entries carry evidence and reach the feed", async () => {
  const staticData = await readJson("../../data/etf-static.json");
  const feed = await readJson("../../data/etf-feed.json");
  const by = Object.fromEntries(feed.stocks.map((row) => [row.code, row]));

  const curated = Object.entries(staticData.etfs).filter(([, v]) => typeof v.domesticRatio === "number");
  assert.ok(curated.length >= 3, `expected curated domicile entries, got ${curated.length}`);
  for (const [code, entry] of curated) {
    assert.ok(entry.domesticRatio >= 0 && entry.domesticRatio <= 1, `${code}: ratio 必須在 0..1`);
    // 人工判定一定要留下依據與日期，否則沒人敢動它、也無從複查
    assert.ok(entry.domicileBasis && entry.domicileBasis.length > 20, `${code}: 必須寫明判定依據`);
    assert.match(entry.domicileAsOf || "", /^\d{4}-\d{2}-\d{2}$/, `${code}: 必須有資料日`);
    if (by[code]) assert.equal(by[code].domesticRatio, entry.domesticRatio, `${code}: 人工值必須進到 feed`);
  }

  // 沒建表的標的不得被寫入這個欄位——前端要靠 undefined 才會回退到名稱推定，
  // 若誤寫成 0 等於讓全市場配息變免稅
  const uncurated = feed.stocks.filter((row) => row.domesticRatio != null && !staticData.etfs[row.code]);
  assert.deepEqual(uncurated.map((r) => r.code), [], "只有人工表裡的標的可以有 domesticRatio");
});

test("holdings expose overseas funds the name cannot reveal", async () => {
  // 這條是「表格別腐爛」的護欄：只要成分股顯示某檔幾乎全是外國公司，
  // 但名稱推定又認定它是國內、且沒有人工建表，就要當場失敗提醒補表。
  // 00712 復華富時不動產就是這樣被抓出來的——中文譯名（安納利資本管理公司…）
  // 完全看不出那是美國 REITs。
  const feed = await readJson("../../data/etf-feed.json");
  const staticData = await readJson("../../data/etf-static.json");
  const OVERSEAS = /美國|北美|美債|NASDAQ|那斯達克|S&P|標普|費城|全球|世界|歐洲|日本|韓|印度|越南|中國|陸股|滬深|新興|已開發|成熟市場|亞太|東協|德國|英國|加拿大|澳洲|巴西|港股|新加坡/i;
  // 外國公司的線索：拉丁字母，或中文譯名常見的公司型態後綴
  const looksForeign = (name) => /[A-Za-z]{3,}/.test(name)
    || /資本管理公司|投資公司|資產信託|不動產投資信託公司|抵押信託|房產基金|環球公司|數位公司/.test(name);

  const missing = [];
  for (const row of feed.stocks) {
    if (!row.topHoldings || row.topHoldings.length < 5) continue;
    if (row.domesticRatio != null || staticData.etfs[row.code]) continue;   // 已建表
    if (row.type === "債券型" || row.type === "外幣計價") continue;             // 型別已判定
    if (OVERSEAS.test(row.name)) continue;                                  // 名稱已看得出來
    // 不配息的標的產生不出應稅所得，判定它的來源地沒有意義——
    // 硬要建表只會養出一張沒人維護得動的表
    if (!(row.dps && row.dps.length)) continue;
    const foreignWeight = row.topHoldings.filter((h) => looksForeign(h.name))
      .reduce((sum, h) => sum + h.weight, 0);
    const total = row.topHoldings.reduce((sum, h) => sum + h.weight, 0);
    if (total > 0 && foreignWeight / total > 0.7) {
      missing.push(`${row.code} ${row.name}（前十大外國成分 ${Math.round(foreignWeight / total * 100)}%）`);
    }
  }
  assert.deepEqual(missing, [],
    `這些標的的成分股看起來是海外，但名稱推定會當成國內全額應稅——請在 etf-static.json 補 domesticRatio：\n  ${missing.join("\n  ")}`);
});

test("tax params carry their source and stay internally consistent", async () => {
  const params = await readJson("../../data/tax-params.json");
  // 不可以寫死年度或級距：update-tax-params.mjs 每年元旦會自動換年度，而這個檔是 commit 閘門——
  // 原本的 assert.equal(rocYear, 115) 會在 2027-01-01 起擋下每一班，整站行情停更
  const thisYear = new Date().getUTCFullYear() - 1911;
  assert.ok(Number.isInteger(params.rocYear) && params.rocYear >= 115 && params.rocYear <= thisYear, `年度 ${params.rocYear}`);
  assert.ok(params.appliesTo.startsWith(`${params.rocYear} 年度`), "說明文字的年度要跟級距同一年");
  assert.ok(params.manualRocYear <= params.rocYear, "人工欄位要記著核對到哪一年度");
  assert.ok(Array.isArray(params.sources) && params.sources.length, "稅率數字必須附出處");
  assert.ok(params.sources.every((s) => /^https:\/\//.test(s.url)), "出處要是可查證的連結");

  // 級距必須遞增、最後一級無上限，否則速算公式會選錯級距
  const ups = params.brackets.map((b) => b.upTo);
  assert.equal(ups[ups.length - 1], null, "最高級距不得有上限");
  const finite = ups.slice(0, -1);
  assert.deepEqual(finite, [...finite].sort((a, b) => a - b), "級距上緣必須遞增");
  if (params.rocYear === 115) assert.deepEqual(finite, [610000, 1380000, 2770000, 5190000]);

  // 累進差額的定義性檢查：在每個交界點，速算結果必須等於下一級距算出來的同一個數。
  // 這條會擋住「抄錯一個累進差額」——那種錯誤肉眼很難看出來。
  const quick = (net) => {
    for (const band of params.brackets) {
      if (band.upTo == null || net <= band.upTo) return net * band.rate - band.quickDeduction;
    }
    return 0;
  };
  for (let i = 0; i < params.brackets.length - 1; i += 1) {
    const edge = params.brackets[i].upTo;
    const next = params.brackets[i + 1];
    assert.ok(Math.abs(quick(edge) - (edge * next.rate - next.quickDeduction)) < 0.01,
      `級距 ${edge} 的交界處兩式不相等——累進差額抄錯了`);
  }
  if (params.rocYear === 115) {
    assert.equal(Math.round(quick(610000)), 30500, "對照財政部速算表");
    assert.equal(Math.round(quick(5190000)), 1126900);
  }

  // note 是下一個要動稅務數字的人唯一會讀到的「哪些欄位歸誰管」。它一度寫著
  // 「只偵測是否過期，永不改寫這裡的稅率」，而腳本其實會在通過 validateBrackets
  // 之後直接覆寫級距——照那句去理解就會理解反。
  // 用負面斷言而不是逐字釘住整段散文：以後改字不會紅，但那個假宣稱回不來。
  assert.doesNotMatch(params.note || "", /永不改寫|只偵測是否過期|數字一律人工/,
    "note 不可以再宣稱級距是純人工的——update-tax-params.mjs 會自動覆寫它");
  assert.match(params.note || "", /update-tax-params\.mjs/,
    "note 要指出哪一支腳本在維護這份檔案");

  assert.equal(params.dividend.creditRate, 0.085);
  assert.equal(params.dividend.creditCap, 80000);
  assert.equal(params.dividend.separateRate, 0.28);
  // 免稅額＋標準扣除＋薪資特扣，UI 用它當「年薪 −N」的提示
  const d = params.deductions;
  assert.equal(d.personalExemption + d.standardDeduction + d.salarySpecialDeduction, d.singleStandardThreshold);
});

test("the inline tax fallback never drifts from data/tax-params.json", async () => {
  // 頁面在載不到 JSON 時要能算稅，所以內建了一份備援。兩份各改一邊就會給出不同稅額，
  // 而使用者不會知道自己看到的是哪一份——這條測試就是為了讓分叉當場失敗。
  const params = await readJson("../../data/tax-params.json");
  const html = await readFile(fileURLToPath(new URL("../../market/index.html", import.meta.url)), "utf8");
  const block = html.slice(html.indexOf("const TAX_FALLBACK = {"), html.indexOf("let taxParams"));
  assert.ok(block, "找不到內建備援");

  // 資料自動換了年度、頁面的備援還是前一年：那是「備援舊了」，不是抄錯，不能因此擋住行情。
  // 同一年度才逐欄比對；下次改頁面時把 TAX_FALLBACK 換成新年度，比對就會恢復。
  const fallbackYear = Number((block.match(/rocYear:(\d+)/) || [])[1]);
  assert.ok(fallbackYear > 0 && fallbackYear <= params.rocYear, "備援的年度不可以比資料檔新");
  if (fallbackYear === params.rocYear) for (const band of params.brackets) {
    const upTo = band.upTo == null ? "null" : String(band.upTo);
    assert.ok(block.includes(`{upTo:${upTo}, rate:${band.rate}, quickDeduction:${band.quickDeduction}}`),
      `備援缺少級距 upTo=${upTo} rate=${band.rate} quickDeduction=${band.quickDeduction}`);
  }
  assert.ok(block.includes(`creditRate:${params.dividend.creditRate}`));
  assert.ok(block.includes(`creditCap:${params.dividend.creditCap}`));
  assert.ok(block.includes(`separateRate:${params.dividend.separateRate}`));
  assert.ok(block.includes(`singleStandardThreshold:${params.deductions.singleStandardThreshold}`));
});

test("the rate table is parsed by label and self-validated before it can overwrite", async () => {
  const { parseRateTables, validateBrackets, sameBrackets } = await import("../../scripts/update-tax-params.mjs");
  // 取自台北國稅局「適用稅率」頁的真實結構：年度標籤在表格前，表格是真的 <table>
  const table = (rows) => `<table><tbody>
    <tr><th>級距</th><th>綜合所得淨額</th><th>乘法</th><th>稅率</th><th>減法</th><th>累進差額</th><th>等於</th><th>全年應納稅額</th></tr>
    ${rows.map(([r, rate, qd], i) => `<tr><td>${i + 1}</td><td>${r}</td><td>×</td><td>${rate}</td><td>－</td><td>${qd}</td><td>=</td><td></td></tr>`).join("")}
  </tbody></table>`;
  const html = `<p>► 115年度累進稅率：</p>${table([
    ["0~610,000", "5%", "0"], ["610,001~1,380,000", "12%", "42,700"], ["1,380,001~2,770,000", "20%", "153,100"],
    ["2,770,001~5,190,000", "30%", "430,100"], ["5,190,001以上", "40%", "949,100"]])}
    <p>► 113至114年度累進稅率：</p>${table([
    ["0~590,000", "5%", "0"], ["590,001~1,330,000", "12%", "41,300"], ["1,330,001~2,660,000", "20%", "147,700"],
    ["2,660,001~4,980,000", "30%", "413,700"], ["4,980,001以上", "40%", "911,700"]])}`;

  const parsed = parseRateTables(html);
  assert.equal(parsed.length, 2);
  assert.deepEqual(parsed[0].years, [115]);
  assert.deepEqual(parsed[1].years, [113, 114], "「113至114年度」要展開成兩個年度");
  assert.deepEqual(parsed[0].brackets, [
    { upTo: 610000, rate: 0.05, quickDeduction: 0 },
    { upTo: 1380000, rate: 0.12, quickDeduction: 42700 },
    { upTo: 2770000, rate: 0.2, quickDeduction: 153100 },
    { upTo: 5190000, rate: 0.3, quickDeduction: 430100 },
    { upTo: null, rate: 0.4, quickDeduction: 949100 },
  ]);
  // 解析結果必須與版控中的值一致——不一致代表解析器或資料其一失準
  const stored = await readJson("../../data/tax-params.json");
  // 這份樣本是 115 年度的；資料檔換年度之後級距本來就會不同，再比就是把之後每一班都擋下來
  if (stored.rocYear === 115) {
    assert.ok(sameBrackets(parsed[0].brackets, stored.brackets), "解析值與 tax-params.json 必須相同");
  }

  // 沒有年度標籤的表格不得被誤收
  assert.equal(parseRateTables(table([["0~610,000", "5%", "0"]])).length, 0);
  assert.equal(parseRateTables("").length, 0);
});

test("validateBrackets is the only licence to auto-write tax rates", async () => {
  const { validateBrackets } = await import("../../scripts/update-tax-params.mjs");
  const good = [
    { upTo: 610000, rate: 0.05, quickDeduction: 0 },
    { upTo: 1380000, rate: 0.12, quickDeduction: 42700 },
    { upTo: 2770000, rate: 0.2, quickDeduction: 153100 },
    { upTo: 5190000, rate: 0.3, quickDeduction: 430100 },
    { upTo: null, rate: 0.4, quickDeduction: 949100 },
  ];
  assert.equal(validateBrackets(good).ok, true);

  // 累進差額抄錯一位 → 定義性檢查必須抓到。這是自動化最危險的失效模式：
  // 數字看起來很正常，但稅全錯。
  const off = good.map((b, i) => (i === 1 ? { ...b, quickDeduction: 42800 } : b));
  const bad = validateBrackets(off);
  assert.equal(bad.ok, false);
  assert.match(bad.reasons.join(""), /42700/, "要指出正確值是多少");

  // 其他失效型態
  assert.equal(validateBrackets(good.map((b, i) => (i === 0 ? { ...b, quickDeduction: 5 } : b))).ok, false, "首級距差額必須為 0");
  assert.equal(validateBrackets(good.map((b, i) => (i === 4 ? { ...b, upTo: 9999999 } : b))).ok, false, "最高級距不得有上限");
  assert.equal(validateBrackets(good.slice(0, 2).map((b, i) => (i === 1 ? { ...b, rate: 0.05 } : b))).ok, false, "稅率必須遞增");
  assert.equal(validateBrackets([]).ok, false);
  assert.equal(validateBrackets(null).ok, false);
});

test("tax params freshness is detected, never silently guessed", async () => {
  const { assessFreshness, incomeRocYear, latestAnnouncedYear } = await import("../../scripts/update-tax-params.mjs");

  // 民國所得年度：2026 年的所得屬 115 年度，116 年 5 月申報
  assert.equal(incomeRocYear(new Date("2026-07-30T00:00:00Z")), 115);
  assert.equal(incomeRocYear(new Date("2027-01-02T00:00:00Z")), 116);
  assert.equal(incomeRocYear("not-a-date"), null);

  // 只讀公告標題，不碰 PDF 附件
  assert.equal(latestAnnouncedYear("…公告115年度綜合所得稅及所得基本稅額相關…"), 115);
  assert.equal(latestAnnouncedYear("公告114年度綜合所得稅…公告116年度綜合所得稅…"), 116, "取最新的年度");
  assert.equal(latestAnnouncedYear("完全無關的內容"), null);

  const now = new Date("2026-07-30T00:00:00Z");
  assert.equal(assessFreshness({ rocYear: 115 }, now, 115).stale, false);
  // 所得年度已經走到下一年，參數還沒更新
  const rolled = assessFreshness({ rocYear: 115 }, new Date("2027-03-01T00:00:00Z"), 115);
  assert.equal(rolled.stale, true);
  assert.match(rolled.reasons.join(""), /116/);
  // 財政部已公告新年度
  const announced = assessFreshness({ rocYear: 115 }, new Date("2027-01-02T00:00:00Z"), 116);
  assert.equal(announced.stale, true);
  assert.match(announced.reasons.join(""), /已公告 116/);
  // 年底就會公告下一年度（116 年度在 2026-12-01 公告），那時 115 還是對的，不可以說它過期
  assert.equal(assessFreshness({ rocYear: 115, manualRocYear: 115 }, new Date("2026-12-23T00:00:00Z"), 116).stale, false);
  // 提前核對過的欄位不再催，還沒定案的要點名
  const ahead = { rocYear: 116, manualRocYear: 115, nextYear: { rocYear: 116, confirmed: ["deductions"], pending: ["nhi"] } };
  assert.match(assessFreshness(ahead, new Date("2027-01-02T00:00:00Z"), 116).reasons.join(""), /nhi 尚未核對 116/);
  ahead.nextYear.pending = [];
  assert.equal(assessFreshness(ahead, new Date("2027-01-02T00:00:00Z"), 116).stale, false);
  // 級距換了年度、人工欄位沒跟上，要講出來
  const manual = assessFreshness({ rocYear: 116, manualRocYear: 115 }, new Date("2027-01-02T00:00:00Z"), 116);
  assert.equal(manual.stale, true);
  assert.match(manual.reasons.join(""), /只核對到 115 年度/);
  // 缺欄位要當成過期，不可當作通過
  assert.equal(assessFreshness({}, now, 115).stale, true);
});

test("holdings parser is anchored on header labels, not CSS classes", async () => {
  const { parseHoldings, parseAsOf, isCashRow } = await import("../../scripts/fetch-etf-holdings.mjs");

  const table = (cls) => `<table id="Repeater1" class="datalist">
    <tr><th>股票名稱</th><th>持股(千股)</th><th>比例</th><th>增減</th></tr>
    <tr><td class="${cls}a">台積電</td><td class="${cls}b">525,977.00</td><td class="${cls}c">57.37</td><td class="${cls}d">-0.91%</td></tr>
    <tr><td class="${cls}a">聯發科</td><td class="${cls}b">60,000.00</td><td class="${cls}c">6.11</td><td class="${cls}d">+0.２%</td></tr>
  </table>`;

  const original = parseHoldings(table("col05"));
  assert.deepEqual(original, [{ name: "台積電", weight: 57.37 }, { name: "聯發科", weight: 6.11 }]);
  // 這是抗改版的核心價值：class 全部改名仍要解析成功
  assert.deepEqual(parseHoldings(table("brandNew")), original, "a CSS class rename must not break the parser");

  // 頁面把持股拆成左右兩張表，兩張都要收
  assert.equal(parseHoldings(table("col05") + table("col05")).length, 4);
  // 取前十大就停
  const many = `<table><tr><th>股票名稱</th><th>比例</th></tr>`
    + Array.from({ length: 30 }, (_, i) => `<tr><td>股${i}</td><td>${(30 - i) / 10}</td></tr>`).join("") + `</table>`;
  assert.equal(parseHoldings(many).length, 10);

  // 現金不是持股。實測 00991B 貝萊德A級公司債（資料日 2026/08/21）的頁面把
  // 「TWD CASH 0 -」列成 99.91% 的第一名，前十大因此合計 110.39%——不可能的數字，
  // 而且那 99.91% 會整包灌進產業集中度的「未分類」。
  const withCash = `<table><tr><th>股票名稱</th><th>比例</th></tr>`
    + `<tr><td>TWD CASH 0 -</td><td>99.91</td></tr>`
    + `<tr><td>MERCK CO INC 5.7 2055/9/15</td><td>1.32</td></tr>`
    + `<tr><td>現金及約當現金</td><td>3.5</td></tr>`
    + `<tr><td>銀行存款</td><td>2.1</td></tr></table>`;
  assert.deepEqual(parseHoldings(withCash), [{ name: "MERCK CO INC 5.7 2055/9/15", weight: 1.32 }],
    "現金列必須被排除，只留真正的持股");
  assert.equal(isCashRow("TWD CASH 0 -"), true);
  assert.equal(isCashRow("USD CASH"), true);
  // 抓緊不抓寬：放寬到 CASH\b 或附買回／國庫券會誤殺真持股，而誤殺是無聲的資料損失
  for (const keep of ["CASH AMERICA INTERNATIONAL 5.5 2030/1/1", "美國國庫券 2028/5/15", "附買回債券", "台積電"]) {
    assert.equal(isCashRow(keep), false, `${keep} 是真的持股，不可被當成現金排除`);
  }

  // 表頭不見了＝上游真的改版 → 回空陣列，讓呼叫端記為失敗並保留前次值
  assert.deepEqual(parseHoldings(`<table><tr><th>代號</th><th>數量</th></tr><tr><td>x</td><td>1</td></tr></table>`), []);
  assert.deepEqual(parseHoldings("<div>no table at all</div>"), []);

  // 資料日：頁面標示的持股日期，與抓取日不同（實測相差 11 天）
  assert.equal(parseAsOf('<div>資料日期：2026/07/17</div>'), "2026-07-17");
  assert.equal(parseAsOf('資料日期: 2026/7/1'), "2026-07-01", "single-digit month and day");
  assert.equal(parseAsOf("<div>no date here</div>"), null);
});

test("holdings scrape refuses to overwrite good data when upstream degrades", async () => {
  const { isDegraded, moneydjId, parseHoldings } = await import("../../scripts/fetch-etf-holdings.mjs");

  // 實測正常成功數 202/348（槓反與期貨型結構上沒有成分股頁），
  // 所以護欄必須比「相對前次」而非絕對成功率——否則上游小幅劣化偵測不到。
  assert.equal(isDegraded(202, 202), false, "a normal run must write");
  assert.equal(isDegraded(150, 202), false, "mild variance still writes");
  assert.equal(isDegraded(140, 202), true, "a 30% drop means upstream changed — keep the old file");
  assert.equal(isDegraded(0, 202), true, "total failure must never wipe the file");
  // 首次執行沒有比較基準，用絕對下限擋住近乎空的檔案
  assert.equal(isDegraded(202, 0), false);
  assert.equal(isDegraded(10, 0), true, "first run must not persist a near-empty result");

  assert.equal(moneydjId("0050", "twse"), "0050.TW");
  assert.equal(moneydjId("00679B", "tpex"), "00679B.TWO");
  assert.equal(moneydjId("../evil", "twse"), "", "only validated codes reach the URL");
  // 上游改版（class 名變動）時要回空陣列，讓呼叫端判定失敗並保留前次值
  assert.deepEqual(parseHoldings('<td class="colXX">台積電</td>'), []);
  assert.deepEqual(parseHoldings(""), []);
});

test("etf-holdings.json is well formed when present", async () => {
  let holdings;
  try {
    holdings = await readJson("../../data/etf-holdings.json");
  } catch {
    return; // 尚未執行過抓取工具時跳過
  }
  assert.match(holdings.updatedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.ok(holdings.source, "must attribute the scraped source");
  for (const [code, entry] of Object.entries(holdings.etfs || {})) {
    assert.match(code, /^00\d{2,4}[A-Z]?$/, `${code}: code shape`);
    assert.ok(Array.isArray(entry.topHoldings) && entry.topHoldings.length <= 10, `${code}: <= 10 holdings`);
    entry.topHoldings.forEach((h) => {
      assert.equal(typeof h.name, "string", `${code}: holding name`);
      assert.ok(isNum(h.weight) && h.weight > 0 && h.weight <= 100, `${code}: weight range`);
    });
    assert.match(entry.asOf || "", /^\d{4}-\d{2}-\d{2}$/, `${code}: asOf`);
  }
});

// ── 2026-11-12 全站資料審查補的三條 ───────────────────────────────────────

// 折溢價與這一列自己的收盤、淨值要說同一件事。MIS 快照與收盤不同日的時候，
// 這兩個數字會差很多：實測 2026-11-06 那班 006201 寫 +1.55%，那一列自己算是 +12.81%，
// 同一班 46 列差超過 0.5 個百分點；日期對齊的班次最多 1 列（MIS 最後成交價與收盤偶爾不同）。
test("ETF premium agrees with the row's own close and NAV", async () => {
  const feed = await readJson("../../data/etf-feed.json");
  const rows = feed.stocks.filter((row) => isNum(row.nav) && row.nav > 0 && isNum(row.discountPremium));
  // MIS 的淨值檔抓不到、又剛好換日時，引擎會照規則把淨值全部留空。那是正確的降級，
  // 不可以因此連行情一起擋掉；沒有回報抓取失敗卻少了淨值才是壞掉
  if (!(feed.errors || []).some((e) => e.source === "MIS all_etf.txt")) {
    assert.ok(rows.length >= 250, `只有 ${rows.length} 列有淨值與折溢價`);
  }
  const off = rows.filter((row) => Math.abs(row.discountPremium - (row.close - row.nav) / row.nav * 100) > 0.5);
  // 門檻原本是 5%：2026-12-17 整個凱基投信（17/360＝4.7%）是前一天的內容，剛好從底下溜過去、
  // 掛了大半天。引擎現在逐列擋（navMatchesClose），正常應為 0；留 3 列給「最後成交價不等於收盤」
  assert.ok(off.length <= 3,
    `${off.length}/${rows.length} 列的折溢價與自己的收盤／淨值對不起來（例：${off.slice(0, 5).map((r) => `${r.code} 寫 ${r.discountPremium}%、收盤 ${r.close}／淨值 ${r.nav}`).join("；")}）——淨值是不是別天的快照？`);
});

// feed 顯示的成分股不可以比 repo 裡自動抓到的那份舊。人工清單（etf-static.json）與自動抓取是
// 同一個來源，原本人工清單無條件優先，8 檔最常被看的 ETF 因此停在 2026-07-27。
test("the feed never shows holdings older than the scrape already in the repo", async () => {
  const feed = await readJson("../../data/etf-feed.json");
  const holdings = await readJson("../../data/etf-holdings.json");
  let compared = 0;
  for (const row of feed.stocks) {
    const scraped = holdings.etfs && holdings.etfs[row.code];
    if (!scraped || !Array.isArray(scraped.topHoldings) || !scraped.topHoldings.length || !scraped.asOf) continue;
    compared += 1;
    assert.ok(row.hasHoldingsData, `${row.code}: 抓得到成分股，feed 卻說沒有`);
    assert.ok(String(row.holdingsAsOf || "") >= scraped.asOf,
      `${row.code}: feed 的成分股是 ${row.holdingsAsOf}，etf-holdings.json 已經有 ${scraped.asOf} 的版本`);
  }
  assert.ok(compared >= 150, `只比對到 ${compared} 檔`);
});

// 官方除權息結果表確認過的期間裡，不該還有第三方的配息事件：有官方對應的早就被取代，
// 剩下的就是官方沒有的（實測 00915 多一筆 2026-08-18 的 0.32 元，殖利率 6.59% → 應為 5.59%）。
test("no third-party dividend survives inside the officially confirmed window", async () => {
  const history = await readJson("../../data/etf-div-history.json");
  const feed = await readJson("../../data/etf-feed.json");
  const official = history.official;
  if (!official) return; // 回補前的舊檔：沒有確認期間就沒有可檢查的
  const marketOf = new Map(feed.stocks.map((row) => [row.code, row.market]));
  for (const market of Object.keys(official)) {
    assert.ok(market === "twse" || market === "tpex", `official 只該有 twse/tpex，出現 ${market}`);
    const { from, to } = official[market];
    assert.match(from, /^\d{4}-\d{2}-\d{2}$/);
    assert.match(to, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(from <= to, `${market}: 確認期間 ${from}~${to} 倒過來了`);
    assert.ok(to <= new Date(Date.now() + 86400000).toISOString().slice(0, 10), `${market}: 確認到未來的 ${to}`);
  }
  const leftovers = [];
  for (const [code, entry] of Object.entries(history.stocks)) {
    const window = official[marketOf.get(code)];
    if (!window) continue;
    for (const [ex, event] of Object.entries(entry.events || {})) {
      if (event.src !== "yahoo" || ex < window.from || ex > window.to) continue;
      // 唯一的例外：官方有這一筆、但金額差一個乾淨的分割比例（官方印當時每單位的金額，
      // 第三方已換算到現在的單位）。那種事件留著換算後的金額，並把官方原始金額記在 officialDps。
      if (event.officialDps != null) {
        assert.ok(splitLikeRatio(event.officialDps, event.dps),
          `${code}@${ex}: officialDps ${event.officialDps} 對存檔 ${event.dps} 不是分割比例——那就該直接用官方值`);
        continue;
      }
      leftovers.push(`${code}@${ex}`);
    }
  }
  assert.deepEqual(leftovers, [], "確認期間內還留著第三方事件");
});

// ── ETF 分割：官方配息必須是「現在的單位」────────────────────────────────────
// 官方表印的是當時每單位的金額。定義性檢查：這筆除息之後有幾次分割，金額就要除以那些比例的乘積，
// 原始金額留在 officialDps。兩個方向都擋——該換算的沒換（殖利率放大成分割倍數），
// 與不該換的被換了（留著 officialDps 卻沒有分割解釋）。
test("official dividends are restated for every later split, and only for those", async () => {
  const history = await readJson("../../data/etf-div-history.json");
  // 上限用「明天」而不是這份 feed 的收盤日：上市收盤退回備援來源的那一班，收盤日會比前一班舊一天，
  // 拿它當上限會讓昨天合法記下的分割變成「還沒發生」、整份 feed 被擋在 commit 閘門外
  const notFuture = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  let restated = 0;
  for (const [code, entry] of Object.entries(history.stocks)) {
    const splits = entry.splits;
    if (splits !== undefined) {
      assert.ok(Array.isArray(splits) && splits.length, `${code}: splits 要嘛不存在，要嘛是非空陣列`);
      assert.ok(Object.keys(entry.events || {}).length, `${code}: 沒有配息紀錄的基金不記分割`);
      for (let i = 0; i < splits.length; i += 1) {
        const split = splits[i];
        assert.match(split.date, /^\d{4}-\d{2}-\d{2}$/, `${code}: 分割日期`);
        assert.ok(split.date <= notFuture, `${code}: ${split.date} 的分割還沒發生，不可以先換算`);
        assert.equal(cleanUnitRatio(split.ratio), split.ratio, `${code}: 分割比例 ${split.ratio} 不是整數比`);
        assert.ok(["TWTCAU", "etfSplitRslt", "etfRvsRslt"].includes(split.src), `${code}: 分割來源 ${split.src}`);
        if (i) assert.ok(splits[i - 1].date < split.date, `${code}: 分割要照日期排、不重複`);
      }
    }
    for (const [ex, event] of Object.entries(entry.events || {})) {
      const factor = splitFactorAfter(splits, ex);
      if (srcRank(event) >= 2) {
        if (factor !== 1) {
          assert.ok(event.officialDps > 0, `${code}@${ex}: 之後分割過（×${factor}），官方金額卻沒有換算`);
          assert.ok(sameDividendAmount(event.officialDps / factor, event.dps),
            `${code}@${ex}: ${event.officialDps} ÷ ${factor} 應為 ${event.officialDps / factor}，存的是 ${event.dps}`);
          restated += 1;
        } else {
          assert.equal(event.officialDps, undefined, `${code}@${ex}: 之後沒有分割，不該有換算過的痕跡`);
        }
      } else if (event.officialDps != null && factor !== 1) {
        // 第三方金額＋官方原值並存：有分割紀錄的話兩者必須差那個倍數
        assert.ok(sameDividendAmount(event.officialDps / factor, event.dps), `${code}@${ex}: 分割紀錄解釋不了 ${event.officialDps} 對 ${event.dps}`);
      }
    }
  }
  assert.ok(restated >= 0);
});

// 分割表確認到哪一天（逐市場）。價格斷點靠它解除，所以它不可以宣稱確認到還沒發生的日子。
test("the split tables' checked-through dates are well formed", async () => {
  const history = await readJson("../../data/etf-div-history.json");
  const checked = history.splitsChecked;
  // 上限同上一條：用「明天」，不用這份 feed 的收盤日（備援來源那一班會倒退一天）
  const notFuture = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  assert.ok(checked && typeof checked === "object", "etf-div-history.json 要有 splitsChecked");
  for (const market of Object.keys(checked)) {
    assert.ok(market === "twse" || market === "tpex", `splitsChecked 只該有 twse/tpex，出現 ${market}`);
    const { from, to } = checked[market];
    assert.match(from, /^\d{4}-\d{2}-\d{2}$/);
    assert.match(to, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(from <= to, `${market}: ${from}~${to} 倒過來了`);
    assert.ok(to <= notFuture, `${market}: 分割表確認到未來的 ${to}`);
  }
});

// 價格看得出單位變了、分割紀錄卻還沒到的基金，不發布由配息推得的數字，而且要讓畫面說得出來。
test("a fund whose unit basis is unconfirmed publishes no dividend figures", async () => {
  const history = await readJson("../../data/etf-div-history.json");
  const feed = await readJson("../../data/etf-feed.json");
  const byCode = new Map(feed.stocks.map((row) => [row.code, row]));
  const broken = Object.entries(history.stocks).filter(([, entry]) => entry.basisBreak);
  for (const [code, entry] of broken) {
    assert.match(entry.basisBreak, /^\d{4}-\d{2}-\d{2}$/);
    const row = byCode.get(code);
    if (!row) continue;
    for (const key of ["dps", "yield", "yieldEstimated", "payMonths", "dividendCv", "dividendSeries"]) {
      assert.equal(row[key], undefined, `${code}: 單位還沒對齊，不該發布 ${key}`);
    }
  }
  const flagged = (feed.errors || []).some((e) => e.source === "etf-split-unconfirmed");
  assert.equal(flagged, broken.some(([code]) => byCode.has(code)), "errors[] 與存檔裡的斷點要說同一件事");
});

// 2026-12-23：櫃買端點回 525，沿用的 858 檔上櫃股沒有日期可標，tradeDate 變成上市的那一天。
test("market-feed names the close date of both markets and is dated to the older one", async () => {
  const feed = await readJson("../../data/market-feed.json");
  assert.deepEqual(Object.keys(feed.marketDates || {}).sort(), ["tpex", "twse"], "marketDates 兩個市場都要有");
  assert.equal(feed.tradeDate, Object.values(feed.marketDates).sort()[0]);
});

// 同一次配息（去年與今年）不可以同時算進近 12 個月：年配會變兩倍、季配變五次。
test("no trailing-12-month yield counts the same dividend cycle twice", async () => {
  const feed = await readJson("../../data/etf-feed.json");
  const history = await readJson("../../data/etf-div-history.json");
  let checked = 0;
  for (const row of feed.stocks) {
    if (!Array.isArray(row.dps) || !row.dps.length) continue;
    const ex = Object.keys(history.stocks[row.code].events).filter((d) => d <= row.date).sort();   // 兩市場換日不同步時，上市列可能比 tradeDate 新一天
    const latest = Date.parse(ex[ex.length - 1]);
    const cycle = ex.filter((d) => (latest - Date.parse(d)) / 86400000 < SAME_CYCLE_DAYS);
    assert.ok(row.dps.length <= cycle.length, `${row.code}: 算了 ${row.dps.length} 次配息，最近一輪只有 ${cycle.length} 次`);
    if (row.yield != null) {
      const total = row.dps.reduce((sum, e) => sum + e.a, 0);
      assert.ok(Math.abs(row.yield - total / row.close * 100) < 0.02, `${row.code}: 殖利率 ${row.yield} 與配息合計 ${total}／收盤 ${row.close} 對不上`);
      checked += 1;
    }
  }
  assert.ok(checked > 100);
});
