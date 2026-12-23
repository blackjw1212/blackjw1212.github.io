import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

// 這一頁的主 script 必須是最後一個、且緊貼 </body>，否則這個正則抓不到，整批測試會失效。
// 靜態契約有同一條斷言把關。
async function loadPage() {
  const htmlPath = fileURLToPath(new URL("../../bait/index.html", import.meta.url));
  const html = await readFile(htmlPath, "utf8");
  const script = html.match(/<script>((?:(?!<\/script>)[\s\S])*)<\/script>\s*<\/body>/)?.[1];
  assert.ok(script, "bait 頁的行內 script 應該存在且緊貼 </body>");

  const store = new Map();
  const window = { __BAIT_SKIP_AUTO_INIT__: true };
  const context = vm.createContext({
    console,
    document: { getElementById: () => null, addEventListener() {}, createElement: () => ({}) },
    localStorage: {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => store.set(key, String(value)),
      removeItem: (key) => store.delete(key),
    },
    setTimeout,
    URL,
    window,
  });
  vm.runInContext(script, context, { filename: "bait/index.html" });
  return { app: context.window.BaitApp, html };
}

// vm.createContext 有自己的 realm：從腳本裡回來的陣列不是這支測試的 Array，
// deepEqual 會因為 prototype 不同而失敗。比對前一律先攤平。
const plain = (value) => JSON.parse(JSON.stringify(value));

const ITEM_A = {
  id: "a", name: "福壽紅餌", packWeightG: 1000, unitPrice: 200,
  flavorProfile: ["腥"], targetSpecies: ["福壽魚"], waterTypes: ["淡水"],
};
const ITEM_B = {
  id: "b", name: "誘粉",
  flavorProfile: ["香"], targetSpecies: [], waterTypes: [],
};
const byId = { a: ITEM_A, b: ITEM_B };

test("頁面公開的 helper 契約", async () => {
  const { app } = await loadPage();
  for (const name of [
    "labelOf", "stepOf", "todayISO", "formatAmount", "recipeParts",
    "sanitizeItem", "sanitizeRecipe", "sanitizeState", "emptyDraft",
    "exportPayload", "importPayload", "seed",
  ]) {
    assert.equal(typeof app.helpers[name], "function", `缺 helper: ${name}`);
  }
  assert.equal(typeof app.init, "function");
  assert.deepEqual(plain(app.helpers.PURPOSES).map((row) => row.id), ["MAIN_BAIT", "GROUNDBAIT"]);
  assert.equal(app.helpers.CATEGORIES, undefined, "分類不再掛在品項上");
  assert.deepEqual(plain(app.helpers.UNITS).map((row) => row.id), ["包", "杯", "克", "匙"]);
  assert.deepEqual(plain(app.helpers.WATER_TYPES), ["淡水", "海水"]);
  for (const name of ["SPECIES_NAMES", "watersOf", "speciesForWaters"]) {
    assert.ok(app.helpers[name], `缺 helper: ${name}`);
  }
});

// 這一頁刻意沒有試算。留著半套（有欄位沒資料）比沒有更糟：畫面會一路掛著
// 「換算不出重量」。釘住免得日後又被加回來。
test("沒有任何試算或審查的殘留", async () => {
  const { app, html } = await loadPage();
  for (const gone of [
    "costPerGram", "toGrams", "recipeRows", "blendProfile", "highCostAdditives",
    "checkFlow", "checkFlavor", "checkWaterRatio", "auditRecipe",
    "sinkScoreOf", "scoreToSinkingSpeed", "SINKING", "FLOW_RATES",
  ]) {
    assert.equal(app.helpers[gone], undefined, `${gone} 不該還在`);
  }
  assert.doesNotMatch(html, /expectedFlowRate|gramsPerCup|foggingRate|viscosity|recommendedWaterRatio|shrimpRatio|shrimpStatus/);
  // 加水量與熟成時間現場依狀況調整，寫進固定欄位只會記到一個不準的數字
  assert.doesNotMatch(html, /waterAmount|waterUnit|prepLeadTimeMinutes|熟成／放置（分鐘）/);
  assert.equal(plain(app.helpers.sanitizeRecipe({ title: "x", items: [], waterAmount: 3, prepLeadTimeMinutes: 5 }, null)).waterAmount, undefined);
  // 釣果欄位（評分／現場微調／中魚）已整組移除，結果紀錄靠備註
  assert.doesNotMatch(html, /data-rating|data-insitu|inSituAdjustments|data-caught|caughtTarget|中目標魚/);
  const stripped = plain(app.helpers.sanitizeRecipe({ title: "x", items: [], rating: 3, inSituAdjustments: "x", caughtTarget: true }, null));
  assert.equal(stripped.rating, undefined);
  assert.equal(stripped.caughtTarget, undefined);
  // 紀錄的水溫／氣溫／天氣欄位依使用者要求移除（2026-09-27）
  assert.doesNotMatch(html, /data-env|waterTempC|airTempC|tempOrNull/);
  assert.equal(plain(app.helpers.sanitizeRecipe({ title: "x", items: [], waterTempC: 26, weather: "晴" }, null)).waterTempC, undefined);
  const item = plain(app.helpers.sanitizeItem({
    name: "殘留測試", gramsPerCup: 250, category: "ADDITIVE",
    viscosity: 5, foggingRate: 1, sinkingSpeed: "FAST", recommendedWaterRatio: 0.5,
  }));
  assert.deepEqual(Object.keys(item).sort(), ["flavorProfile", "id", "imageUrl", "ingredients", "kind", "name", "notes", "packWeightG", "targetSpecies", "unitPrice", "waterTypes"]);
  // 舊的 category 是用途（已移到配方層），不可以借屍還魂成品項分類
  assert.equal(item.kind, "bait");
});

test("品項分類：餌料／添加劑，品項庫分兩區", async () => {
  const { app, html } = await loadPage();
  const h = app.helpers;
  assert.equal(plain(h.sanitizeItem({ name: "x" })).kind, "bait", "沒填是餌料");
  assert.equal(plain(h.sanitizeItem({ name: "x", kind: "additive" })).kind, "additive");
  assert.equal(plain(h.sanitizeItem({ name: "x", kind: "ADDITIVE" })).kind, "bait", "對不上就退回預設");
  // 預設資料裡的添加劑：若亞方舟最早那四樣、黑格用的甘胺酸與 L-丙胺酸、味王 味精，加上 2026-11-05 買的己二烯酸鉀與 L-纈胺酸
  const seed = plain(h.seed());
  const additives = seed.items.filter((i) => plain(h.sanitizeItem(i)).kind === "additive").map((i) => i.id).sort();
  assert.equal(additives.join(","), "item-alanine-noah,item-citric-noah,item-cysteine-noah,item-glycine-noah,item-ksorbate-noah,item-msg-vewong,item-sorbitol-noah,item-tryptophan-noah,item-valine-noah");
  // 舊裝置：那四樣是在分類欄位出現前補進去的，讀回來是餌料；開一次要更正成添加劑
  const FIRST_FOUR = ["item-citric-noah", "item-cysteine-noah", "item-sorbitol-noah", "item-tryptophan-noah"];
  const old = plain(h.sanitizeState(seed));
  for (const i of old.items) if (FIRST_FOUR.includes(i.id)) i.kind = "bait";
  old.appliedFixes = old.appliedFixes.filter((id) => !id.endsWith(":kind:1"));
  h.mergeSeed(old, seed);
  assert.equal(old.items.filter((i) => i.kind === "additive").length, 9);
  // 分類要撐過存檔再讀回
  assert.equal(plain(h.sanitizeState(old)).items.filter((i) => i.kind === "additive").length, 9);
  // 表單不給選分類（使用者要求移除）；品項庫用切換鈕一次顯示一類（左右並排太擠，使用者退回）
  assert.doesNotMatch(html, /id="itemKind"|name="itemKind"/);
  assert.match(html, /<div id="itemRows"><\/div>/);
  assert.match(html, /data-kind="' \+ kind\.id \+ '" aria-pressed="/);
  assert.doesNotMatch(html, /kind-cols/);
});

test("每個目標都要有棲息水域，而且只能是淡水或海水", async () => {
  const { app } = await loadPage();
  const species = plain(app.helpers.SPECIES);
  assert.ok(species.length >= 11, "清單太短了");
  for (const row of species) {
    assert.ok(row.name, "有一筆沒有名字");
    assert.ok(Array.isArray(row.waters) && row.waters.length, `${row.name} 沒有棲息水域`);
    for (const water of row.waters) {
      assert.ok(["淡水", "海水"].includes(water), `${row.name} 的水域「${water}」不在詞彙表裡`);
    }
  }
  assert.deepEqual(plain(app.helpers.SPECIES_NAMES), species.map((row) => row.name));
});

// 查證於 2026-09-04。這些是會被誤分的幾個，錯了會讓現場選不到或選到不可能的魚。
test("棲息水域的分類要對得上查到的資料", async () => {
  const { app } = await loadPage();
  const w = (name) => plain(app.helpers.watersOf(name));
  // 廣鹽性／河口：淡海皆有
  assert.deepEqual(w("福壽魚"), ["淡水", "海水"], "吳郭魚廣鹽性，淡水到 35–40ppt 海水都活");
  assert.deepEqual(w("黑鯛"), ["淡水", "海水"], "黑棘鯛廣鹽性，幼魚常在河口半淡鹹水域");
  assert.deepEqual(w("豆仔"), ["淡水", "海水"], "大鱗鮻棲息含河口與淡水");
  // 只在淡水
  for (const name of ["鯽魚", "鯉魚", "泰國蝦"]) {
    assert.deepEqual(w(name), ["淡水"], `${name} 只在淡水`);
  }
  // 只在海水：礁區魚不會在淡水出現
  for (const name of ["黑毛", "白毛", "臭肚", "竹莢魚", "石斑"]) {
    assert.deepEqual(w(name), ["海水"], `${name} 只在海水`);
  }
  assert.deepEqual(w("不存在的魚"), []);
});

test("選了水域之後，魚種清單只留那個水域釣得到的", async () => {
  const { app } = await loadPage();
  const names = (waters, chosen) => plain(app.helpers.speciesForWaters(waters, chosen)).map((row) => row.name);

  const fresh = names(["淡水"], []);
  assert.ok(fresh.includes("鯽魚") && fresh.includes("福壽魚"), "淡水應該有鯽魚與福壽魚");
  for (const name of ["黑毛", "白毛", "臭肚", "竹莢魚", "石斑"]) {
    assert.ok(!fresh.includes(name), `${name} 不該出現在淡水的選單裡`);
  }
  const sea = names(["海水"], []);
  assert.ok(sea.includes("黑毛") && sea.includes("黑鯛"));
  for (const name of ["鯽魚", "鯉魚", "泰國蝦"]) {
    assert.ok(!sea.includes(name), `${name} 不該出現在海水的選單裡`);
  }
  // 沒選水域就全給
  assert.equal(names([], []).length, plain(app.helpers.SPECIES).length);
  assert.equal(names(["淡水", "海水"], []).length, plain(app.helpers.SPECIES).length);
  // 已經勾起來的一律保留，否則它會從畫面消失卻還留在資料裡，連取消都取消不掉
  assert.ok(names(["淡水"], ["臭肚"]).includes("臭肚"), "已勾選的要留著才取消得掉");
});

test("份量照原樣顯示，不做任何換算", async () => {
  const { app } = await loadPage();
  assert.equal(app.helpers.formatAmount(2, "包"), "2 包");
  assert.equal(app.helpers.formatAmount(2.0, "包"), "2 包", "多餘的零要去掉");
  assert.equal(app.helpers.formatAmount(0.5, "杯"), "0.5 杯");
  assert.equal(app.helpers.formatAmount(200, "克"), "200 克");
  assert.equal(app.helpers.formatAmount(1, "亂填單位"), "1 包", "認不得的單位退回第一個");
  assert.equal(app.helpers.formatAmount("abc", "包"), "");
});

test("步進值：包／杯／匙是 0.5，克是 50", async () => {
  const { app } = await loadPage();
  assert.equal(app.helpers.stepOf("包"), 0.5);
  assert.equal(app.helpers.stepOf("杯"), 0.5);
  assert.equal(app.helpers.stepOf("匙"), 0.5);
  assert.equal(app.helpers.stepOf("克"), 50);
  assert.equal(app.helpers.stepOf("亂填"), 0.5);
});

test("重量與價格：沒填是 null，不用 0 頂替", async () => {
  const { app } = await loadPage();
  const filled = plain(app.helpers.sanitizeItem({ name: "有填", packWeightG: "1000", unitPrice: "200" }));
  assert.equal(filled.packWeightG, 1000);
  assert.equal(filled.unitPrice, 200);
  // 0 元跟「還沒填」在畫面上是兩件事，兩者都收斂成 null 由畫面說「未填」
  for (const raw of [{}, { packWeightG: "", unitPrice: "" }, { packWeightG: 0, unitPrice: 0 }, { packWeightG: -5, unitPrice: "abc" }]) {
    const item = plain(app.helpers.sanitizeItem(Object.assign({ name: "沒填" }, raw)));
    assert.equal(item.packWeightG, null, JSON.stringify(raw));
    assert.equal(item.unitPrice, null, JSON.stringify(raw));
  }
});

test("用途掛在配方上而不是品項上", async () => {
  const { app } = await loadPage();
  assert.deepEqual(plain(app.helpers.PURPOSES).map((row) => row.label), ["主餌", "A撒（Esa）"]);
  assert.equal(plain(app.helpers.sanitizeRecipe({ title: "x", purpose: "GROUNDBAIT", items: [] }, null)).purpose, "GROUNDBAIT");
  assert.equal(plain(app.helpers.sanitizeRecipe({ title: "x", purpose: "亂填", items: [] }, null)).purpose, "MAIN_BAIT", "認不得的用途退回主餌");
  assert.equal(plain(app.helpers.sanitizeItem({ name: "品項", purpose: "MAIN_BAIT" })).purpose, undefined);
});

test("配方組成攤平；指向已刪除品項的列進 missing 而不是安靜消失", async () => {
  const { app } = await loadPage();
  const parts = plain(app.helpers.recipeParts({
    items: [
      { itemId: "a", amount: 2, unit: "包" },
      { itemId: "ghost", amount: 1, unit: "包" },
      { itemId: "b", amount: 200, unit: "克" },
    ],
  }, byId));
  assert.deepEqual(parts.rows.map((row) => row.text), ["福壽紅餌 2 包", "誘粉 200 克"]);
  assert.deepEqual(parts.missing, ["ghost"]);
  // 紀錄那頁要顯示整包重量、價格與品項備註，所以攤平時就得帶出來
  assert.equal(parts.rows[0].packWeightG, 1000);
  assert.equal(parts.rows[0].unitPrice, 200);
  assert.equal(parts.rows[1].packWeightG, null, "沒填的維持 null，畫面才說得出「未填」");
  assert.ok("notes" in parts.rows[0]);
  const empty = plain(app.helpers.recipeParts(null, byId));
  assert.deepEqual(empty.rows, []);
  assert.deepEqual(empty.missing, []);
});

test("sanitizeItem：名稱必填，列舉值對不上就退回預設，圖片只收 data:image/", async () => {
  const { app } = await loadPage();
  assert.equal(app.helpers.sanitizeItem({ name: "   " }), null);
  assert.equal(app.helpers.sanitizeItem(null), null);

  const item = plain(app.helpers.sanitizeItem({
    id: "x", name: " 新料 ",
    flavorProfile: ["腥", "腥", "不存在的味型"],
    targetSpecies: ["福壽魚", "外星魚"],
    waterTypes: "不是陣列",
    imageUrl: "javascript:alert(1)",
  }));
  assert.equal(item.name, "新料");
  assert.deepEqual(item.flavorProfile, ["腥"]);
  assert.deepEqual(item.targetSpecies, ["福壽魚"]);
  assert.deepEqual(item.waterTypes, []);
  assert.equal(item.imageUrl, "");
  assert.equal(plain(app.helpers.sanitizeItem({ name: "有圖", imageUrl: "data:image/webp;base64,AAA" })).imageUrl, "data:image/webp;base64,AAA");
});

test("sanitizeRecipe：丟掉指向不存在品項的列與非正數用量", async () => {
  const { app } = await loadPage();
  const recipe = plain(app.helpers.sanitizeRecipe({
    title: "  ", createdAt: "壞日期",
    targetWaterTypes: ["淡水", "亂填"],
    items: [
      { itemId: "a", amount: 2, unit: "包" },
      { itemId: "ghost", amount: 1, unit: "包" },
      { itemId: "b", amount: 0, unit: "克" },
      { itemId: "b", amount: 200, unit: "亂填" },
    ],
  }, { a: true, b: true }));
  assert.equal(recipe.title, "未命名配方");
  assert.match(recipe.createdAt, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(recipe.targetWaterTypes, ["淡水"]);
  assert.deepEqual(recipe.items.map((row) => row.itemId), ["a", "b"]);
  assert.equal(recipe.items[1].unit, "包", "認不得的單位退回第一個");
});

test("sanitizeState：品項去重、配方跟著已知品項收斂", async () => {
  const { app } = await loadPage();
  const state = plain(app.helpers.sanitizeState({
    items: [ITEM_A, ITEM_A, { name: "" }],
    recipes: [{ title: "留下", items: [{ itemId: "a", amount: 1, unit: "包" }, { itemId: "b", amount: 1, unit: "包" }] }],
    draft: { items: [{ itemId: "b", amount: 1, unit: "包" }] },
  }));
  assert.equal(state.items.length, 1);
  assert.equal(state.recipes.length, 1);
  assert.deepEqual(state.recipes[0].items.map((row) => row.itemId), ["a"], "b 不在品項庫裡就不該留下");
  assert.deepEqual(state.draft.items, []);
  assert.equal(state.version, 7);
  assert.equal(app.helpers.sanitizeState(null), null);
});

test("匯出／匯入：不是本頁的檔案一律拒絕，並說得出理由", async () => {
  const { app } = await loadPage();
  const state = app.helpers.sanitizeState({
    items: [ITEM_A, ITEM_B],
    recipes: [{ title: "測試", items: [{ itemId: "a", amount: 2, unit: "包" }] }],
  });
  const payload = plain(app.helpers.exportPayload(state));
  assert.equal(payload.kind, "bjkw-bait");
  assert.equal(payload.version, 7);

  const roundTrip = app.helpers.importPayload(JSON.stringify(payload));
  assert.equal(roundTrip.ok, true);
  assert.equal(roundTrip.state.items.length, 2);
  assert.equal(roundTrip.state.recipes.length, 1);

  assert.match(app.helpers.importPayload("{ 壞掉的 json").reason, /JSON/);
  assert.match(app.helpers.importPayload(JSON.stringify({ items: [] })).reason, /kind/);
  // 舊版的匯出檔要收得下——拒收只會讓使用者手上那份備份變成廢紙
  const oldVersion = app.helpers.importPayload(JSON.stringify({ kind: "bjkw-bait", version: 6, items: [], recipes: [] }));
  assert.equal(oldVersion.ok, true);
});

// 預設資料走跟匯入完全同一條 sanitizeState，所以它不是特權資料。這條同時擋住
// 「種子寫了一個不存在的魚種／單位」這種只會在畫面上安靜消失的錯。
test("內建的預設資料經得起 sanitize，沒有一項被丟掉", async () => {
  const { app } = await loadPage();
  const seed = plain(app.helpers.seed());
  assert.ok(seed, "應該有內建預設資料");
  const state = plain(app.helpers.sanitizeState(seed));

  assert.equal(state.items.length, seed.items.length, "有品項在 sanitize 時被丟掉");
  assert.equal(state.recipes.length, seed.recipes.length, "有配方在 sanitize 時被丟掉");
  for (let i = 0; i < seed.recipes.length; i += 1) {
    assert.equal(state.recipes[i].items.length, seed.recipes[i].items.length,
      `配方「${seed.recipes[i].title}」有組成列被丟掉，多半是 itemId 對不上`);
    assert.deepEqual(state.recipes[i].targetSpecies, seed.recipes[i].targetSpecies,
      `配方「${seed.recipes[i].title}」的魚種被 pickList 丟掉`);
  }
  // 每張圖都必須是 data: URI——這一頁不得出現外部網址，靜態契約也釘著同一件事
  for (const item of state.items) {
    if (item.imageUrl) assert.match(item.imageUrl, /^data:image\//);
  }
  assert.ok(state.items.some((item) => item.imageUrl), "預設資料應該帶著商品縮圖");
  // 重量放 packWeightG，不要放進名稱：卡片下面那行已經寫了整包幾克，名稱再寫一次
  // 是重複，而且換包裝規格時兩處會對不上。
  for (const item of state.items) {
    assert.doesNotMatch(item.name, /\d+\s*(?:kg|KG|g|G)/, `「${item.name}」的名稱裡有重量`);
  }
  for (const recipe of state.recipes) {
    assert.ok(["MAIN_BAIT", "GROUNDBAIT"].includes(recipe.purpose), `配方「${recipe.title}」的用途不對`);
  }
});

// 之前三種失敗都印同一句「照片太多」。最常見的那種（整個網域被站上其他頁吃滿）
// 根本不是照片的問題，照著訊息刪圖也不會好。
test("存檔失敗要說得出真正的原因", async () => {
  const { html } = await loadPage();
  assert.match(html, /function saveError\(/, "應該有一個把失敗原因翻成人話的函式");
  for (const reason of ["no-storage", "serialize", "too-big", "quota"]) {
    assert.ok(html.includes(`"${reason}"`), `save 應該分辨得出 ${reason}`);
  }
  assert.doesNotMatch(html, /存不進瀏覽器：資料量超過上限（多半是照片太多）/, "那句話對三種失敗都印，是錯的");
  assert.match(html, /那個空間是整個網域共用的/, "quota 要講網域共用，不要怪照片");
});

test("預設資料補上包裝重量之後，要有辦法送到已經存過的人手上", async () => {
  const { app, html } = await loadPage();
  // 種子只在第一次開啟時帶入，所以改了種子對已存過的人不生效——那顆按鈕是唯一出口
  assert.match(html, /id="reseed"/);
  const seed = plain(app.helpers.seed());
  const withWeight = seed.items.filter((item) => item.packWeightG !== null);
  assert.ok(withWeight.length >= 6, `預設資料應該帶著包裝重量，目前只有 ${withWeight.length} 筆`);
  for (const item of withWeight) {
    assert.ok(item.packWeightG > 0, `${item.name} 的重量應該是正數`);
  }
});

// 桌機一列只放一項會浪費一大半橫向空間；備註被 textarea 截在框裡則是看不到內容。
test("紀錄的組成在寬螢幕要能一列放多項，備註要完整顯示", async () => {
  const { html } = await loadPage();
  assert.match(html, /\.log-parts\{[^}]*grid-template-columns:repeat\(auto-fill,minmax\(260px,1fr\)\)/,
    "組成清單要用 auto-fill 決定欄數，不是固定單欄");
  assert.match(html, /function autoGrow\(/, "配方備註要撐到 scrollHeight，不要留在固定高度捲動");
  // 開餌那頁的備註也一樣，不能只有紀錄那邊會撐
  assert.match(html, /\$\("recipeNotes"\)\.addEventListener\("input"/, "開餌的備註要跟著輸入撐高");
  assert.match(html, /autoGrow\(\$\("recipeNotes"\)\)/, "開餌的備註在載入既有內容時就要撐開");
  // 撐高到上限為止；超過上限在框內捲（2026-10-07，見「備註框有高度上限」那條）
  assert.match(html, /\.log-body textarea\{max-height:10em;overflow-y:auto/, "超過上限的部分要捲得到");
  assert.match(html, /row-spec/, "組成列要顯示整包重量與價格");
  assert.match(html, /每 100g \$/, "組成列要顯示每 100 克單價");
  // 總重、總價、每 100g 三個數字併在卡片右上與標題同列，不另起一行
  assert.match(html, /function costSummary\(/);
  assert.match(html, /lc-main/, "總價是右上那組的主角");
  assert.match(html, /lc-sub/, "總重與每 100g 是註腳");
  assert.doesNotMatch(html, /mix-total/, "不該再有獨立的合計列");
  assert.match(html, /cost-note/, "少算了哪幾列要說出來");
  // 品項備註不再印在組成列上（列高被撐爆過），改進彈出卡
  assert.match(html, /id="sheetNote"/, "品項備註要在彈出卡裡");
});

test("每 100 克單價：兩欄都填了才算得出來", async () => {
  const { app } = await loadPage();
  const per = (item) => app.helpers.pricePer100g(item);
  assert.equal(per({ unitPrice: 35, packWeightG: 188 }).toFixed(2), "18.62");
  assert.equal(per({ unitPrice: 150, packWeightG: 1800 }).toFixed(2), "8.33");
  assert.equal(per({ unitPrice: 30, packWeightG: 20 }), 150);
  // 缺一邊就回 null，不要用 0 頂替——那會讓總價看起來很便宜
  assert.equal(per({ unitPrice: 35, packWeightG: null }), null);
  assert.equal(per({ unitPrice: null, packWeightG: 188 }), null);
  assert.equal(per({ unitPrice: 0, packWeightG: 188 }), null);
  assert.equal(per(null), null);
});

test("用量換克：只有克與包算得出來，杯與匙不猜", async () => {
  const { app } = await loadPage();
  const item = { packWeightG: 188 };
  assert.equal(app.helpers.usedGrams({ unit: "克", amount: 200 }, item), 200);
  assert.equal(app.helpers.usedGrams({ unit: "包", amount: 2 }, item), 376);
  assert.equal(app.helpers.usedGrams({ unit: "包", amount: 2 }, { packWeightG: null }), null, "沒有包裝重量就換不了");
  assert.equal(app.helpers.usedGrams({ unit: "杯", amount: 1 }, item), null, "同一個量杯裝不同料差很多");
  assert.equal(app.helpers.usedGrams({ unit: "匙", amount: 1 }, item), null);
  assert.equal(app.helpers.usedGrams({ unit: "克", amount: 0 }, item), null);
});

// 把算不出來的當 0 加進去，會得到一個偏低而看起來完整的總價——那比不算更糟。
test("配方總價只加算得出來的，並逐列說明少算了什麼", async () => {
  const { app } = await loadPage();
  const items = {
    a: { id: "a", name: "紅餌", packWeightG: 188, unitPrice: 35 },
    b: { id: "b", name: "魔粒", packWeightG: 1800, unitPrice: 150 },
    c: { id: "c", name: "小麥蛋白", packWeightG: null, unitPrice: null },
  };
  const cost = plain(app.helpers.recipeCost({
    items: [
      { itemId: "a", amount: 2, unit: "包" },   // 376 g × 35/188 = 70
      { itemId: "b", amount: 900, unit: "克" }, // 900 g × 150/1800 = 75
      { itemId: "c", amount: 200, unit: "克" }, // 沒價格
      { itemId: "a", amount: 1, unit: "杯" },   // 杯換不成克
      { itemId: "ghost", amount: 1, unit: "包" },
    ],
  }, items));
  assert.ok(Math.abs(cost.total - 145) < 1e-9, `總價應該是 145，得到 ${cost.total}`);
  assert.equal(cost.counted, 2);
  assert.deepEqual(cost.unknown.map((row) => row.reason),
    ["缺價格或包裝重量", "「杯」換不成克", "品項已刪除"]);

  // 一列都算不出來時回 null 而不是 0
  const none = plain(app.helpers.recipeCost({ items: [{ itemId: "c", amount: 1, unit: "克" }] }, items));
  assert.equal(none.total, null);
  assert.equal(plain(app.helpers.recipeCost({ items: [] }, items)).total, null);
});

// 整鍋的每 100 克成本用「算得出價格的重量」當分母。拿總重去除會被那些有重量
// 卻沒價格的料稀釋，得到一個偏低而看起來合理的單價。
test("整鍋總重與每 100 克成本：分母是算得出價格的那幾列，不是總重", async () => {
  const { app } = await loadPage();
  const items = {
    a: { id: "a", name: "紅餌", packWeightG: 188, unitPrice: 35 },
    b: { id: "b", name: "魔粒", packWeightG: 1800, unitPrice: 150 },
    c: { id: "c", name: "小麥蛋白", packWeightG: null, unitPrice: null },
  };
  // a 2 包 = 376 g / $70；b 900 克 = 900 g / $75；c 200 克有重量但沒價格
  const cost = plain(app.helpers.recipeCost({
    items: [
      { itemId: "a", amount: 2, unit: "包" },
      { itemId: "b", amount: 900, unit: "克" },
      { itemId: "c", amount: 200, unit: "克" },
    ],
  }, items));
  assert.equal(cost.totalGrams, 1476, "總重要含沒價格的那 200 g");
  assert.equal(cost.pricedGrams, 1276, "有價格的只有 376 + 900");
  assert.ok(Math.abs(cost.total - 145) < 1e-9);
  // 145 / 1276 * 100 = 11.36；若誤用總重 1476 會變 9.82
  assert.ok(Math.abs(cost.per100 - 145 / 1276 * 100) < 1e-9, `per100 得到 ${cost.per100}`);
  assert.ok(cost.per100 > 145 / cost.totalGrams * 100, "分母用總重會低報");

  // c 沒有價格，所以它是 unknown，但重量仍然算進 totalGrams
  assert.deepEqual(cost.unknown.map((row) => row.name), ["小麥蛋白"]);
});

test("一列都換不成克時，總重與每 100g 都是 null 而不是 0", async () => {
  const { app } = await loadPage();
  const items = { a: { id: "a", name: "紅餌", packWeightG: 188, unitPrice: 35 } };
  const cost = plain(app.helpers.recipeCost({
    items: [{ itemId: "a", amount: 1, unit: "杯" }, { itemId: "a", amount: 2, unit: "匙" }],
  }, items));
  assert.equal(cost.totalGrams, null);
  assert.equal(cost.pricedGrams, null);
  assert.equal(cost.total, null);
  assert.equal(cost.per100, null);
  assert.deepEqual(cost.unknown.map((row) => row.reason), ["「杯」換不成克", "「匙」換不成克"]);
});

// 種子裡的主餌是驗收基準：魔粒 100 g＋主餌 100 g（2026-10-08 起；整包版 3001 g 那一代靠 SEED_FIXES 換過來）。
// 主餌 100 g 是整包版去掉魔粒的 1201 g 等比例縮小：紅餌 31、赤尾青 6、南極蝦粉末 6、狂電 2 號 38、鳳梨香粉 2、小麥蛋白 17
test("預設配方的總重與成本要算得出來且全部有價格", async () => {
  const { app } = await loadPage();
  const seed = plain(app.helpers.seed());
  const byId = {};
  for (const item of seed.items) byId[item.id] = item;
  const main = seed.recipes.find((row) => row.id === "recipe-main-allpowder");
  assert.ok(main, "應該有「主餌 全乾粉版」");
  const cost = plain(app.helpers.recipeCost(main, byId));
  assert.equal(cost.totalGrams, 200);
  const expected = 31 * 34 / 188 + 6 * 30 / 70 + 6 * 34 / 150 + 38 * 50 / 460 + 100 * 150 / 1800 + 2 * 30 / 20 + 17 * 195 / 1000;
  assert.ok(Math.abs(cost.total - expected) < 1e-9, `總價得到 ${cost.total}`);
  assert.equal(cost.pricedGrams, cost.totalGrams, "每一項都要有價格，否則每 100g 的分母會小於總重");
  assert.equal(main.items.find((row) => row.itemId === "item-molih-sp").amount, 100, "魔粒 100 g");
  assert.equal(main.items.filter((row) => row.itemId !== "item-molih-sp").reduce((n, row) => n + row.amount, 0), 100, "主餌 100 g");
  // 跟添加劑頁第二段的基準一致
  const bite = plain(app.helpers.ADDITIVES).find((p) => p.species === "福壽魚").stages.find((st) => st.id === "bite");
  assert.equal(bite.baseGrams, cost.totalGrams);
  assert.deepEqual(cost.unknown, []);
  // 每一份預設配方都必須算得出完整成本——種子帶進來的東西不該一開就掛警示
  for (const recipe of seed.recipes) {
    const each = plain(app.helpers.recipeCost(recipe, byId));
    assert.deepEqual(each.unknown, [], `「${recipe.title}」有算不出來的列`);
  }
});

// localStorage 每個網域硬上限 5MB，而那 5MB 是站上所有頁共用的。實測這一頁只有
// 63 KB 也寫不進去，因為別頁已經把配額吃滿——所以主存放不能是 localStorage。
test("主存放是 IndexedDB，localStorage 只當備援", async () => {
  const { html } = await loadPage();
  assert.match(html, /window\.indexedDB/, "要用 IndexedDB");
  assert.match(html, /function saveToLocalStorage\(/, "IndexedDB 不可用時要有備援");
  // 舊版存在 localStorage 的資料要搬過去，並把原本那份刪掉還空間給網域
  assert.match(html, /store\.removeItem\(STORE_KEY\)/, "搬完要把舊的 localStorage 那份刪掉");
  // 開不起來時要當成沒有而不是卡住，否則整頁不會初始化
  assert.match(html, /request\.onerror = function \(\) \{ done\(null\); \}/, "IndexedDB 開失敗要放行");
  assert.match(html, /request\.onblocked/, "onblocked 也要放行");
  // 實測過：別的分頁還開著連線、或有 deleteDatabase 卡在佇列裡時，open 會三個回呼
  // 都不觸發就無限排隊——load() 永遠不 resolve，畫面一片空白且主控台沒有訊息。
  assert.match(html, /var DB_OPEN_TIMEOUT_MS = \d+;/, "open 一定要有逾時");
  assert.match(html, /setTimeout\(function \(\) \{ done\(null\); \}, DB_OPEN_TIMEOUT_MS\)/, "逾時要退回沒有 IndexedDB");
});

test("開餌列要看得到包裝重量與換算後的克數", async () => {
  const { html } = await loadPage();
  assert.match(html, /row-conv/, "開餌列要顯示換算後的克數");
  // 決定加幾包時要看得到這包多重、單價多少，否則只能憑印象
  assert.equal((html.match(/整包 " \+ (?:item|part)\.packWeightG/g) || []).length, 3,
    "開餌列、紀錄列、彈出卡三處都要顯示整包重量");
});

// 使用者實際回報的問題：加了新品項就得按「重新載入預設資料」，而那會把自己存的
// 配方一起洗掉——「拿到新資料」與「留住自己的東西」變成二選一。
test("補齊預設資料只補缺的、只填空的，不動使用者的東西", async () => {
  const { app } = await loadPage();
  const seed = plain(app.helpers.seed());
  const first = seed.items[0];

  const target = plain(app.helpers.sanitizeState({
    items: [
      // 同一個預設 id，但使用者把價格改過、名稱也改過
      Object.assign({}, first, { name: "我改過的名字", unitPrice: 999, packWeightG: null, notes: "" }),
      { id: "mine-1", name: "我自己建的料", packWeightG: 500, unitPrice: 20 },
    ],
    recipes: [{ id: "mine-r", title: "我自己的配方", items: [{ itemId: "mine-1", amount: 1, unit: "包" }] }],
  }));

  const report = plain(app.helpers.mergeSeed(target, seed));

  // 使用者自己的東西原封不動
  const mine = target.items.find((row) => row.id === "mine-1");
  assert.equal(mine.name, "我自己建的料");
  assert.equal(target.recipes.some((row) => row.id === "mine-r"), true, "使用者的配方不能被洗掉");

  // 改過的值不覆蓋，空的才補
  const touched = target.items.find((row) => row.id === first.id);
  assert.equal(touched.name, "我改過的名字", "填過的欄位不准覆蓋");
  assert.equal(touched.unitPrice, 999, "填過的價格不准覆蓋");
  assert.equal(touched.packWeightG, first.packWeightG, "空的欄位要補上");
  assert.equal(touched.notes, first.notes, "空的備註要補上");

  // 其餘預設品項與配方都補進來
  assert.equal(report.addedItems.length, seed.items.length - 1);
  assert.equal(report.addedRecipes.length, seed.recipes.length);
  assert.ok(report.filledItems.includes("我改過的名字"));

  // 再跑一次應該完全沒有動作——自動補齊每次開啟都會跑，不能每次都改東西
  const again = plain(app.helpers.mergeSeed(target, seed));
  assert.deepEqual(again, { addedItems: [], addedRecipes: [], filledItems: [], fixedItems: [], fixedRecipes: [] });
});

// 使用者回報：刪掉預設配方之後按「補齊預設資料」，它們又回來了。
// 原因是那顆按鈕會先清掉 dismissedSeedIds（我當初的設計是「按這顆就是把預設的
// 都給我」）——結果就是刪不掉。刪除是使用者的決定，補齊不該推翻它。
test("補齊按鈕不會清掉刪除紀錄，刪掉的預設項按了也不會復活", async () => {
  const { html } = await loadPage();
  const handler = html.slice(html.indexOf('$("reseed").addEventListener'), html.indexOf('$("undoImport").addEventListener'));
  assert.doesNotMatch(handler, /dismissedSeedIds\s*=\s*\[\]/, "補齊按鈕不該清空刪除紀錄");
  // 快照仍然要含它，按「復原」才還原得回去
  assert.match(handler, /dismissedSeedIds: state\.dismissedSeedIds/);
});

test("刪掉的預設項不會被自動補齊復活", async () => {
  const { app } = await loadPage();
  const seed = plain(app.helpers.seed());
  const dropped = seed.items[0].id;

  const target = plain(app.helpers.sanitizeState({
    items: seed.items.filter((row) => row.id !== dropped),
    recipes: [],
    dismissedSeedIds: [dropped],
  }));
  assert.deepEqual(target.dismissedSeedIds, [dropped], "刪過的預設 id 要留在狀態裡");

  app.helpers.mergeSeed(target, seed);
  assert.equal(target.items.some((row) => row.id === dropped), false, "刪掉的預設項不該復活");

  // 配方也一樣——使用者回報的就是配方被找回來
  const droppedRecipe = seed.recipes[0].id;
  const withRecipeDropped = plain(app.helpers.sanitizeState({
    items: seed.items,
    recipes: seed.recipes.filter((row) => row.id !== droppedRecipe),
    dismissedSeedIds: [droppedRecipe],
  }));
  app.helpers.mergeSeed(withRecipeDropped, seed);
  assert.equal(withRecipeDropped.recipes.some((row) => row.id === droppedRecipe), false, "刪掉的預設配方不該復活");

  // 不是預設 id 的不留，免得這份清單無限長大
  const noise = plain(app.helpers.sanitizeState({ items: [], recipes: [], dismissedSeedIds: ["mine-1", dropped] }));
  assert.deepEqual(noise.dismissedSeedIds, [dropped]);
});

// 之前 DB_KEY 是 "v" + STATE_VERSION，於是每次 schema 一改，舊資料就變成沒人讀得到
// 的孤兒——使用者的感受就是「一改版東西就不見了」。
test("儲存鍵固定，舊的版本鍵要能回溯", async () => {
  const { html } = await loadPage();
  assert.match(html, /var DB_KEY = "state";/, "儲存鍵不該把版本號寫進去");
  assert.match(html, /var LEGACY_DB_KEYS = \["v7"/, "要能回頭撈舊的版本鍵");
  assert.match(html, /function idbDelete\(/, "搬過來之後要把舊鍵刪掉");
});

test("匯入放寬到同版或更舊，比本頁新的才拒絕", async () => {
  const { app } = await loadPage();
  const payload = plain(app.helpers.exportPayload(app.helpers.sanitizeState({ items: [ITEM_A], recipes: [] })));
  // 舊版備份不能變廢紙
  for (const version of [1, 2, 3, 6, payload.version]) {
    const result = app.helpers.importPayload(JSON.stringify(Object.assign({}, payload, { version })));
    assert.equal(result.ok, true, `version ${version} 應該收得下`);
  }
  const newer = app.helpers.importPayload(JSON.stringify(Object.assign({}, payload, { version: payload.version + 1 })));
  assert.equal(newer.ok, false, "比本頁新的要拒絕，收下來會安靜地丟掉看不懂的欄位");
  assert.match(newer.reason, /比本頁的/);
  assert.equal(app.helpers.importPayload(JSON.stringify({ kind: "bjkw-bait" })).ok, false);
});

// 成分表照包裝抄，跟備註分開；既有品項的成分表一律是空的，所以自動補齊會把它填上——
// 這是讓已存過的人拿到成分表的唯一管道（notes 已經有字，不會被動到）。
test("成分表：獨立欄位，上限 300，空的會被預設資料補上", async () => {
  const { app, html } = await loadPage();
  assert.equal(plain(app.helpers.sanitizeItem({ name: "x" })).ingredients, "", "沒填是空字串");
  assert.equal(plain(app.helpers.sanitizeItem({ name: "x", ingredients: "a".repeat(400) })).ingredients.length, 300);
  assert.match(html, /id="itemIngredients"/, "表單要有成分表欄位");
  // 品項層的 prose 不印在紀錄列與品項卡上——列高被文字撐爆過。完整內容走彈出卡。
  assert.match(html, /id="sheetIngr"/, "成分要在彈出卡裡");
  assert.match(html, /function openSheet\(/);
  assert.doesNotMatch(html, /class="ingr"|row-note|data-toggle|bindToggles/, "原地展開那套不該殘留");
  // backdrop 是 flex，帶 class 的 display 會蓋掉 hidden 屬性——/sky/ 踩過
  assert.match(html, /\[hidden\]\{display:none !important\}/);
  // 讓人知道能點：紀錄列右緣 ›、品項卡右上角小 i。用字元不用 SVG（xmlns 帶 http:// 會撞契約）
  assert.match(html, /\.log-parts \.row::after\{content:"\\203A"/);
  assert.match(html, /\.item-card \.shot-wrap::after\{content:"i"/);
  assert.doesNotMatch(html, /\\2139/, "那顆 teal 的 ⓘ 已經被退貨，不該再出現");

  const seed = plain(app.helpers.seed());
  const red = seed.items.find((row) => row.id === "item-fushou-red");
  const kd2 = seed.items.find((row) => row.id === "item-kuangdian-2");
  assert.match(red.ingredients, /南極蝦粉末/, "紅餌成分表要照包裝");
  assert.match(red.ingredients, /香虎/, "紅餌內容物含香虎——先前說品項裡沒有香虎，錯了");
  assert.match(kd2.ingredients, /^肝肉粉/, "狂電 2 號主原料第一項是肝肉粉——先前說它不是實體肝，錯了");

  // 舊資料：同 id、notes 有字、ingredients 空 → 只補 ingredients，notes 不動
  const target = plain(app.helpers.sanitizeState({
    items: [Object.assign({}, red, { ingredients: "", notes: "我自己寫的備註" })],
    recipes: [],
  }));
  const report = plain(app.helpers.mergeSeed(target, seed));
  const after = target.items.find((row) => row.id === red.id);
  assert.equal(after.ingredients, red.ingredients, "空的成分表要被補上");
  assert.equal(after.notes, "我自己寫的備註", "填過的備註不准動");
  assert.ok(report.filledItems.includes(red.name));
});

test("頁面結構的硬性前提", async () => {
  const { html } = await loadPage();
  assert.match(html, /<script>(?:(?!<\/script>)[\s\S])*<\/script>\s*<\/body>/, "主 script 必須緊貼 </body>");
  assert.doesNotMatch(html.split("<body")[1], /https?:\/\//, "body 之後不得出現外部網址");
  assert.doesNotMatch(html, /\bfetch\s*\(|XMLHttpRequest|sendBeacon/, "這一頁不打網路");
  // 分頁鈕的 class 是 mobile-audit.html 走訪非預設分頁的依據，改名等於那兩個分頁量不到
  assert.match(html, /<div class="tabbar"/);
  assert.equal((html.match(/class="tab(?: on)?"/g) || []).length, 5);
  assert.match(html, /id="tabAdd"/);
  assert.match(html, /id="addPanel"/);
  assert.match(html, /id="tabFish"/);
  assert.match(html, /id="fishPanel"/);
  assert.match(html, /id="mixWaterTypes"/);
  assert.match(html, /id="itemWaterTypes"/);
  assert.match(html, /id="recipePurpose"/);
  assert.match(html, /id="itemPack"/);
  assert.match(html, /id="itemPrice"/);
  assert.doesNotMatch(html, /id="itemCategory"/, "分類選單不該還在品項表單裡");
});

test("魚種對照：每格都有來源、來源都存在、魚種都在 SPECIES 裡、網址不進頁面", async () => {
  const { app, html } = await loadPage();
  const ref = app.helpers.FISH_REF;
  assert.ok(Array.isArray(ref) && ref.length >= 5);
  // 陣列來自 vm 的另一個 realm，deepEqual 會因原型不同而紅，比字串
  assert.equal(ref.map((f) => f.species).join("、"), "福壽魚、黑鯛、黑毛、白毛、臭肚");
  const SEEN = ["opened", "search-summary", "user-supplied"];
  for (const fish of ref) {
    assert.ok(app.helpers.SPECIES_NAMES.includes(fish.species), fish.species + " 不在 SPECIES 裡，水域標籤會是空的");
    assert.ok(fish.diet, fish.species + " 缺食性");
    const ids = new Set(fish.sources.map((s) => s.id));
    assert.equal(ids.size, fish.sources.length, fish.species + " 來源編號重複");
    for (const src of fish.sources) {
      assert.ok(src.title, fish.species + " " + src.id + " 缺篇名");
      assert.ok(SEEN.includes(src.seenVia), fish.species + " " + src.id + " seenVia 不合法：" + src.seenVia);
    }
    assert.ok(fish.baits.length >= 3, fish.species + " 餌料類別太少");
    for (const bait of fish.baits) {
      assert.ok(bait.group && bait.role && bait.note, fish.species + " 餌料列缺欄位");
      assert.ok(bait.sources.length >= 1, fish.species + "／" + bait.group + " 沒有來源——沒出處的格子不准進表");
      for (const id of bait.sources) assert.ok(ids.has(id), fish.species + "／" + bait.group + " 引用了不存在的來源 " + id);
    }
    assert.deepEqual(Object.keys(fish.seasons).sort(), ["autumn", "spring", "summer", "winter"]);
    for (const [key, season] of Object.entries(fish.seasons)) {
      // 有字就要有來源；沒來源就留空、畫面印「來源沒講」，不補想像
      assert.equal(Boolean(season.text), season.sources.length > 0, fish.species + " " + key + " 文字與來源要同時有或同時沒有");
      for (const id of season.sources) assert.ok(ids.has(id), fish.species + " " + key + " 引用了不存在的來源 " + id);
    }
  }
  // 白毛的夏季沒有任何來源講，必須留空（黑鯛的夏季在補來源後有尬馬劉撐著）
  assert.equal(ref.find((f) => f.species === "白毛").seasons.summer.text, "");
  assert.doesNotMatch(JSON.stringify(ref), /http/, "網址不進頁面，放 bait/SOURCES.md");
  // 頁頂說明卡依使用者要求移除（2026-09-27）
  assert.doesNotMatch(html, /aria-labelledby="fishHeading"|aria-labelledby="addHeading"/);
  assert.match(html, /function renderFish\(/);
  assert.match(html, /來源沒講/);
  // 來源清單收進 details，收合時那一行要說清楚幾筆是真的開過
  assert.match(html, /<details class="src-fold"><summary>/);
  assert.equal(app.helpers.sourceSummary([{ seenVia: "opened" }, { seenVia: "opened" }, { seenVia: "search-summary" }]), "來源 3 筆（開過 2、搜尋摘要 1）");
  // 每個魚種至少三個「開過」的來源，否則那張卡撐不起來
  for (const fish of ref) {
    const opened = fish.sources.filter((s) => s.seenVia === "opened").length;
    assert.ok(opened >= 3, fish.species + " 只有 " + opened + " 個開過的來源");
  }
});

test("預設值更正：只換還是舊預設值的欄位、每筆只做一次、新裝置不套用", async () => {
  const { app } = await loadPage();
  const h = app.helpers;
  const seed = plain(h.seed());
  const fixes = plain(h.SEED_FIXES);
  const seedById = {};
  for (const item of seed.items) seedById[item.id] = item;
  assert.ok(fixes.length >= 3);
  for (const fix of fixes) {
    if (fix.recipeId) {
      const recipe = seed.recipes.find((r) => r.id === fix.recipeId);
      assert.ok(recipe, fix.id + " 指向不存在的預設配方");
      assert.ok(!fix.from.some((old) => JSON.stringify(old) === JSON.stringify(recipe[fix.field])), fix.id + " 的 from 含有現在的預設值");
      continue;
    }
    assert.ok(seedById[fix.itemId], fix.id + " 指向不存在的預設品項");
    // from 若等於現在的預設值，這筆更正等於「把正確值換成正確值」，而且會把使用者刻意填的值當成舊值
    assert.ok(!fix.from.includes(seedById[fix.itemId][fix.field]), fix.id + " 的 from 含有現在的預設值");
  }

  // 舊裝置：紅餌價格還是 35（舊預設）、南極蝦粉末價格被使用者改成 40
  const old = plain(h.sanitizeState(seed));
  old.appliedFixes = [];
  old.items.find((i) => i.id === "item-fushou-red").unitPrice = 35;
  old.items.find((i) => i.id === "item-krill-laobaiwang").unitPrice = 40;
  const nile = old.items.find((i) => i.id === "item-fushou-nile-1");
  nile.packWeightG = 30000;
  nile.unitPrice = 920;
  const report = plain(h.mergeSeed(old, seed));
  assert.equal(old.items.find((i) => i.id === "item-fushou-red").unitPrice, 34, "還是舊預設值就要換");
  assert.equal(old.items.find((i) => i.id === "item-krill-laobaiwang").unitPrice, 40, "使用者改過的不能動");
  assert.equal(nile.packWeightG, 16000);
  assert.equal(nile.unitPrice, 490);
  assert.ok(report.fixedItems.includes("老百王 福壽紅餌"));
  assert.ok(!report.fixedItems.includes("老百王 南極蝦粉末"));
  assert.equal(old.appliedFixes.length, fixes.length, "每一筆都要記成已檢查");
  assert.match(h.mergeSummary(report), /更正 \d+ 個品項的預設值/);

  // 之後使用者自己把價格改回 35（例如漲價），再開一次不可以被改回 34
  old.items.find((i) => i.id === "item-fushou-red").unitPrice = 35;
  const again = plain(h.mergeSeed(old, seed));
  assert.equal(old.items.find((i) => i.id === "item-fushou-red").unitPrice, 35);
  assert.equal(again.fixedItems.length, 0);

  // appliedFixes 要撐過 sanitizeState（存檔再讀回），且認不得的 id 丟掉
  const round = plain(h.sanitizeState({ ...old, appliedFixes: [...old.appliedFixes, "bogus"] }));
  assert.equal(round.appliedFixes.length, fixes.length);

  // 被刪掉的預設品項不因更正而復活或被改
  const gone = plain(h.sanitizeState(seed));
  gone.appliedFixes = [];
  gone.items = gone.items.filter((i) => i.id !== "item-fushou-nile-1");
  gone.recipes = [];
  gone.dismissedSeedIds = ["item-fushou-nile-1"];
  h.mergeSeed(gone, seed);
  assert.ok(!gone.items.some((i) => i.id === "item-fushou-nile-1"));
});

// 預設配方存進裝置之後，mergeSeed 只補缺的配方、不動已存在的；改了預設配方就得靠 SEED_FIXES 送過去。
test("預設配方更正：黑格 A 撒加玉米碎送得到已存過的裝置，改過或刪掉的不動", async () => {
  const { app } = await loadPage();
  const h = app.helpers;
  const seed = plain(h.seed());
  const fixes = plain(h.SEED_FIXES).filter((f) => f.recipeId === "recipe-blackbream-groundbait");
  // 兩代：沒有玉米碎的第一版 → 含蝦磚的第二版 → 3 kg 只算粉料的現在這一版
  assert.deepEqual(fixes.map((f) => f.id).sort(), ["recipe-blackbream-groundbait:items:1", "recipe-blackbream-groundbait:items:2", "recipe-blackbream-groundbait:items:3", "recipe-blackbream-groundbait:notes:1", "recipe-blackbream-groundbait:notes:2", "recipe-blackbream-groundbait:notes:3", "recipe-blackbream-groundbait:notes:4", "recipe-blackbream-groundbait:notes:5", "recipe-blackbream-groundbait:notes:6", "recipe-blackbream-groundbait:notes:7", "recipe-blackbream-groundbait:notes:8"]);
  const oldItems = fixes.find((f) => f.id.endsWith(":items:1")).from[0];
  const oldNotes = fixes.find((f) => f.id.endsWith(":notes:1")).from[0];
  const ESA = "recipe-blackbream-groundbait";
  const esaOf = (state) => state.recipes.find((r) => r.id === ESA);

  // 舊裝置：還是上一版的預設（沒有玉米碎、那時也還沒有玉米碎這個品項）
  const makeOld = () => {
    const s = plain(h.sanitizeState(seed));
    s.appliedFixes = s.appliedFixes.filter((id) => !id.startsWith(ESA));
    s.items = s.items.filter((i) => i.id !== "item-corn-cracked");
    esaOf(s).items = plain(oldItems);
    esaOf(s).notes = oldNotes;
    return s;
  };
  const old = makeOld();
  const report = plain(h.mergeSeed(old, seed));
  assert.deepEqual(plain(esaOf(old).items), esaOf(seed).items, "還是舊預設就換成新的組成");
  assert.equal(esaOf(old).notes, esaOf(seed).notes);
  assert.ok(old.items.some((i) => i.id === "item-corn-cracked"), "玉米碎要先補進品項庫");
  assert.deepEqual(report.fixedRecipes, ["黑格 A 撒"]);
  assert.match(h.mergeSummary(report), /更正 1 份配方的預設值（黑格 A 撒/);
  const byId = {};
  for (const item of old.items) byId[item.id] = item;
  assert.deepEqual(plain(h.recipeCost(esaOf(old), byId)).unknown, [], "換過去的每一列都算得出價格");
  // 存檔再讀回，組成不能被 sanitize 丟掉
  assert.deepEqual(plain(h.sanitizeState(old)).recipes.find((r) => r.id === ESA).items, esaOf(seed).items);

  // 使用者改過份量：組成不動（備註沒改過，照樣更正）
  const edited = makeOld();
  esaOf(edited).items[3].amount = 700;
  h.mergeSeed(edited, seed);
  assert.equal(esaOf(edited).items.length, 4, "改過的組成不可以被換掉");
  assert.equal(esaOf(edited).items[3].amount, 700);

  // 使用者刪掉玉米碎這個品項：換過去會缺一列，所以組成不換
  const noCorn = makeOld();
  noCorn.dismissedSeedIds = ["item-corn-cracked"];
  h.mergeSeed(noCorn, seed);
  assert.deepEqual(plain(esaOf(noCorn).items), oldItems);

  // 停在第二版（含蝦磚、已有玉米碎）的裝置：一樣換到現在這一版，而且換過去就不含蝦磚
  const second = plain(h.sanitizeState(seed));
  second.appliedFixes = [];
  esaOf(second).items = plain(fixes.find((f) => f.id.endsWith(":items:2")).from[0]);
  esaOf(second).notes = fixes.find((f) => f.id.endsWith(":notes:2")).from[0];
  h.mergeSeed(second, seed);
  assert.deepEqual(plain(esaOf(second).items), esaOf(seed).items);
  assert.equal(esaOf(second).notes, esaOf(seed).notes);
  assert.ok(!esaOf(second).items.some((row) => row.itemId === "item-krill-block"));

  // 黑格 練餌改過三代（蝦磚 → 蝦粉半包 → 蝦粉整包 → 每次 150 g）：停在任何一代舊預設的裝置都要換到現在這一版
  const PASTE = "recipe-blackbream-paste";
  const pasteFixes = plain(h.SEED_FIXES).filter((f) => f.recipeId === PASTE);
  const generations = pasteFixes.filter((f) => f.field === "items");
  assert.equal(generations.length, 3);
  // 備註多兩代：2026-09-25 來源核對改了出處標注、2026-10-07 去掉跟組成列與證據等級重複的句子（組成都沒變）；
  // 2026-10-08 改成 150 g 時水量跟著減半；2026-10-11 水量改成照原料特性估、從 75 ml 分次加；
  // 2026-11-02 證據等級不在頁面上顯示，拿掉「出處見證據等級」與來源編號；
  // 同日複查：「沒有來源給過」是錯的（蝦粉：麵粉跟日本教學頁同比例），改寫；
  // 2026-12-23 重開原文：小麥粉是 700～800 g 的範圍，「數字相同」改成「在範圍內」
  assert.equal(pasteFixes.filter((f) => f.field === "notes").length, 9);
  const pasteOf = (state) => state.recipes.find((r) => r.id === PASTE);
  for (const gen of generations) {
    const oldPaste = plain(h.sanitizeState(seed));
    oldPaste.appliedFixes = [];
    pasteOf(oldPaste).items = plain(gen.from[0]);
    pasteOf(oldPaste).notes = pasteFixes.find((f) => f.field === "notes" && f.id.endsWith(gen.id.slice(-2))).from[0];
    const pasteReport = plain(h.mergeSeed(oldPaste, seed));
    assert.deepEqual(plain(pasteOf(oldPaste).items), seed.recipes.find((r) => r.id === PASTE).items, gen.id + " 那一代沒換到現在的版本");
    assert.equal(pasteOf(oldPaste).notes, seed.recipes.find((r) => r.id === PASTE).notes);
    assert.ok(pasteReport.fixedRecipes.includes("黑格 練餌"));
  }

  // 刪掉的預設配方不因更正而復活
  const gone = makeOld();
  gone.recipes = gone.recipes.filter((r) => r.id !== ESA);
  gone.dismissedSeedIds = [ESA];
  h.mergeSeed(gone, seed);
  assert.ok(!gone.recipes.some((r) => r.id === ESA));
});

test("添加劑：配方資料自洽、換算正確、兩處修正不得退回", async () => {
  const { app, html } = await loadPage();
  const h = app.helpers;
  const plans = plain(h.ADDITIVES);
  assert.equal(plans.map((p) => p.species).join("、"), "福壽魚、黑鯛");
  const GRADES = Object.keys(plain(h.GRADE_LABEL));
  for (const plan of plans) {
    assert.ok(h.SPECIES_NAMES.includes(plan.species), plan.species + " 不在 SPECIES 裡");
    const stocks = new Map(plan.stocks.map((st) => [st.id, st]));
    const groups = new Set(plan.groups.map((g) => g.id));
    const srcs = new Set(plan.sources.map((x) => x.id));
    assert.equal(groups.size, plan.groups.length, plan.species + " 組別編號重複");
    // 每組都要寫明它動的是哪一個變數，另一個人讀矩陣時才不會把劑量、酸種類、複方混成同一題
    for (const g of plan.groups) assert.ok(g.variable, g.id + " 沒寫變數");
    // 第一組一定是什麼都不加的空白基準；空白組不跟誰比，其餘每一組都要說清楚跟誰比
    assert.equal(plan.groups[0].doses.length, 0);
    const byId = new Map(plan.groups.map((g) => [g.id, g]));
    const stageIds = (plan.stages || []).map((st) => st.id);
    for (const st of stageIds) {
      const blanks = plan.groups.filter((g) => g.stage === st && g.doses.length === 0);
      assert.equal(blanks.length, 1, plan.species + " 的 " + st + " 段要剛好一個空白組");
    }
    for (const g of plan.groups) {
      if (stageIds.length) assert.ok(stageIds.includes(g.stage), g.id + " 沒標是哪一段");
      if (!g.doses.length) { assert.equal(g.compare.length, 0); continue; }
      assert.ok(g.compare.length >= 1, g.id + " 沒有比較對象");
      for (const c of g.compare) {
        assert.ok(groups.has(c), g.id + " 比較對象 " + c + " 不存在");
        // 兩段各自只動一層：比較對象不可以跨段，否則比到的是兩層一起變
        assert.equal(byId.get(c).stage, g.stage, g.id + " 跨段比較 " + c);
      }
      for (const [id, amount] of g.doses) {
        assert.ok(stocks.has(id), g.id + " 用了不存在的濃縮液 " + id);
        assert.ok(amount > 0);
      }
    }
    for (const e of plan.evidence) {
      assert.ok(GRADES.includes(e.grade), e.claim + " 等級不合法");
      if (e.grade !== "test") assert.ok(e.sources.length >= 1, e.claim + " 沒有來源");
      for (const id of e.sources) assert.ok(srcs.has(id), e.claim + " 引用了不存在的來源 " + id);
    }
    for (const x of plan.sources) assert.ok(["opened", "search-summary", "user-supplied"].includes(x.seenVia));
    // 加法摺疊區與「怎麼加」欄重複，已拿掉（2026-10-07）
    assert.equal(plan.sop, undefined);
  }
  assert.doesNotMatch(JSON.stringify(plans), /http/, "網址不進頁面，放 bait/SOURCES.md");

  // 換算：每 200 g 基礎餌加 0.5 ml 的 100 mg/ml 液 ＝ 每公斤 2.5 ml ＝ 0.25 g 有效成分
  const tilapia = plans[0];
  const stock = (plan, id) => plan.stocks.find((st) => st.id === id);
  // 頁面上已經沒有溶液（2026-10-03 改成直接秤粉），液體的換算改用合成的濃縮液測
  let d = plain(h.doseFor({ id: "SYN0", kind: "liquid", mgPerMl: 100 }, 0.5, 200));
  assert.equal(d.amountPerKg, 2.5);
  assert.ok(Math.abs(d.activeGPerKg - 0.25) < 1e-12);
  d = plain(h.doseFor({ id: "SYN0", kind: "liquid", mgPerMl: 100 }, 2.0, 200));
  assert.ok(Math.abs(d.activeGPerKg - 1.0) < 1e-12);
  // 頁面上的香精與奶甜液已經拿掉，doseFor 的另外兩種情形改用合成的濃縮液測
  d = plain(h.doseFor({ id: "SYN1", kind: "liquid", mgPerMl: 90 }, 0.2, 200));
  assert.ok(Math.abs(d.activeGPerKg - 0.09) < 1e-12, "90 mg/ml 加 0.2 ml／200 g 應該是 0.09 g/kg");
  d = plain(h.doseFor({ id: "SYN2", kind: "liquid", mgPerMl: null, pureFraction: 0.075 }, 0.5, 200));
  assert.equal(d.activeGPerKg, null, "香精只知道體積，不能印出有效成分公克數");
  // 稀釋液 0.5 ml／200 g ＝ 2.5 ml/kg，但純香精只有 2.5 × 15/200 ＝ 0.1875 ml/kg——印稀釋液體積曾被照抄成 10 倍錯誤。
  assert.ok(Math.abs(d.pureMlPerKg - 0.1875) < 1e-12);
  d = plain(h.doseFor({ id: "SYN3", kind: "powder", mgPerMl: null }, 5, 200));
  assert.equal(d.activeGPerKg, 25, "粉末 5 g／200 g ＝ 25 g/kg");
  assert.equal(d.pureMlPerKg, null, "粉末沒有香精；少了這個欄位畫面會印出「純香精 NaN」");
  // 兩段式：第一段是底餌（嗅覺），第二段是主餌（味覺）
  assert.equal(tilapia.stages.map((st) => st.id).join(","), "attract,bite");
  // 主餌以每次釣用的魔粒 100 g＋主餌 100 g 為基準（2026-10-08 使用者實際做法）；每公斤的比例由基準自動算
  const baseOf = (stageId) => tilapia.stages.find((st) => st.id === stageId).baseGrams;
  assert.equal(baseOf("bite"), 200);
  assert.equal(baseOf("attract"), 1600, "底餌就是預設配方「底餌 三底料版」原樣 1.6 kg（2026-10-08）");
  // 紅蟲萃取只留作備註（使用者不購買冷凍紅蟲）：不可以回到實驗組或濃縮液，但第一段要說出這件事
  assert.ok(!tilapia.stocks.some((x) => x.id === "BLW"));
  assert.ok(!tilapia.groups.some((g) => g.id === "G2"));
  assert.match(tilapia.stages.find((st) => st.id === "attract").base, /紅蟲萃取液只留作備註/);
  const perKg = (groupId, stockId) => {
    const g = tilapia.groups.find((x) => x.id === groupId);
    const amount = g.doses.find(([id]) => id === stockId)[1];
    return plain(h.doseFor(stock(tilapia, stockId), amount, baseOf(g.stage))).activeGPerKg;
  };
  // 溶進 600 g 水（使用者指定，2026-10-08），拌餌水起點 150 g、分次加到成團（使用者指定，2026-10-11）。檸檬酸照同種研究的
  // 有效濃度 0.1 M 秤 11.5 g（使用者指定，2026-10-10）：以起點 150 g 計，進到 200 g 乾料約 2.88 g ＝ 每公斤約 14.38 g；
  // 山梨醇也比照 0.1 M 秤 10.9 g（假設，使用者指定 2026-10-10）
  const effective = plain(h.stockPerKg(tilapia));
  assert.ok(Math.abs(effective.CIT[0].values[0] - 11.5 * 150 / 600 / 200 * 1000) < 1e-9, "CIT");
  assert.ok(Math.abs(effective.SOR[0].values[0] - 10.9 * 150 / 600 / 200 * 1000) < 1e-9, "SOR");
  // 色胺酸、味精同種試驗沒效果，2026-10-10 起不加（使用者指定）
  assert.equal(effective.TRP, undefined);
  assert.equal(effective.MSG, undefined);
  // 基準組＝兩份預設配方原樣，實驗組 T17（使用者指定，2026-10-08）＋T18 半胱胺酸單獨一組（使用者指定，2026-10-10）
  assert.deepEqual(tilapia.groups.map((g) => g.id), ["G1", "G5", "T1", "T17", "T18", "T19", "T20"]);
  // G5（沿用舊 G5＝底餌加半胱胺酸的編號；G2 是紅蟲萃取，不准回來）：底餌拌餌水加半胱胺酸鹽酸鹽，跟 T18 同一個濃度（16.7 g／1000 g 水 ＝ 10 g／600 g），跟 G1 比（使用者指定，2026-10-11）
  const g5 = tilapia.groups.find((g) => g.id === "G5");
  assert.equal(g5.stage, "attract");
  assert.deepEqual(g5.doses, [["CYS", 16.7]]);
  assert.deepEqual(g5.compare, ["G1"]);
  assert.ok(Math.abs(16.7 / 1000 - 10 / 600) < 0.0001, "跟 T18 同一個濃度");
  const attractStage = tilapia.stages.find((st) => st.id === "attract");
  assert.equal(attractStage.solutionG, 1000);
  // 拌餌水照原料特性估：起點 650 g、多半在 650～800 g（使用者指定，2026-10-11）
  assert.equal(attractStage.useG, 650);
  assert.match(attractStage.base, /起點 650 g，照原料特性估多半在 650～800 g/);
  assert.match(attractStage.base, /沒有來源/, "拌餌水量是本頁起點，要說出來");
  assert.doesNotMatch(attractStage.base, /1000 g 左右/, "舊的「可能要補到 1000 g」不得退回");
  assert.match(plain(h.seed()).recipes.find((r) => r.id === "recipe-groundbait-base").notes, /拌餌水起點 650 g/, "預設配方的備註要跟添加劑頁一致");
  // 黑格也照原料特性估水量（使用者指定，2026-10-11）：A 撒從 900 cc、練餌從 75 cc 分次加，劑量那一杯的倒法不變
  const bream = plain(h.ADDITIVES).find((p) => p.species === "黑鯛");
  const bStage = (id) => bream.stages.find((st) => st.id === id);
  assert.match(bStage("attract").base, /海水起點約 900 cc、分次加/);
  assert.match(bStage("attract").base, /多半要 1,000～1,200 cc/);
  assert.match(bStage("bite").base, /總共多半要 85～110 cc/);
  assert.match(bStage("bite").base, /三組補一樣多/, "水量每組都要一樣（2026-11-14 起練餌三組）");
  assert.deepEqual([bStage("attract").useG, bStage("bite").useG], [900, 75], "A 撒起點 900 cc 整份用溶液、練餌倒 75 cc");
  const breamNotes = (id) => plain(h.seed()).recipes.find((r) => r.id === id).notes;
  assert.match(breamNotes("recipe-blackbream-groundbait"), /海水起點約 900 cc 分次加/);
  assert.match(breamNotes("recipe-blackbream-paste"), /海水起點約 75 ml 分次加/);
  assert.match(attractStage.base, /兩組加一樣多/, "水量每組都要一樣");
  assert.match(attractStage.base, /沒有量過魚會不會因此游過來/, "吞食證據撐不起底餌的誘魚，要說出來");
  assert.doesNotMatch(g5.purpose, /最佳(?!濃度)|已證實/);
  // 不再有溶液：每樣原料都是粉，加量就是克數，而且至少 1 g
  for (const plan of plans) {
    assert.ok(plan.stocks.every((x) => x.kind === "powder"), plan.species + " 還有液體原料");
    for (const g of plan.groups) for (const [id, amt] of g.doses) assert.ok(amt >= 1, g.id + " 的 " + id + " 少於 1 g");
  }
  // 雞肝漿同樣只留作備註（使用者不自己蒸）：T13 與 LIV 不得回來，第二段要說出這件事
  assert.ok(!tilapia.stocks.some((x) => x.id === "LIV"));
  assert.ok(!tilapia.groups.some((g) => g.id === "T13"));
  assert.match(tilapia.stages.find((st) => st.id === "bite").base, /蒸熟雞肝漿只留作備註/);
  // DMPT、甜菜鹼在吳郭魚飼料試驗裡沒有增加攝食量，不可以出現在福壽魚的配方裡
  assert.doesNotMatch(JSON.stringify(tilapia.stocks), /DMPT|甜菜鹼/);

  // 主酸液不得夾帶香精——夾帶的話又會變回「酸＋香」，分不開
  assert.doesNotMatch(stock(tilapia, "CIT").made, /香/);
  // 只放使用者買了、而且有研究支持的原料（2026-09-27）：鳳梨精、糖精鈉、蘋果酸、香精、奶甜液、原報告果酸液不得回來
  // T17 用到的四樣＋T18 的半胱胺酸鹽酸鹽（2026-10-10）；南極蝦粉沒有任何組在用，不列
  assert.deepEqual(tilapia.stocks.map((x) => x.id).sort(), ["CIT", "CYS", "KSO", "SOR", "VAL"]);
  // T18：半胱胺酸單獨一組跟 T1 比，照 X17 有效的 0.1 M——10 g 溶進 600 g 水，無水物或一水合物都在 0.1 M 附近
  const t18 = tilapia.groups.find((g) => g.id === "T18");
  assert.deepEqual(t18.doses, [["CYS", 10]]);
  assert.deepEqual(t18.compare, ["T1"]);
  for (const mw of [157.62, 175.64]) assert.ok(Math.abs(10 / mw / 0.6 - 0.1) < 0.006, "MW " + mw);
  assert.match(stock(tilapia, "CYS").made, /單獨一杯/, "不跟 T17 的四樣混");
  assert.match(stock(tilapia, "CYS").made, /當天溶、當天用完/);
  assert.match(stock(tilapia, "CYS").note, /還沒從標籤確認/, "化學形式未核實要說出來");
  assert.doesNotMatch(t18.purpose, /最佳(?!濃度)|已證實/);

  // 實測紀錄已依使用者要求移除（2026-09-25）
  assert.doesNotMatch(html, /trialHeading|sanitizeTrial|state\.trials/);
  // 以前的「第 3 欄至少 220px」規則把手機上的其他欄擠成一格一個字、整張表撐出螢幕。
  // 魚種對照與添加劑的表都改走 stackTable（手機上排成「欄名：內容」），那條規則不得回來。
  const renderAdd = html.slice(html.indexOf("function renderAdditives("), html.indexOf("function renderLog("));
  assert.doesNotMatch(html, /fish-table|min-width:220px/);
  const renderFishBody = html.slice(html.indexOf("function renderFish("), html.indexOf("function renderLog("));
  assert.match(renderFishBody, /stackTable\(\["餌料類別"/);
  // 實驗組（第一段／第二段）、證據等級、來源三種區塊不再顯示在頁面上（使用者指定，2026-11-02）：
  // 「我也沒在看」。資料仍留在 ADDITIVES，上面與下面的斷言照樣逐條檢查。
  assert.doesNotMatch(renderAdd, /esc\(stage\.title\)|plan\.evidence|plan\.sources|stackTable\(\["組"|stackTable\(\["命題"/);
  assert.doesNotMatch(html, /function (doseText|evidenceSummary)\(/, "沒有呼叫者的函式一起刪掉");
  assert.match(renderAdd, /stackTable\(\["名稱", "味道", "怎麼加", "每公斤（乾粉）", "每杯多少錢"\]/, "原料表留著");
  assert.match(html, /\.add-table td::before\{content:attr\(data-label\)/, "手機上要改排成「欄名：內容」");
  // 同一魚種的收合區塊同名（同時只開一個）
  assert.doesNotMatch(renderAdd, /加法（|activeText/);
  assert.match(renderAdd, /setAttribute\("name", "add-fold-" \+ c\)/);
  // 0.01 M 是 L-半胱胺酸失效的濃度，不可以再被寫成檸檬酸的閾值
  assert.doesNotMatch(JSON.stringify(plans), /檸檬酸[^。]*閾值約/);
  // 「沒有研究」只能寫成「這次檢索沒找到」
  assert.doesNotMatch(JSON.stringify(plans) + html, /黑鯛本身沒有同類研究|黑鯛沒有同類研究/);
});

// 黑格比照福壽魚分兩段：A 撒（誘過來）與練餌（讓牠開口），各自只動一層。
test("黑格：A 撒與練餌兩段、編號不撞來源、每公斤換算、預設配方的總重與總價", async () => {
  const { app } = await loadPage();
  const h = app.helpers;
  const bream = plain(h.ADDITIVES).find((p) => p.species === "黑鯛");
  assert.equal(bream.stages.map((st) => st.id).join(","), "attract,bite");
  const baseOf = (stageId) => bream.stages.find((st) => st.id === stageId).baseGrams;
  assert.equal(baseOf("attract"), 3000, "A 撒以每次 3 kg 為準");
  assert.equal(baseOf("bite"), 150, "練餌以每次 150 g 為準（使用者指定，2026-10-08）");
  const byId = new Map(bream.groups.map((g) => [g.id, g]));
  for (const st of ["attract", "bite"]) {
    assert.equal(bream.groups.filter((g) => g.stage === st && g.doses.length === 0).length, 1, st + " 段要剛好一個空白組");
  }
  for (const g of bream.groups) {
    for (const c of g.compare) assert.equal(byId.get(c).stage, g.stage, g.id + " 跨段比較 " + c);
  }
  // 實驗組以前用 B1–B7，跟魚種對照的來源 B1–B11 撞名；組別不可以再跟任何來源編號重疊
  const fish = plain(h.FISH_REF).find((f) => f.species === "黑鯛");
  const sourceIds = new Set([...fish.sources, ...bream.sources].map((s) => s.id));
  for (const g of bream.groups) assert.ok(!sourceIds.has(g.id), g.id + " 跟來源編號撞名");
  assert.ok(bream.groups.filter((g) => g.stage === "attract").every((g) => /^M\d+$/.test(g.id)), "A 撒是 M 組");
  assert.ok(bream.groups.filter((g) => g.stage === "bite").every((g) => /^K\d+$/.test(g.id)), "練餌是 K 組");
  // 每公斤換算：換了基準（200 g → 300 g、加上 3 kg 的 A 撒），比例不能變
  const stock = (id) => bream.stocks.find((st) => st.id === id);
  const perKg = (groupId, stockId) => {
    const g = byId.get(groupId);
    const amount = g.doses.find(([id]) => id === stockId)[1];
    return plain(h.doseFor(stock(stockId), amount, baseOf(g.stage))).activeGPerKg;
  };
  // A 撒與練餌都只留基準組加胺基酸那一組（使用者指定，2026-10-08）
  assert.deepEqual(bream.groups.filter((g) => g.stage === "attract").map((g) => g.id), ["M1", "M4"]);
  // 練餌的基準＝預設配方「黑格 練餌」原樣，實驗組只留 K2（使用者指定，2026-10-08）
  assert.deepEqual(bream.groups.filter((g) => g.stage === "bite").map((g) => g.id), ["K1", "K2", "K3"]);
  assert.match(bream.stages.find((st) => st.id === "bite").base, /預設配方「黑格 練餌」原樣/);
  // 兩杯同一個濃度（每 100 cc 含各 1 g）：A 撒那杯各 12 g 溶進 1,200 cc、整份當拌餌水，起點 900 cc＝9 g／3 kg（使用者指定，2026-10-11）；
  // 練餌那杯各 6 g 溶進 600 g 水、倒 75 cc＝0.75 g／150 g（2026-10-08）
  for (const id of ["GLY", "ALA"]) {
    assert.equal(perKg("M4", id), 4, "M4 " + id + " 秤的量 12 g／3 kg");
    assert.equal(perKg("K2", id), 40, "K2 " + id + " 秤的量 6 g／150 g");
  }
  assert.deepEqual([bream.stages[0].solutionG, bream.stages[0].useG, bream.stages[1].solutionG, bream.stages[1].useG], [1200, 900, 600, 75]);
  const eff = plain(h.stockPerKg(bream));
  assert.equal(eff.GLY[0].values[0], 3, "A 撒以起點 900 cc 計進去 9 g／3 kg");
  assert.match(bream.stages[0].base, /M4 的拌餌水整份都用胺基酸溶液/);
  assert.match(bream.stages[0].base, /各 10～12 g/);
  assert.match(bream.stages[1].base, /練餌自己那一杯/, "A 撒那杯整份用掉，練餌要另一杯");
  assert.doesNotMatch(bream.stages[1].base, /A 撒 3 次加練餌 4 次/, "共用一杯的舊說法不得退回");
  assert.deepEqual(byId.get("M4").doses, [["GLY", 12], ["ALA", 12]]);
  assert.deepEqual(byId.get("K2").doses, [["GLY", 6], ["ALA", 6]]);
  assert.equal(eff.GLY[1].values[0], 5, "練餌進去 0.75 g／150 g");
  assert.ok(!bream.groups.some((g) => g.id === "K5"));
  // 甜菜鹼買不到食品級，不列入（2026-09-27）；南極蝦粉 2026-10-08 起沒有組在用，不列
  assert.deepEqual(bream.stocks.map((x) => x.id).sort(), ["ALA", "GLY", "VAL"]);

  // 兩份預設配方：總重就是使用者給的每次份量，每一列都算得出價格
  const seed = plain(h.seed());
  const itemsById = {};
  for (const item of seed.items) itemsById[item.id] = item;
  const recipe = (id) => seed.recipes.find((r) => r.id === id);
  const esa = recipe("recipe-blackbream-groundbait");
  const paste = recipe("recipe-blackbream-paste");
  assert.equal(esa.title, "黑格 A 撒");
  assert.equal(esa.purpose, "GROUNDBAIT");
  assert.equal(paste.title, "黑格 練餌");
  assert.equal(paste.purpose, "MAIN_BAIT");
  for (const r of [esa, paste]) assert.deepEqual(r.targetSpecies, ["黑鯛"]);
  // 驗收基準（3 kg 只算粉料，蝦磚現場另加、不在配方裡）：米糠 1500 g $30.625 ＋ 燕麥片 400 g $50.4
  //         ＋ 尼羅魚一號 500 g $15.3125 ＋ 幼雞飼料 450 g $14.175 ＋ 玉米碎 150 g $10.5
  let cost = plain(h.recipeCost(esa, itemsById));
  assert.equal(cost.totalGrams, 3000);
  assert.ok(Math.abs(cost.total - 121.0125) < 1e-9, "A 撒總價得到 " + cost.total);
  assert.deepEqual(esa.items[0], { itemId: "item-rice-bran", amount: 1500, unit: "克" }, "米糠 1.5 kg 打底（使用者定的）");
  // 品項備註不寫每次用量（玉米碎曾停在舊的 300 g）：用量只在配方裡，就不會跟配方分叉（2026-10-07）
  assert.doesNotMatch(itemsById["item-corn-cracked"].notes, /每次 \d+ g/);
  assert.deepEqual(cost.unknown, []);
  assert.ok(!esa.items.some((row) => row.itemId === "item-krill-block"), "3 kg 裡不含南極蝦磚");
  // 每次 150 g（2026-10-08）：高筋麵粉 55 g ＋ 老百王南極蝦粉末 75 g（半包）＋ 小麥蛋白 10 g ＋ 赤尾青 10 g
  cost = plain(h.recipeCost(paste, itemsById));
  assert.equal(cost.totalGrams, 150);
  assert.ok(Math.abs(cost.total - (55 * 72 / 1000 + 75 * 34 / 150 + 10 * 195 / 1000 + 10 * 30 / 70)) < 1e-9, "練餌總價得到 " + cost.total);
  assert.deepEqual(paste.items.find((row) => row.itemId === "item-krill-laobaiwang"), { itemId: "item-krill-laobaiwang", amount: 75, unit: "克" }, "南極蝦粉末用半包");
  assert.equal(bream.stages.find((st) => st.id === "bite").baseGrams, cost.totalGrams, "添加劑頁的練餌基準跟預設配方同一個量");
  assert.deepEqual(cost.unknown, []);
  assert.ok(!paste.items.some((row) => row.itemId === "item-krill-block"), "練餌改用南極蝦粉末，不用蝦磚");

  // 備註有字數上限（品項 200、配方 500），超過會在 sanitize 時被安靜截掉
  const clean = plain(h.sanitizeState(seed));
  for (const id of ["item-krill-block", "item-flour-bread", "item-oats-noah", "item-corn-cracked", "item-glycine-noah", "item-alanine-noah"]) {
    assert.equal(clean.items.find((i) => i.id === id).notes, itemsById[id].notes, id + " 的備註被截掉");
  }
  for (const r of [esa, paste]) assert.equal(clean.recipes.find((x) => x.id === r.id).notes, r.notes, r.title + " 的備註被截掉");
  // 使用者提供的價格要說出來，不可以寫得像在頁面上看到的
  assert.match(itemsById["item-krill-block"].notes, /使用者提供/);
  assert.match(itemsById["item-flour-bread"].notes, /使用者提供/);
  // 100 g／500 g 裝的包裝標示不是純品（只有 1 kg 裝是 100%），成分照標示抄
  assert.equal(itemsById["item-alanine-noah"].ingredients, "L-丙胺酸 99.9%、強化長鏈菊苣纖維 0.1%");
  // 2026-10-03 實際訂的是 500 g $395，不是先前查價記的 100 g $137；重量與價格要跟訂單一致
  assert.equal(itemsById["item-alanine-noah"].packWeightG, 500);
  assert.equal(itemsById["item-alanine-noah"].unitPrice, 395);
  assert.doesNotMatch(itemsById["item-alanine-noah"].notes + itemsById["item-glycine-noah"].notes, /未訂購/);
});

// 2026-09-25 曾把這兩份改成 150 g／1.5 kg 並上線，使用者要求改回原本的整包版。
// 已經換到那一版的裝置要能換回來；沒換過的裝置本來就是原版，不受影響。
test("預設配方更正：福壽魚主餌與底餌從 150 g／1.5 kg 版改回整包版", async () => {
  const { app } = await loadPage();
  const h = app.helpers;
  const seed = plain(h.seed());
  const IDS = ["recipe-main-allpowder", "recipe-groundbait-base"];
  // 只看第 2 代（150 g／1.5 kg 版 → 當時的預設）；底餌之後又改過，那是 :3
  const fixes = plain(h.SEED_FIXES).filter((f) => IDS.includes(f.recipeId) && f.id.endsWith(":2"));
  assert.deepEqual(fixes.map((f) => f.id).sort(), IDS.flatMap((id) => [id + ":items:2", id + ":notes:2"]).sort());
  const of = (state, id) => state.recipes.find((r) => r.id === id);
  const makeShrunk = () => {
    const s = plain(h.sanitizeState(seed));
    s.appliedFixes = s.appliedFixes.filter((id) => !IDS.some((r) => id.startsWith(r)));
    for (const f of fixes) of(s, f.recipeId)[f.field] = plain(f.from[0]);
    return s;
  };
  const shrunk = makeShrunk();
  const byId = {};
  for (const item of shrunk.items) byId[item.id] = item;
  assert.equal(plain(h.recipeCost(of(shrunk, IDS[0]), byId)).totalGrams, 150, "縮小版是 150 g");
  const report = plain(h.mergeSeed(shrunk, seed));
  for (const id of IDS) {
    assert.deepEqual(plain(of(shrunk, id).items), of(seed, id).items);
    assert.equal(of(shrunk, id).notes, of(seed, id).notes);
  }
  assert.equal(plain(h.recipeCost(of(shrunk, IDS[0]), byId)).totalGrams, 200, "直接換到現在的預設（魔粒 100 g＋主餌 100 g）");
  assert.equal(plain(h.recipeCost(of(shrunk, IDS[1]), byId)).totalGrams, 1600, "直接換到現在的預設（米糠打底版）");
  assert.deepEqual(report.fixedRecipes.slice().sort(), ["主餌 全乾粉版", "底餌 三底料版"].sort());
  assert.deepEqual(plain(h.mergeSeed(shrunk, seed)).fixedRecipes, [], "再開一次不動");
  // 使用者自己改過的不動
  const edited = makeShrunk();
  of(edited, IDS[0]).items[0].amount = 25;
  h.mergeSeed(edited, seed);
  assert.equal(of(edited, IDS[0]).items[0].amount, 25);
});

test("底餌 三底料版：米糠 1000、尼羅魚 300、幼雞 200、蝦粉 100 g 薄鋪（2026-10-08）；舊裝置換得過去", async () => {
  const { app } = await loadPage();
  const h = app.helpers;
  const seed = plain(h.seed());
  const byId = {};
  for (const item of seed.items) byId[item.id] = item;
  const ID = "recipe-groundbait-base";
  const gb = seed.recipes.find((r) => r.id === ID);
  const grams = Object.fromEntries(gb.items.map((row) => [row.itemId, row.amount + row.unit]));
  assert.deepEqual(grams, { "item-rice-bran": "1000克", "item-fushou-nile-1": "300克", "item-chick-feed-kuangcheng": "200克", "item-shrimp-laobaiwang": "100克" });
  const cost = plain(h.recipeCost(gb, byId));
  assert.equal(cost.totalGrams, 1600);
  assert.ok(Math.abs(cost.total - (1000 * 490 / 24000 + 300 * 490 / 16000 + 200 * 315 / 10000 + 100 * 34 / 525)) < 1e-9);
  // 添加劑頁第一段的基準就是這份配方原樣（2026-10-08 起 G1＝底餌 三底料版，含薄鋪的蝦粉）
  const attract = plain(h.ADDITIVES).find((p) => p.species === "福壽魚").stages.find((st) => st.id === "attract");
  assert.equal(attract.baseGrams, cost.totalGrams);
  assert.match(gb.notes, /蝦粉薄鋪在上面/);
  // 還是 2025 g 原版的裝置要換過來
  const fix = plain(h.SEED_FIXES).find((f) => f.id === ID + ":items:3");
  const old = plain(h.sanitizeState(seed));
  old.appliedFixes = old.appliedFixes.filter((id) => !id.startsWith(ID));
  old.recipes.find((r) => r.id === ID).items = plain(fix.from[0]);
  assert.equal(plain(h.recipeCost(old.recipes.find((r) => r.id === ID), byId)).totalGrams, 2025);
  h.mergeSeed(old, seed);
  assert.equal(plain(h.recipeCost(old.recipes.find((r) => r.id === ID), byId)).totalGrams, 1600);
  // 停在 1,580 g 那一代（各 250 g、蝦粉 80 g）的裝置也要換過來
  const prev = plain(h.SEED_FIXES).find((f) => f.id === ID + ":items:1");
  const old2 = plain(h.sanitizeState(seed));
  old2.appliedFixes = old2.appliedFixes.filter((id) => !id.startsWith(ID));
  old2.recipes.find((r) => r.id === ID).items = plain(prev.from[0]);
  assert.equal(plain(h.recipeCost(old2.recipes.find((r) => r.id === ID), byId)).totalGrams, 1580);
  h.mergeSeed(old2, seed);
  assert.equal(plain(h.recipeCost(old2.recipes.find((r) => r.id === ID), byId)).totalGrams, 1600);
});

// 2026-09-25 重開來源原文逐條核對後的修正，不可以退回
test("來源原文核對：掛錯的來源與沒有出處的說法不得回來", async () => {
  const { app } = await loadPage();
  const h = app.helpers;
  const tilapia = plain(h.ADDITIVES).find((p) => p.species === "福壽魚");
  const ev = (claim) => tilapia.evidence.find((e) => e.claim === claim);
  // 檸檬酸、蘋果酸的增強效果出自 Adams & Johnsen 1988（X3）；1986 那篇（X2）只講胺基酸
  assert.ok(!ev("檸檬酸讓吳郭魚吃得多").sources.includes("X2"));
  assert.ok(ev("檸檬酸讓吳郭魚吃得多").sources.includes("X3"));
  assert.deepEqual(ev("蘋果酸有沒有效").sources, ["X3"]);
  const ref = plain(h.FISH_REF);
  const cell = (sp, g) => ref.find((f) => f.species === sp).baits.find((b) => b.group === g);
  // 輕比重那一型是細目麥粒、麵包粉、海藻、膨脹粉（B2），沒有米糠
  assert.doesNotMatch(JSON.stringify(ref) + JSON.stringify(plain(h.ADDITIVES)), /米糠[^。；（]{0,12}輕比重/);
  // 「農業部」那句其實是網友留言
  assert.doesNotMatch(cell("福壽魚", "粒子／飼料").note, /農業部/);
  // 「重蝦不重粉」只出自 W1；「掛 2–3 隻」原文是投餌數
  assert.ok(!cell("黑毛", "南極蝦").sources.includes("W2"));
  assert.doesNotMatch(cell("黑毛", "南極蝦").note, /掛 2/);
  // 洋菜顆粒的濃度不能當成釣餌已被證明的濃度
  assert.match(ev("劑量 0.25～1 g/kg 在安全範圍內").text, /只能當設計參考/);
});

test("福壽魚：T1 基準、T17（檸檬酸 0.1 M＋另三樣各 3 g），換算與紀錄欄位", async () => {
  const { app } = await loadPage();
  const h = app.helpers;
  const tilapia = plain(h.ADDITIVES).find((p) => p.species === "福壽魚");
  const stock = (id) => tilapia.stocks.find((x) => x.id === id);
  const perKg = (groupId, stockId) => {
    const g = tilapia.groups.find((x) => x.id === groupId);
    return plain(h.doseFor(stock(stockId), g.doses.find(([id]) => id === stockId)[1], 200)).activeGPerKg;
  };
  // 檸檬酸秤 11.5 g、D-山梨醇秤 10.9 g（600 g 水都約 0.1 M）；以拌餌水起點 150 g 計，實際進到 200 g 乾料的是約 2.88 g 與約 2.73 g
  assert.equal(perKg("T17", "CIT"), 57.5, "CIT 秤的量");
  assert.equal(perKg("T17", "SOR"), 54.5, "SOR 秤的量");
  assert.equal(h.stockPerKgText(plain(h.stockPerKg(tilapia)).CIT), "主餌乾料 14.38 g", "CIT 進到餌裡的量");
  assert.equal(h.stockPerKgText(plain(h.stockPerKg(tilapia)).SOR), "主餌乾料 13.63 g", "SOR 進到餌裡的量");
  // 溶液濃度真的是 0.1 M：11.5 g ÷ 192.12（無水檸檬酸）÷ 0.6 L、10.9 g ÷ 182.17（D-山梨醇）÷ 0.6 L
  assert.ok(Math.abs(11.5 / 192.12 / 0.6 - 0.1) < 0.001);
  assert.ok(Math.abs(10.9 / 182.17 / 0.6 - 0.1) < 0.001);
  // 山梨醇的 0.1 M 是假設，要說出來
  assert.match(tilapia.stocks.find((x) => x.id === "SOR").note, /不是已知的有效濃度/);
  assert.equal(tilapia.groups.find((g) => g.id === "T17").compare.join(), "T1");
  // 只能是實戰起始值，不可以被寫成最佳
  assert.doesNotMatch(tilapia.groups.find((x) => x.id === "T17").purpose, /最佳(?!濃度)|已證實/);
  assert.match(tilapia.stages.find((st) => st.id === "bite").metric, /CPUE/);
});

test("原料表的每公斤（乾粉）由實驗組算出，分段列出", async () => {
  const { app, html } = await loadPage();
  const h = app.helpers;
  const plans = plain(h.ADDITIVES);
  const text = (sp, id) => h.stockPerKgText(plain(h.stockPerKg(plans.find((p) => p.species === sp)))[id]);
  assert.equal(text("福壽魚", "CIT"), "主餌乾料 14.38 g", "11.5 g 溶進 600 g、取起點 150 g：約 2.88 g／200 g");
  assert.equal(text("福壽魚", "SOR"), "主餌乾料 13.63 g", "10.9 g 溶進 600 g、取起點 150 g：約 2.73 g／200 g");
  assert.equal(text("黑鯛", "GLY"), "A 撒粉料 3 g；練餌 5 g");
  assert.equal(h.stockPerKgText(undefined), "—");
});

test("原料表的味道欄：每樣原料都有，而且寫出處", async () => {
  const { app, html } = await loadPage();
  for (const plan of plain(app.helpers.ADDITIVES)) {
    for (const x of plan.stocks) {
      assert.ok(x.smell && x.smell.length > 1, plan.species + " " + x.id + " 沒有味道");
      assert.match(x.smell, /PubChem|品項庫/, plan.species + " " + x.id + " 的味道沒寫出處");
    }
  }
  assert.match(html, /stackTable\(\["名稱", "味道", "怎麼加", "每公斤（乾粉）", "每杯多少錢"\]/);
});

test("味精：品項庫留著味王 味精，但 T17 不加（同種試驗中性，使用者指定 2026-10-10）", async () => {
  const { app } = await loadPage();
  const h = app.helpers;
  const item = plain(h.seed()).items.find((i) => i.id === "item-msg-vewong");
  assert.ok(item, "品項庫要有味王 味精");
  assert.equal(item.name, "味王 味精");
  assert.equal(item.packWeightG, 500);
  assert.equal(item.unitPrice, 62, "實付價（使用者 2026-10-05 更正，原本記的是 PChome 標價 58）");
  assert.equal(item.ingredients, "L-麩酸鈉");
  assert.equal(plain(h.sanitizeItem(item)).kind, "additive");
  const tilapia = plain(h.ADDITIVES).find((p) => p.species === "福壽魚");
  assert.ok(!tilapia.groups.some((g) => g.doses.some(([id]) => id === "MSG")), "沒有任何組加味精");
  assert.ok(!tilapia.stocks.some((x) => x.id === "MSG"), "原料表不列沒有組在用的味精");
  assert.match(item.notes, /不加/, "品項備註要說出已經不加");
  const ev = tilapia.evidence.find((e) => e.claim === "麩胺酸（味精）讓吳郭魚吃得多");
  assert.deepEqual(ev.sources, ["X2", "X3", "X17", "X29", "X26"], "近緣種的兩篇＋同種中性的兩篇＋酸與鹽味道相反的那篇（2026-10-09；X29 於 2026-10-28、X26 於 2026-10-31 補上）");
  assert.ok(tilapia.sources.some((x) => x.id === "X2" && x.seenVia === "opened"));
});

test("添加劑頁的重點表：每樣原料都要出現、只引用存在的原料", async () => {
  const { app, html } = await loadPage();
  for (const plan of plain(app.helpers.ADDITIVES)) {
    assert.ok(Array.isArray(plan.summary) && plan.summary.length, plan.species + " 沒有重點表");
    const ids = plan.stocks.map((x) => x.id).sort();
    const used = [...new Set(plan.summary.flatMap((r) => r.stocks))].sort();
    assert.deepEqual(used, ids, plan.species + " 的重點表跟原料表對不上（新增原料要記得放進重點表）");
    for (const r of plan.summary) assert.ok(r.use && r.evidence, plan.species + " 重點表有空欄");
  }
  const tilapia = plain(app.helpers.ADDITIVES).find((p) => p.species === "福壽魚");
  assert.deepEqual(tilapia.summary[0].stocks, ["CIT", "SOR"], "T17 的兩樣");
  assert.match(html, /stackTable\(\["用在哪", "原料", "證據"\]/);
  assert.match(html, /不是已經證明有效的配方/);
});

test("魚種對照去重複：表格兩欄、黑鯛的配比留在添加劑頁、來源清單只留引用得到的", async () => {
  const { app, html } = await loadPage();
  const ref = plain(app.helpers.FISH_REF);
  const cell = (sp, g) => ref.find((f) => f.species === sp).baits.find((b) => b.group === g);
  assert.doesNotMatch(cell("黑鯛", "南極蝦").note, /1\.5 kg|3～4 小時/, "A 撒配比在添加劑頁");
  assert.doesNotMatch(cell("黑鯛", "練餌").note, /700～800 g|蛹粉/, "練餌配比在添加劑頁");
  assert.doesNotMatch(cell("福壽魚", "香甜添加").note, /冬季/, "季節的事寫在季節列");
  for (const f of ref) {
    const cited = new Set([...f.baits.flatMap((b) => b.sources), ...Object.values(f.seasons).flatMap((v) => v.sources || [])]);
    for (const x of f.sources) assert.ok(cited.has(x.id), f.species + " 的來源 " + x.id + " 沒被任何一格引用");
  }
  assert.match(html, /stackTable\(\["餌料類別", "說明"\]/);
});

test("品項庫：新增表單不收起（使用者要求，2026-10-07）、沒有照片不放灰框", async () => {
  const { html } = await loadPage();
  assert.doesNotMatch(html, /itemFormFold|form-fold/);
  assert.match(html, /<h2 id="itemFormHeading">新增品項<\/h2>/);
  assert.match(html, /item\.imageUrl \? sheetShot\(item, "shot"\) : ""/);
});

test("開餌頁的備註框有高度上限，超過在框內捲動", async () => {
  const { html } = await loadPage();
  assert.match(html, /#recipeNotes\{max-height:10em;overflow-y:auto\}/);
  // 紀錄頁的備註同一個上限；overflow 不可以是 hidden，否則超過上限的部分捲不到
  assert.match(html, /\.log-body textarea\{max-height:10em;overflow-y:auto;resize:none\}/);
});

test("添加劑頁第二輪去重複：每公斤只在原料表、加量只在實驗組表、理由只在證據等級", async () => {
  const { app } = await loadPage();
  const plans = plain(app.helpers.ADDITIVES);
  for (const plan of plans) {
    for (const x of plan.stocks) assert.doesNotMatch(x.note, /每公斤 0\.67|每公斤 0\.33|每公斤 3\.3|每公斤 500|取 37\.5|取 7\.5|取 75/, plan.species + " " + x.id + " 的說明重複了每公斤欄或實驗組的加量");
    for (const g of plan.groups) assert.doesNotMatch(g.purpose, /每公斤/, g.id + " 的「看什麼」重複了每公斤欄");
  }
  const tilapia = plans.find((p) => p.species === "福壽魚");
  assert.doesNotMatch(tilapia.stages.find((st) => st.id === "attract").base, /循紅蟲的氣味/, "紅蟲的理由在證據等級");
  assert.doesNotMatch(tilapia.stages.find((st) => st.id === "bite").base, /徐小明/, "雞肝的理由在證據等級");
});

test("魚種對照第二輪去重複：季節列講過的格子不重講，A 撒怎麼調留在添加劑頁", async () => {
  const { app } = await loadPage();
  const ref = plain(app.helpers.FISH_REF);
  const sp = (name) => ref.find((f) => f.species === name);
  const cell = (name, g) => sp(name).baits.find((b) => b.group === g);
  assert.doesNotMatch(cell("福壽魚", "果酸").note, /用在春、秋/);
  assert.doesNotMatch(cell("黑鯛", "高比重基底").note, /低霧化|米糠/);
  assert.doesNotMatch(sp("黑鯛").seasons.winter.text, /高比重/);
  assert.doesNotMatch(sp("臭肚").seasons.winter.text, /三大主角/, "藻餌格已經講");
  assert.match(cell("臭肚", "藻餌").note, /三大主角/);
  assert.doesNotMatch(sp("臭肚").seasons.spring.text, /晴天/, "食性段已經講");
});

test("品項庫第二輪去重複：添加劑品項不重抄添加劑頁的加法與依據、備註不重講重量", async () => {
  const { app } = await loadPage();
  const items = plain(app.helpers.seed()).items;
  for (const item of items.filter((i) => i.kind === "additive")) {
    assert.doesNotMatch(item.notes, /直接秤|依據：|攪溶/, item.name + " 的加法與依據在添加劑頁");
    // 已經不加的（色胺酸、味精）不在添加劑頁上了，不能再叫人去那裡找（2026-11-02）
    if (/起不加/.test(item.notes)) assert.doesNotMatch(item.notes, /添加劑頁/, item.name + " 已不加，不得指向添加劑頁");
    else assert.match(item.notes, /見添加劑頁/, item.name + " 要指得到添加劑頁");
  }
  for (const item of items) assert.doesNotMatch(item.notes, /\d ?(公斤|kg) ?裝/, item.name + " 的重量卡片上已經有");
});

test("開餌頁第二輪去重複：沒有跟按鈕同字的小標題，預設配方備註不重講組成列的克數", async () => {
  const { app, html } = await loadPage();
  assert.doesNotMatch(html, /<h3>存成配方<\/h3>/);
  const seed = plain(app.helpers.seed());
  for (const r of seed.recipes.filter((x) => x.id !== "recipe-main-allpowder")) {
    for (const row of r.items) {
      if (row.unit !== "克") continue;
      assert.ok(!r.notes.includes(row.amount + " g") && !r.notes.includes("、" + row.amount + "、"), r.title + " 的備註重講了組成列的 " + row.amount + " g");
    }
  }
});

test("T17：檸檬酸 0.1 M＋另三樣各 3 g 跟 T1 比；第二段固定 600 g 水、200 g 乾料、拌餌水起點 150 g（使用者指定，2026-10-08／10-10／10-11）", async () => {
  const { app, html } = await loadPage();
  const h = app.helpers;
  const tilapia = plain(h.ADDITIVES).find((p) => p.species === "福壽魚");
  const bite = tilapia.stages.find((st) => st.id === "bite");
  assert.equal(bite.baseGrams, 200);
  assert.match(bite.base, /魔粒 100 g＋主餌 100 g/);
  // 溶進 600 g 水（使用者實際做法，2026-10-08）；拌餌水起點 150 g、分次加到成團、最多 200 g（使用者指定，2026-10-11）
  assert.equal(bite.solutionG, 600);
  assert.equal(bite.useG, 150);
  assert.match(bite.base, /拌餌水起點 150 g、分次加到成團/);
  assert.match(bite.base, /最多加到 200 g/);
  assert.match(bite.base, /照原料特性估的/, "150 g 沒有來源，要說出來");
  assert.match(bite.base, /五組都照那個量加/, "水量每組都要一樣（2026-11-14 起主餌五組）");
  assert.match(bite.base, /未驗證/, "溶液能放多久沒有資料，要說出來");
  assert.match(bite.base, /一杯 600 g 每次用 150～200 g，可以用 3～4 次/, "用剩的留到下次（使用者，2026-10-08／10-11）");
  assert.doesNotMatch(bite.base, /正好用三次/, "每次 200 g 的舊說法不得退回");
  assert.match(plain(h.seed()).recipes.find((r) => r.id === "recipe-main-allpowder").notes, /拌餌水起點 150 g/, "預設配方的備註要跟添加劑頁一致");
  // 實驗組表已不在頁面上顯示（2026-11-02），溶液量只留在資料裡，由上面幾條斷言檢查。
  const t17 = tilapia.groups.find((g) => g.id === "T17");
  assert.equal(t17.stage, "bite");
  assert.deepEqual(t17.doses.map(([id]) => id).sort(), ["CIT", "SOR"]);
  // 檸檬酸照 X17 證實有效的 0.1 M 秤 11.5 g；山梨醇比照 0.1 M 秤 10.9 g（假設）；色胺酸、味精不加（使用者指定，2026-10-10）
  assert.deepEqual(Object.fromEntries(t17.doses), { CIT: 11.5, SOR: 10.9 });
  assert.match(bite.base, /檸檬酸秤 11\.5 g/);
  assert.match(bite.base, /D-山梨醇秤 10\.9 g/);
  assert.match(bite.base, /這是假設/, "山梨醇的濃度是假設，要說出來");
  assert.match(bite.base, /色胺酸、味精不加/, "為什麼拿掉，要說出來");
  assert.deepEqual(t17.compare, ["T1"], "實驗組只留 T17，跟基準 T1 比（2026-10-08）");
  // 濃度改用固定的 600 g 水算，不再用「假設餌的密度接近水」
  for (const claim of ["糖精鈉、D-山梨醇讓吳郭魚吞下去（只有摘要）", "劑量 0.25～1 g/kg 在安全範圍內"]) {
    assert.match(tilapia.evidence.find((e) => e.claim === claim).text, /600 g 水/);
  }
  const items = plain(h.seed()).items;
  // 實驗組不在頁面上顯示了（2026-11-02），備註不再寫組別代號，改說跟誰溶在同一杯／已經不加
  for (const id of ["item-sorbitol-noah", "item-citric-noah"]) assert.match(items.find((i) => i.id === id).notes, /同一杯/, id);
  for (const id of ["item-tryptophan-noah", "item-msg-vewong"]) assert.match(items.find((i) => i.id === id).notes, /起不加/, id);
});

test("主餌 全乾粉版：整包版（3001 g）的舊裝置換得到 200 g 版，改過的不動", async () => {
  const { app } = await loadPage();
  const h = app.helpers;
  const seed = plain(h.seed());
  const ID = "recipe-main-allpowder";
  const of = (state) => state.recipes.find((r) => r.id === ID);
  const byId = {};
  for (const item of seed.items) byId[item.id] = item;
  const fixes = plain(h.SEED_FIXES).filter((f) => f.recipeId === ID && f.id.endsWith(":3"));
  assert.deepEqual(fixes.map((f) => f.field).sort(), ["items", "notes"]);
  const makeOld = () => {
    const s = plain(h.sanitizeState(seed));
    s.appliedFixes = s.appliedFixes.filter((id) => !id.startsWith(ID));
    for (const f of fixes) of(s)[f.field] = plain(f.from[0]);
    return s;
  };
  const old = makeOld();
  assert.equal(plain(h.recipeCost(of(old), byId)).totalGrams, 3001);
  h.mergeSeed(old, seed);
  assert.deepEqual(plain(of(old).items), of(seed).items);
  assert.equal(of(old).notes, of(seed).notes);
  assert.equal(plain(h.recipeCost(of(old), byId)).totalGrams, 200);
  const edited = makeOld();
  of(edited).items[0].amount = 3;
  h.mergeSeed(edited, seed);
  assert.equal(of(edited).items[0].amount, 3, "改過的組成不動");
});

// 2026-10-09 原文核對：證據等級不能再被寫回比原文強
test("添加劑證據：色胺酸、麩胺酸同種味覺中性；黑鯛的嗅覺與味覺分開、轉述不當成同種研究", async () => {
  const { app } = await loadPage();
  const plans = plain(app.helpers.ADDITIVES);
  const tilapia = plans.find((p) => p.species === "福壽魚");
  const bream = plans.find((p) => p.species === "黑鯛");
  const ev = (plan, claim) => plan.evidence.find((e) => e.claim === claim);
  assert.deepEqual(ev(tilapia, "色胺酸、麩胺酸入口的味道是中性").sources, ["X17", "X18"]);
  assert.equal(ev(tilapia, "麩胺酸（味精）讓吳郭魚吃得多").grade, "conflicting", "近緣種有效、同種中性");
  assert.match(ev(tilapia, "檸檬酸讓吳郭魚吃得多").text, /不等於釣獲率/);
  assert.match(tilapia.sources.find((x) => x.id === "X3").title, /Zhou 1988/);
  assert.ok(!bream.evidence.some((e) => e.claim === "黑鯛聞得到胺基酸"), "C32、C33 撐不起這句");
  assert.equal(ev(bream, "黑鯛的嗅覺很靈敏").grade, "claimed");
  assert.doesNotMatch(ev(bream, "黑鯛的嗅覺很靈敏").text, /甘胺酸、脯胺酸/, "C33 原文沒有那四種胺基酸");
  assert.deepEqual(ev(bream, "黑鯛對甘胺酸、丙胺酸的味道反應強").sources, ["C32"]);
  assert.match(ev(bream, "黑鯛對甘胺酸、丙胺酸的味道反應強").text, /不能撐 A 撒/);
  assert.deepEqual(ev(bream, "甘胺酸的嗅覺反應弱、丙胺酸強（近緣種）").sources, ["X19"]);
  assert.doesNotMatch(bream.sources.find((x) => x.id === "C32").title, /書評/);
});

test("福壽魚證據：2026-10-28 核對過全文的五篇（蝦萃液、膽汁、有機酸、兩篇水解物）", async () => {
  const { app } = await loadPage();
  const tilapia = plain(app.helpers.ADDITIVES).find((p) => p.species === "福壽魚");
  const ev = (claim) => tilapia.evidence.find((e) => e.claim === claim);
  const src = (id) => tilapia.sources.find((x) => x.id === id);
  for (const id of ["X24", "X25", "X26", "X27", "X28"]) assert.equal(src(id).seenVia, "opened", id + " 是讀過全文的");
  // 蝦萃液：開口那一層，不是誘魚；上清液裡還有水溶性蛋白，不可以寫成「不需要蛋白質」
  assert.deepEqual(ev("蝦、紅蟲的水萃液讓吳郭魚吞下去").sources, ["X24"]);
  assert.match(ev("蝦、紅蟲的水萃液讓吳郭魚吞下去").text, /不是誘魚/);
  assert.match(ev("蝦、紅蟲的水萃液讓吳郭魚吞下去").text, /吃慣/, "魚每天餵活紅蟲，要說出來");
  assert.doesNotMatch(ev("蝦、紅蟲的水萃液讓吳郭魚吞下去").text, /不需要蛋白質/);
  // 膽汁那篇與蝦萃液那篇共用對照、有機酸那篇很可能跟 X17 是同一批魚：都不算獨立重複
  assert.match(ev("膽汁成分讓吳郭魚吐掉").text, /不算獨立重複/);
  assert.match(ev("山梨酸鉀、草酸讓吳郭魚吞下去").text, /不算第二次獨立驗證/);
  assert.match(ev("山梨酸鉀、草酸讓吳郭魚吞下去").text, /山梨酸（游離酸）41\.7%/);
  // 水解物：以表格為準（摘要把 12.27% 掛錯組）；水解物不等於肝粉
  assert.deepEqual(ev("豬肝水解物沒有比魚粉好吃").sources, ["X27", "X28"]);
  assert.match(ev("豬肝水解物沒有比魚粉好吃").text, /以表格為準/);
  assert.match(ev("豬肝水解物沒有比魚粉好吃").text, /水解物不等於肝粉/);
  // 實驗組清單（2026-10-28 加 T19）
  assert.deepEqual(tilapia.groups.map((g) => g.id), ["G1", "G5", "T1", "T17", "T18", "T19", "T20"]);
});

test("福壽魚證據：2026-10-28 第二輪（異構體、研討會摘要、香料與塗層）", async () => {
  const { app } = await loadPage();
  const tilapia = plain(app.helpers.ADDITIVES).find((p) => p.species === "福壽魚");
  const ev = (claim) => tilapia.evidence.find((e) => e.claim === claim);
  // 只有摘要、沒有吞食率的不可以標成文獻支持
  assert.equal(ev("砂糖、葡萄糖等多種糖讓幼魚多吃（只有摘要）").grade, "claimed");
  assert.equal(ev("多種有機酸讓成魚多吃（另一批魚，只有摘要）").grade, "claimed");
  // 甘胺酸：摘要說有效、全文說中性，要寫成分歧，而且以全文為準
  assert.equal(ev("甘胺酸讓成魚多吃嗎").grade, "conflicting");
  assert.match(ev("甘胺酸讓成魚多吃嗎").text, /全文比摘要可信/);
  // 異構體那篇跟有機酸那篇共用空白與魚
  assert.match(ev("L 型、D 型胺基酸都沒有讓吳郭魚多吃").text, /不算獨立重複/);
  // 誘魚：沒有任何買得到的東西有只靠氣味的行為證據
  assert.match(ev("市售香料、魚油塗層沒有讓吳郭魚更快過來或多吃").text, /只靠氣味/);
  assert.match(ev("市售香料、魚油塗層沒有讓吳郭魚更快過來或多吃").text, /不能算香料的效果/);
  // 實驗組清單（2026-10-28 加 T19）
  assert.deepEqual(tilapia.groups.map((g) => g.id), ["G1", "G5", "T1", "T17", "T18", "T19", "T20"]);
});

test("T19：山梨酸鉀（己二烯酸鉀）0.1 M 單獨一組跟 T1 比（使用者指定，2026-10-28）", async () => {
  const { app } = await loadPage();
  const h = app.helpers;
  const tilapia = plain(h.ADDITIVES).find((p) => p.species === "福壽魚");
  const t19 = tilapia.groups.find((g) => g.id === "T19");
  assert.equal(t19.stage, "bite");
  assert.deepEqual(t19.doses, [["KSO", 9]]);
  assert.deepEqual(t19.compare, ["T1"]);
  // 0.1 M：9.0 g ÷ 150.22（PubChem）÷ 0.6 L
  assert.ok(Math.abs(9 / 150.22 / 0.6 - 0.1) < 0.001);
  const kso = tilapia.stocks.find((x) => x.id === "KSO");
  assert.match(kso.name, /己二烯酸鉀/);
  assert.match(kso.note, /不是「己二烯酸」/, "買錯成酸形式會反效果，要說出來");
  // 2026-11-05 買了、11-08 收貨（使用者確認）
  assert.match(kso.note, /2026-11-05 向若亞方舟買了 1 kg \$266/);
  assert.doesNotMatch(kso.note, /還沒買/);
  assert.match(kso.made, /單獨一杯/);
  // 證據只有一批魚、共用空白，要說出來
  assert.match(t19.purpose, /只有一批成魚/);
  assert.ok(tilapia.summary.some((row) => row.stocks.includes("KSO")));
  // 每公斤欄：以拌餌水起點 150 g 計，9 g × 150／600 ＝ 2.25 g 進到 200 g 乾料
  assert.equal(h.stockPerKgText(plain(h.stockPerKg(tilapia)).KSO), "主餌乾料 11.25 g");
});

test("實驗組編號不可以跟任何魚種、任何頁的來源編號撞名（臭肚來源 T1–T6 改為 R1–R6，2026-10-28）", async () => {
  const { app } = await loadPage();
  const h = app.helpers;
  const sourceIds = new Set([
    ...plain(h.FISH_REF).flatMap((f) => f.sources.map((s) => s.id)),
    ...plain(h.ADDITIVES).flatMap((p) => p.sources.map((s) => s.id))
  ]);
  for (const plan of plain(h.ADDITIVES)) {
    for (const g of plan.groups) assert.ok(!sourceIds.has(g.id), plan.species + " 的 " + g.id + " 跟來源編號撞名");
  }
  const chou = plain(h.FISH_REF).find((f) => f.species === "臭肚");
  assert.deepEqual(chou.sources.map((s) => s.id), ["R1", "R2", "R3", "R4", "R5", "R6"]);
});

test("證據等級的標題講的是研究結果，不是購買建議；每公斤欄要說出用哪個水量算（2026-10-31）", async () => {
  const { app } = await loadPage();
  const plans = plain(app.helpers.ADDITIVES);
  // 頁面自稱「不給任何開餌建議」，證據標題不可以寫成「不必買」這種結論
  for (const p of plans) for (const e of p.evidence) assert.doesNotMatch(e.claim, /不必買|該買|必買/, p.species + "：" + e.claim);
  const tilapia = plans.find((p) => p.species === "福壽魚");
  assert.ok(tilapia.evidence.some((e) => e.claim === "DMPT、甜菜鹼沒有讓吳郭魚多吃（一篇摘要）"));
  // 拌餌水是「起點、分次加」，每公斤欄只能用起點算，要說出來
  assert.match(tilapia.stages.find((s) => s.id === "attract").base, /每公斤欄以起點 650 g 計/);
  assert.match(tilapia.stages.find((s) => s.id === "bite").base, /原料表的每公斤欄算的就是這個量/);
  assert.match(plans.find((p) => p.species === "黑鯛").stages.find((s) => s.id === "attract").base, /每公斤欄以這個起點計/);
});

test("證據強弱排名：兩個魚種都有、開口與靠過來分開、來源與品項都對得上（2026-10-31）", async () => {
  const { app, html } = await loadPage();
  const h = app.helpers;
  const seedIds = new Set(plain(h.seed()).items.map((i) => i.id));
  for (const plan of plain(h.ADDITIVES)) {
    assert.ok(plan.ranking, plan.species + " 要有排名");
    assert.deepEqual(plan.ranking.layers.map((l) => l.layer), ["開口（味覺）", "靠過來（嗅覺）"], plan.species + " 兩層要分開");
    assert.match(plan.ranking.note, /不是使用建議/, "排名不可以變成建議");
    const srcIds = new Set(plan.sources.map((s) => s.id));
    for (const layer of plan.ranking.layers) {
      assert.ok(layer.rows.length > 0);
      for (const row of layer.rows) {
        assert.ok(row.sources.length > 0, plan.species + " " + row.name + " 沒有來源");
        for (const id of row.sources) assert.ok(srcIds.has(id), plan.species + " " + row.name + " 引用了不存在的來源 " + id);
        for (const id of row.itemIds) assert.ok(seedIds.has(id), plan.species + " " + row.name + " 指向不存在的品項 " + id);
      }
    }
  }
  // 黑鯛開口那一層全部是真鯛的資料，要說出來
  const bream = plain(h.ADDITIVES).find((p) => p.species === "黑鯛");
  assert.match(bream.ranking.note, /沒有任何單一物質的吞食數據/);
  for (const row of bream.ranking.layers[0].rows) assert.match(row.level, /近緣種真鯛/, row.name);
  // 品項庫欄位照當下的品項庫判斷，所以品項一變要重畫添加劑頁
  assert.match(html, /function renderItems\(\) \{\s*\/\*[^*]*\*\/\s*renderAdditives\(\);/);
});

test("排名表與證據等級不能各說各話：濃度、分歧、酸與鈉鹽都要交代（2026-10-31）", async () => {
  const { app } = await loadPage();
  const plans = plain(app.helpers.ADDITIVES);
  const tilapia = plans.find((p) => p.species === "福壽魚");
  const bream = plans.find((p) => p.species === "黑鯛");
  // 2026-11-02 起排名表不列沒效果的原料（使用者指定）；中性的細節留在證據等級
  const ev = (c) => tilapia.evidence.find((e) => e.claim === c);
  assert.match(ev("色胺酸、麩胺酸入口的味道是中性").text, /0\.01 M/, "色胺酸、麩胺酸的中性只在 0.01 M");
  assert.equal(ev("甘胺酸讓成魚多吃嗎").grade, "conflicting");
  // 味精是麩胺酸鈉，研究測的是麩胺酸：證據等級與黑鯛排名都要說
  assert.match(tilapia.evidence.find((e) => e.claim === "麩胺酸（味精）讓吳郭魚吃得多").text, /味精本身沒有人測過/);
  assert.match(bream.ranking.layers[0].rows.find((r) => r.name === "L-麩胺酸").result, /味精本身沒有人測過/);
});

test("黑鯛 2026-11-02 複查：真鯛 18 種胺基酸表、味覺與嗅覺的相關、同一原料不得在排名表出現兩次", async () => {
  const { app } = await loadPage();
  const bream = plain(app.helpers.ADDITIVES).find((p) => p.species === "黑鯛");
  const ev = (c) => bream.evidence.find((e) => e.claim === c);
  for (const id of ["X43", "X44", "X45", "X46", "X47", "X48"]) assert.ok(bream.sources.some((s) => s.id === id && s.seenVia === "opened"), id);
  assert.match(ev("18 種胺基酸裡只有 4 種讓真鯛咬餌（近緣種）").text, /脯胺酸、麩胺酸、甲硫胺酸/);
  assert.match(ev("真鯛吃不吃跟味覺相關，跟嗅覺幾乎無關（近緣種）").text, /原文沒讀到/, "二手轉述要說出來");
  assert.match(ev("被釣過的真鯛從吞下改成只咬（近緣種）").text, /未經同儕審查/);
  // 排名表：同一種胺基酸只能出現在一列，研究結果相反時寫在那一列裡
  const names = bream.ranking.layers[0].rows.flatMap((r) => r.name.replace(/等$/, "").split("、"));
  for (const aa of ["L-脯胺酸", "L-麩胺酸", "L-色胺酸"]) {
    const n = names.filter((x) => x.trim() === aa).length;
    assert.ok(n <= 1 || aa !== "L-麩胺酸", aa + " 出現 " + n + " 次");
  }
  assert.match(bream.ranking.layers[0].rows.find((r) => r.name === "L-麩胺酸").result, /兩份研究相反/);
  const tilapia = plain(app.helpers.ADDITIVES).find((p) => p.species === "福壽魚");
  assert.match(tilapia.evidence.find((e) => e.claim.startsWith("釣獲量主要看釣點")).text, /不是餌料對照試驗/);
});

test("排名表的評級寫法一致：一律用文字，原文符號放括號；麩胺酸不再標成味精（2026-11-02）", async () => {
  const { app } = await loadPage();
  const plans = plain(app.helpers.ADDITIVES);
  const bream = plans.find((p) => p.species === "黑鯛");
  const rows = bream.ranking.layers[0].rows;
  const row = (n) => rows.find((r) => r.name === n);
  assert.match(row("L-丙胺酸").result, /^最強一級（原文「卅」）/);
  // 纈胺酸 2026-11-05 買了，回到排名表；同一級不可以一個寫卅、一個寫 +++
  assert.match(row("L-纈胺酸").result, /^最強一級（原文「卅」）/);
  assert.match(bream.ranking.note, /卅（＝\+\+\+）/, "要有符號對照");
  for (const r of rows) assert.doesNotMatch(r.result, /^[+±−]|（\+\+\+）/, r.name + " 不可以只寫符號");
  const tilapia = plans.find((p) => p.species === "福壽魚");
  assert.ok(tilapia.ranking.layers[0].rows.every((r) => !/麩胺酸（味精）/.test(r.name)), "研究測的是麩胺酸，名稱不標味精");
});

test("排名表有效果大小一欄，每一列都要填，吳郭魚的數字要算得回來（2026-11-02）", async () => {
  const { app, html } = await loadPage();
  const plans = plain(app.helpers.ADDITIVES);
  for (const p of plans) for (const L of p.ranking.layers) for (const r of L.rows) assert.ok(r.effect && r.effect.length > 0, p.species + " " + r.name + " 沒有效果大小");
  // 2026-11-08 起只畫品項庫裡有的列，「品項庫」那一欄每列都是「有」，拿掉
  assert.match(html, /stackTable\(\["排名", "原料", "研究結果", "效果大小", "依據"\]/);
  const t = plans.find((p) => p.species === "福壽魚").ranking.layers[0].rows;
  const eff = (n) => t.find((r) => r.name === n || r.rank === n).effect;
  // 吞下率減空白組，四捨五入到整數百分點
  assert.match(eff("蝦的水萃液"), new RegExp("\\+" + Math.round(100 - 45.2)));
  assert.match(eff("L-半胱胺酸 0.1 M"), new RegExp("幼魚 \\+" + Math.round(99 - 63.5) + "、成魚 \\+" + Math.round(91 - 63)));
  assert.match(eff("檸檬酸 0.1 M"), /幼魚 \+25、成魚 \+14（另一篇成魚 \+15）/);
  assert.equal(Math.round(78.1 - 63), 15);
});

test("排名表只列有效果的原料：中性、拒吃、無效、弱都不放（使用者指定，2026-11-02）", async () => {
  const { app } = await loadPage();
  for (const p of plain(app.helpers.ADDITIVES)) {
    for (const L of p.ranking.layers) for (const r of L.rows) assert.ok(!["中性", "拒吃", "無效", "弱"].includes(r.rank), p.species + " 排名表還有「" + r.rank + "」列");
    // 證據等級區塊不在頁面上顯示了（2026-11-02），說明不得再指向它
    assert.match(p.ranking.note, /沒有效果或會拒吃的原料不列在這裡。/);
    assert.doesNotMatch(p.ranking.note, /留在證據等級/);
  }
  // 拿掉的研究結果仍在證據等級
  const tilapia = plain(app.helpers.ADDITIVES).find((p) => p.species === "福壽魚");
  assert.ok(tilapia.evidence.some((e) => e.claim === "膽汁成分讓吳郭魚吐掉"));
  assert.match(tilapia.evidence.find((e) => e.claim === "山梨酸鉀、草酸讓吳郭魚吞下去").text, /山梨酸（游離酸）41\.7%/);
});

// 實驗組、證據等級、來源三種區塊不在頁面上顯示之後（2026-11-02），畫面上與存進裝置的文字
// 都不得再引用只在那些區塊裡才查得到的東西：組別代號（T17、M4…）、來源編號（X1、B3…）、
// 「見證據等級」「第二段」。查得到的對象不在畫面上，留著只會讓人找不到。
test("添加劑頁可見文字與預設備註不引用已不顯示的組別、來源、證據等級", async () => {
  const { app } = await loadPage();
  const h = app.helpers;
  const CODE = /(?<![A-Za-z0-9])(?:[TGMK]\d{1,2}|X\d{1,2}|[BCRS]\d{1,2})(?![0-9])/;
  const HIDDEN = /證據等級|第[一二]段|實驗組/;
  for (const p of plain(h.ADDITIVES)) {
    const visible = [p.base, p.ranking.note];
    for (const r of p.summary || []) visible.push(r.use, r.evidence);
    for (const L of p.ranking.layers) for (const r of L.rows) visible.push(r.name, r.result, r.effect || "", r.level);
    for (const s of p.stocks) visible.push(s.name, s.smell || "", s.made, s.note || "");
    for (const text of visible) {
      assert.doesNotMatch(text, CODE, p.species + "：" + text.slice(0, 40));
      assert.doesNotMatch(text.replace(/先比證據強弱/, ""), /見證據等級|留在證據等級|第[一二]段/, p.species + "：" + text.slice(0, 40));
    }
  }
  const seed = plain(h.seed());
  for (const o of [...seed.items, ...seed.recipes]) {
    assert.doesNotMatch(o.notes, CODE, o.id + " 備註還有代號");
    assert.doesNotMatch(o.notes, HIDDEN, o.id + " 備註還指向不顯示的區塊");
  }
  // 已存過的裝置靠 SEED_FIXES 換過去：每一筆新更正的 from 都是上一版的預設值
  const fixes = plain(h.SEED_FIXES);
  for (const id of ["item-cysteine-noah", "item-glycine-noah", "recipe-main-allpowder", "recipe-blackbream-paste"]) {
    const mine = fixes.filter((f) => (f.itemId || f.recipeId) === id && f.field === "notes");
    assert.ok(mine.some((f) => f.from.some((old) => CODE.test(old) || HIDDEN.test(old))), id + " 要有一筆更正接得住帶代號的舊備註");
  }
});

// 2026-11-02 複查：排名表的每一列都要放在對的層、效果欄講的是同一種量
test("排名表複查：蝦粉是近距離吞食不是誘魚、弱的不列", async () => {
  const { app } = await loadPage();
  const plans = plain(app.helpers.ADDITIVES);
  const tilapia = plans.find((p) => p.species === "福壽魚"), bream = plans.find((p) => p.species === "黑鯛");
  const [tBite, tSmell] = tilapia.ranking.layers, [bBite, bSmell] = bream.ranking.layers;
  // X20 自己說只能當近距離偏好、不是遠距誘魚證據，所以不在「靠過來」
  assert.ok(!tSmell.rows.some((r) => /魚粉/.test(r.name)));
  // 2026-11-08 起只列品項庫裡有的：魚粉沒買，那一列只留蝦粉
  const meal = tBite.rows.find((r) => r.name === "蝦粉（做成原料粒）");
  assert.match(meal.effect, /對照飼料 8\.3 顆/, "要說出比的是什麼");
  assert.match(meal.effect, /不是百分點/);
  assert.equal(Math.round((37.5 / 8.3) * 10) / 10, 4.5);
  assert.match(meal.result, /約是對照的 4\.5 倍/);
  // 效果欄是「比空白高多少」，絕對吞食率不能當效果大小
  assert.doesNotMatch(tBite.rows.find((r) => r.name === "D-山梨醇、L-纈胺酸").effect, /^超過 85%/);
  // 排名數字連續
  for (const L of [...tilapia.ranking.layers, ...bream.ranking.layers]) {
    const nums = L.rows.map((r) => r.rank).filter((r) => /^\d+$/.test(r));
    // 從 1 起、不跳號（同一級可以並列，例如黑鯛的丙胺酸與纈胺酸都是 2）
    assert.equal(nums[0], "1", L.layer);
    for (let i = 1; i < nums.length; i += 1) assert.ok(+nums[i] - +nums[i - 1] <= 1 && +nums[i] >= +nums[i - 1], L.layer + " 跳號：" + nums.join(","));
  }
  // 纈胺酸與丙胺酸同為最強一級：並列第 1，纈胺酸排前面（同一張圖讀數 45 對 38 次）
  const v = bBite.rows.find((r) => r.name === "L-纈胺酸"), a = bBite.rows.find((r) => r.name === "L-丙胺酸");
  assert.equal(v.rank, "1"); assert.equal(a.rank, "1");
  assert.ok(bBite.rows.indexOf(v) < bBite.rows.indexOf(a));
  // 精胺酸（原文 −～±）、甘胺酸的嗅覺（近緣種最弱的一群）都是弱，照「弱的不列」拿掉；資料仍在證據等級
  assert.ok(!bBite.rows.some((r) => r.name === "L-精胺酸"));
  assert.ok(!bSmell.rows.some((r) => r.name === "甘胺酸"));
  assert.ok(bream.evidence.some((e) => e.claim === "甘胺酸的嗅覺反應弱、丙胺酸強（近緣種）"));
  // 練餌備註：蝦粉：麵粉跟日本教學頁同比例，不可以寫成沒有來源
  const paste = plain(app.helpers.seed()).recipes.find((r) => r.id === "recipe-blackbream-paste");
  assert.doesNotMatch(paste.notes, /沒有來源給過/);
  assert.match(paste.notes, /75：55（1：0\.73）/);
  assert.ok(Math.abs(55 / 75 - 0.733) < 0.001);
  // 魚種對照原本叫人去添加劑頁看比例，那些段落已不在頁面上；改指向開餌頁的預設配方，名稱要真的存在
  const fishText = JSON.stringify(plain(app.helpers.FISH_REF));
  assert.doesNotMatch(fishText, /見添加劑頁/);
  const titles = plain(app.helpers.seed()).recipes.map((r) => r.title);
  for (const [, title] of fishText.matchAll(/預設配方「([^」]+)」/g)) assert.ok(titles.includes(title), title);
});

// 2026-11-02 原料資料複查：成分照若亞方舟商品頁（開過）的小包裝規格寫，0.1% 菊苣纖維不能漏
test("原料資料：若亞方舟品項的成分、效期與己二烯酸鉀規格照商品頁", async () => {
  const { app } = await loadPage();
  const h = app.helpers;
  const items = plain(h.seed()).items;
  const ing = (id) => items.find((i) => i.id === id).ingredients;
  for (const id of ["item-sorbitol-noah", "item-tryptophan-noah", "item-cysteine-noah", "item-alanine-noah", "item-glycine-noah"]) {
    assert.match(ing(id), /99\.9%.*菊苣纖維 0\.1%/, id + " 的成分要寫出 0.1% 菊苣纖維");
  }
  assert.match(ing("item-citric-noah"), /菊苣纖維（商品頁沒標比例）/);
  assert.match(items.find((i) => i.id === "item-sorbitol-noah").notes, /效期只有 1 年/);
  const tilapia = plain(h.ADDITIVES).find((p) => p.species === "福壽魚");
  const stock = (id) => tilapia.stocks.find((s) => s.id === id);
  assert.match(stock("CIT").note, /沒標比例/);
  assert.match(stock("KSO").note, /1 kg \$266（顆粒/);
  // 舊裝置：成分還是舊預設值就換，檸檬酸原本沒成分、靠補空欄位帶過去
  const seed = plain(h.seed());
  const old = plain(h.sanitizeState(seed));
  old.appliedFixes = [];
  old.items.find((i) => i.id === "item-sorbitol-noah").ingredients = "D-山梨糖醇";
  old.items.find((i) => i.id === "item-citric-noah").ingredients = "";
  h.mergeSeed(old, seed);
  assert.equal(old.items.find((i) => i.id === "item-sorbitol-noah").ingredients, ing("item-sorbitol-noah"));
  assert.equal(old.items.find((i) => i.id === "item-citric-noah").ingredients, ing("item-citric-noah"));
});

// 只比品項庫裡有的原料（使用者指定，2026-11-08）：不同研究的百分比不排名次
test("排名表只比品項庫裡有的原料，名次只給同一篇、同一批魚可以比的列", async () => {
  const { app, html } = await loadPage();
  const h = app.helpers;
  const plans = plain(h.ADDITIVES);
  const seedIds = new Set(plain(h.seed()).items.map((i) => i.id));
  for (const p of plans) for (const L of p.ranking.layers) for (const r of L.rows) {
    assert.ok(r.itemIds.length && r.itemIds.every((id) => seedIds.has(id)), p.species + " " + r.name + " 不是品項庫裡有的原料");
  }
  const tilapia = plans.find((p) => p.species === "福壽魚"), bream = plans.find((p) => p.species === "黑鯛");
  const numbered = (L) => L.rows.filter((r) => /^\d+$/.test(r.rank));
  // 吳郭魚：有名次的列都跟檸檬酸同一篇（半胱胺酸在 X17、己二烯酸鉀在 X26），兩者彼此沒比過所以並列；
  // 其餘不同研究的一律「—」（2026-11-08 己二烯酸鉀收貨後加入）
  const tN = numbered(tilapia.ranking.layers[0]);
  assert.deepEqual(tN.map((r) => r.name + r.rank), ["山梨酸鉀（己二烯酸鉀）0.1 M1", "L-半胱胺酸 0.1 M1", "檸檬酸 0.1 M2"]);
  const citric = tN.find((r) => r.name === "檸檬酸 0.1 M");
  for (const r of tN) assert.ok(r.sources.some((s) => citric.sources.includes(s)), r.name + " 要跟檸檬酸同一篇");
  for (const r of tilapia.ranking.layers[0].rows.filter((r) => r.rank === "—")) assert.ok(!r.sources.some((s) => ["X17", "X26"].includes(s)), r.name);
  assert.ok(!tilapia.ranking.layers[0].rows.some((r) => /糖精|蔗糖/.test(r.name)), "沒買的不列");
  assert.match(tilapia.ranking.note, /兩樣沒有在同一篇比過，所以並列第 1/);
  assert.match(tN[0].effect, new RegExp("\\+" + Math.round(97.1 - 63) + "（同一篇的檸檬酸 \\+" + Math.round(78.1 - 63) + "）"));
  assert.match(tilapia.ranking.layers[0].rows.find((r) => r.name === "蝦的水萃液").effect, /不能比/);
  // 黑鯛：有名次的兩列都在伊奈研究室同一張表（X43）
  const bN = numbered(bream.ranking.layers[0]);
  assert.deepEqual(bN.map((r) => r.name + r.rank), ["L-纈胺酸1", "L-丙胺酸1", "甘胺酸2"]);
  for (const r of bN) assert.ok(r.sources.includes("X43"), r.name);
  for (const p of plans) {
    assert.match(p.ranking.note, /只列你品項庫裡有的原料/);
    assert.doesNotMatch(p.ranking.note, /品項庫那一欄/);
  }
  // 渲染：品項刪掉那一列就不畫，名次重新從 1 編、並列仍並列、「—」不動
  const rows = [
    { rank: "1", name: "a", itemIds: ["x"] }, { rank: "1", name: "b", itemIds: ["y"] },
    { rank: "2", name: "c", itemIds: ["y"] }, { rank: "—", name: "d", itemIds: ["y"] }, { rank: "3", name: "e", itemIds: ["z"] }
  ];
  assert.deepEqual(plain(h.ownedRankingRows(rows, { y: true })).map((r) => r.name + r.rank), ["b1", "c2", "d—"]);
  assert.deepEqual(plain(h.ownedRankingRows(rows, { x: true, z: true })).map((r) => r.name + r.rank), ["a1", "e2"]);
  assert.match(html, /ownedRankingRows\(layer\.rows, owned\)/);
});

// 原料表的「每杯多少錢」照品項庫現在的價格算，不寫死（使用者指定，2026-11-10）
test("原料表每杯多少錢：一杯＝一組溶的那杯水，價格跟著品項庫，品項沒了就說算不出來", async () => {
  const { app, html } = await loadPage();
  const h = app.helpers;
  const items = plain(h.seed()).items;
  const plans = plain(h.ADDITIVES);
  for (const p of plans) {
    for (const s of p.stocks) assert.ok(items.some((i) => i.id === s.itemId), p.species + " " + s.name + " 要對到品項庫的品項");
    for (const st of p.stages) assert.ok(st.cupLabel, p.species + " " + st.id + " 要有杯子名稱");
  }
  const price = (id) => { const it = items.find((i) => i.id === id); return it.unitPrice / it.packWeightG; };
  const tilapia = plans.find((p) => p.species === "福壽魚"), bream = plans.find((p) => p.species === "黑鯛");
  const t = plain(h.stockCupCost(tilapia, items));
  // 定義性檢查：每一份都等於 克數 × 品項庫的單價
  for (const cup of t.cups) for (const part of cup.parts) {
    const stock = tilapia.stocks.find((s) => s.name === part.name);
    assert.ok(Math.abs(part.cost - part.grams * price(stock.itemId)) < 1e-9, part.name);
  }
  assert.equal(h.cupCostText(t.byStock.KSO), "主餌那杯 9 g $2.4");
  assert.equal(h.cupCostText(t.byStock.CYS), "底餌那杯 16.7 g $27.1；主餌那杯 10 g $16.2");
  const t17 = t.cups.find((c) => c.parts.length === 2);
  assert.equal(Math.round(t17.cost * 10) / 10, 3.3, "檸檬酸＋山梨醇那杯合計");
  const b = plain(h.stockCupCost(bream, items));
  assert.deepEqual(b.cups.map((c) => c.label + Math.round(c.cost * 10) / 10), ["A 撒12.2", "練餌6.1", "練餌15.7"]);
  // 品項刪掉就算不出來，不可以當 0
  const missing = plain(h.stockCupCost(tilapia, items.filter((i) => i.id !== "item-cysteine-noah")));
  assert.match(h.cupCostText(missing.byStock.CYS), /算不出來/);
  assert.equal(missing.cups.find((c) => c.parts[0].name === "L-半胱胺酸鹽酸鹽").cost, null);
  assert.match(html, /stockCupCost\(plan, state\.items\)/, "畫面用的是品項庫現在的價格");
});

test("每杯合計的水寫對：A 撒那杯是 1,200 cc 海水", async () => {
  const { app } = await loadPage();
  const h = app.helpers;
  const bream = plain(h.ADDITIVES).find((p) => p.species === "黑鯛");
  const cups = plain(h.stockCupCost(bream, plain(h.seed()).items)).cups;
  assert.deepEqual(cups.map((c) => c.water), ["1,200 cc 海水", "600 g 水", "600 g 水"]);
});

// 2026-11-10 複查：說明句講的列數要跟真正有名次的列數一致（己二烯酸鉀加入後變三列，「那兩列」沒跟著改）
test("排名表說明的列數跟有名次的列一致；蝦粉列只對到乾粉；加乘列含纈胺酸", async () => {
  const { app } = await loadPage();
  const plans = plain(app.helpers.ADDITIVES);
  const tilapia = plans.find((p) => p.species === "福壽魚"), bream = plans.find((p) => p.species === "黑鯛");
  const ZH = ["零", "一", "兩", "三", "四", "五", "六"];
  const tRows = tilapia.ranking.layers[0].rows;
  const n = tRows.filter((r) => /^\d+$/.test(r.rank)).length;
  assert.match(tilapia.ranking.note, new RegExp("排名次的那" + ZH[n] + "列"));
  assert.match(tRows.find((r) => r.name === "蝦的水萃液").effect, new RegExp("上面" + ZH[n] + "列"));
  assert.ok(!tRows.find((r) => r.name === "蝦粉（做成原料粒）").itemIds.includes("item-krill-block"), "冷凍蝦磚不是乾粉");
  assert.match(bream.ranking.layers[0].rows.find((r) => r.rank === "加乘").result, /纈胺酸/);
});

// 2026-12-23 重讀論文 PDF：摘要與表 5 一致，討論段有一句寫反，以表格為準；句尾標點完整
test("誘食證據：酵母兩組的數字照論文表 5、黑鯛秋冬那條句子收尾", async () => {
  const { app } = await loadPage();
  const plans = plain(app.helpers.ADDITIVES);
  const yeast = plans.find((p) => p.species === "福壽魚").evidence.find((e) => e.claim === "酵母抽出物沒有讓吳郭魚多吃");
  assert.match(yeast.text, /酵母抽出物 71\.1%、全酵母 66\.6%/);
  assert.doesNotMatch(yeast.text, /待再核/);
  for (const p of plans) for (const e of p.evidence) assert.doesNotMatch(e.text, /[；，、]$/, p.species + "「" + e.claim + "」句子沒收尾");
});

// 依使用者買的原料加入調配（2026-11-14）：L-纈胺酸是唯一還沒排進任何一杯的
test("L-纈胺酸加入調配：吳郭魚主餌單獨一杯 0.1 M、黑格練餌另一杯跟甘胺酸＋丙胺酸比", async () => {
  const { app } = await loadPage();
  const h = app.helpers;
  const plans = plain(h.ADDITIVES);
  const tilapia = plans.find((p) => p.species === "福壽魚"), bream = plans.find((p) => p.species === "黑鯛");
  const t20 = tilapia.groups.find((g) => g.id === "T20");
  assert.deepEqual(t20.doses, [["VAL", 7]]);
  assert.deepEqual(t20.compare, ["T1"]);
  assert.ok(Math.abs(7 / 117.15 / 0.6 - 0.1) < 0.002, "7.0 g 溶進 600 g 水約 0.1 M");
  const k3 = bream.groups.find((g) => g.id === "K3");
  assert.deepEqual(k3.doses, [["GLY", 6], ["ALA", 6], ["VAL", 6]]);
  assert.deepEqual(k3.compare, ["K2"], "跟 K2 比才看得出纈胺酸多加的那一份");
  assert.ok(6 / 117.15 / 0.6 > 0.044, "高於真鯛纈胺酸有效的濃度");
  for (const p of [tilapia, bream]) assert.equal(p.stocks.find((s) => s.id === "VAL").itemId, "item-valine-noah");
  // 每個買了、還在用的添加劑都至少進了一杯；不用的只有同種試驗沒效果的色胺酸與味精
  const used = new Set(plans.flatMap((p) => p.groups.flatMap((g) => g.doses.map(([id]) => p.stocks.find((s) => s.id === id).itemId))));
  const additives = plain(h.seed()).items.filter((i) => i.kind === "additive").map((i) => i.id);
  assert.deepEqual(additives.filter((id) => !used.has(id)).sort(), ["item-msg-vewong", "item-tryptophan-noah"]);
  // 品項備註跟著改，舊裝置靠 SEED_FIXES 換過去
  const item = plain(h.seed()).items.find((i) => i.id === "item-valine-noah");
  assert.doesNotMatch(item.notes, /還沒排進/);
  assert.ok(plain(h.SEED_FIXES).some((f) => f.id === "item-valine-noah:notes:1"));
});

// 2026-11-14 複查：纈胺酸兩個魚種的證據強度不同，要說清楚
test("纈胺酸：吳郭魚是本種摘要（含 0.1 M 那份）、黑格只有近緣種且要說魚種差異", async () => {
  const { app } = await loadPage();
  const plans = plain(app.helpers.ADDITIVES);
  const tilapia = plans.find((p) => p.species === "福壽魚"), bream = plans.find((p) => p.species === "黑鯛");
  const row = tilapia.ranking.layers[0].rows.find((r) => /纈胺酸/.test(r.name));
  assert.ok(row.sources.includes("X30"), "纈胺酸 0.1 M 那份研討會摘要要列進依據");
  assert.match(row.level, /本種、只有摘要/);
  assert.doesNotMatch(row.result, /也沒寫用了多少濃度/, "研討會摘要寫了 0.1 M，不可以說沒寫濃度");
  const bv = bream.stocks.find((s) => s.id === "VAL");
  assert.match(bv.note, /黑鯛本種沒有資料/);
  assert.match(bv.note, /依魚種而異/);
  for (const r of bream.ranking.layers[0].rows.filter((r) => /纈胺酸/.test(r.name))) assert.match(r.level, /近緣種/);
});

// 2026-11-14 全頁複查：加了纈胺酸那杯之後，「不跟哪些杯子混」不能再點名舊的幾杯；練餌三組都要講到怎麼倒
test("單獨一杯的原料不點名其他杯（杯數會變）；黑格練餌三組都說得出倒哪一杯", async () => {
  const { app } = await loadPage();
  const plans = plain(app.helpers.ADDITIVES);
  const tilapia = plans.find((p) => p.species === "福壽魚"), bream = plans.find((p) => p.species === "黑鯛");
  for (const id of ["CYS", "KSO", "VAL"]) assert.match(tilapia.stocks.find((s) => s.id === id).made, /不跟其他杯子混/, id);
  const bite = bream.stages.find((s) => s.id === "bite").base;
  for (const g of bream.groups.filter((g) => g.stage === "bite")) assert.match(bite, new RegExp(g.id + " "), g.id + " 要寫怎麼倒");
  assert.ok(Math.abs(0.75 / 117.15 / 0.085 - 0.075) < 0.002 && Math.abs(0.75 / 117.15 / 0.11 - 0.058) < 0.002);
});

// 2026-12-23：頁面叫人去「怎麼加」看一杯能用幾次，那一欄卻沒寫；也沒說用剩的怎麼放
test("每一杯都寫得出用幾次或何時倒掉，單次秤量跟整杯同濃度；山梨酸鉀寫明不能碰酸", async () => {
  const { app, html } = await loadPage();
  const plans = plain(app.helpers.ADDITIVES);
  const made = (species, id) => plans.find((p) => p.species === species).stocks.find((s) => s.id === id).made;
  for (const id of ["CIT", "KSO", "VAL"]) assert.match(made("福壽魚", id), /一杯用 3～4 次/, id);
  assert.match(made("福壽魚", "CYS"), /當天溶、當天用完/);
  for (const id of ["GLY", "VAL"]) assert.match(made("黑鯛", id), /每次倒 75 cc，一杯 8 次/, id);
  assert.match(made("黑鯛", "GLY"), /用剩的倒掉/);
  assert.equal(600 / 75, 8);
  const tilapia = plans.find((p) => p.species === "福壽魚");
  const dose = Object.fromEntries(tilapia.groups.filter((g) => g.stage === "bite").flatMap((g) => g.doses));
  const small = { CIT: /檸檬酸 ([\d.]+) g＋/, SOR: /山梨醇 ([\d.]+) g 在 200 g/, CYS: /只溶 ([\d.]+) g 在 200 g/, KSO: /只溶 ([\d.]+) g 在 200 g/, VAL: /只溶 ([\d.]+) g 在 200 g/ };
  for (const [id, re] of Object.entries(small)) {
    const grams = Number(made("福壽魚", id === "SOR" ? "CIT" : id).match(re)[1]);
    assert.ok(Math.abs(grams / 200 / (dose[id] / 600) - 1) < 0.02, id + " 單次秤量要跟整杯同濃度");
  }
  assert.match(made("福壽魚", "KSO"), /不要碰到檸檬酸或半胱胺酸鹽酸鹽/);
  assert.match(tilapia.stocks.find((s) => s.id === "KSO").note, /變回山梨酸/);
  assert.match(html, /用剩的溶液密封冷藏、儘快用完；混濁、長白色東西或有怪味就整杯倒掉/);
  // 同樣只有摘要的兩樣，證據等級要一致
  for (const name of ["D-山梨醇", "L-纈胺酸"]) assert.equal(tilapia.evidence.find((e) => e.claim.includes(name + "讓")).grade, "claimed", name);
});

test("黑鯛有一篇本種味覺攝食研究，但沒有測單一胺基酸", async () => {
  const { app } = await loadPage();
  const bream = plain(app.helpers.ADDITIVES).find((a) => a.species === "黑鯛");
  const e = bream.evidence.find((x) => x.sources.includes("X50"));
  assert.equal(e.grade, "claimed", "只讀到摘要，不能標成已證實");
  assert.match(e.text, /只讀到摘要/);
  assert.match(e.text, /沒有提到測任何單一胺基酸/);
  assert.doesNotMatch(JSON.stringify(bream), /黑鯛沒有味覺研究/);
});
