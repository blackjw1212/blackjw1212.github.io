import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

// 主 script 必須是最後一個、且緊貼 </body>，否則這個正則抓不到。靜態契約有同一條斷言。
async function loadPage() {
  const htmlPath = fileURLToPath(new URL("../../sonar/index.html", import.meta.url));
  const html = await readFile(htmlPath, "utf8");
  const script = html.match(/<script>((?:(?!<\/script>)[\s\S])*)<\/script>\s*<\/body>/)?.[1];
  assert.ok(script, "sonar 頁的行內 script 應該存在且緊貼 </body>");
  const window = { __SONAR_SKIP_AUTO_INIT__: true };
  const context = vm.createContext({
    console,
    document: { getElementById: () => null, addEventListener() {}, readyState: "complete" },
    setTimeout,
    URL,
    window,
  });
  vm.runInContext(script, context, { filename: "sonar/index.html" });
  return { app: context.window.SonarApp, html };
}

const plain = (value) => JSON.parse(JSON.stringify(value));

// 合成一張 2D 聲納畫面：藍色水層背景、底下一段連續的強回波（海底），
// 可以在指定深度比例放一塊回波。只畫最右邊那條也夠，但整張畫才像真的。
const WATER = [20, 60, 140];
const BOTTOM = [230, 170, 40];
const ECHO = [240, 220, 60];
function sonarImage({ width = 80, height = 200, bottomFrac = 0.75, echoes = [], noise = 0, rows = [] } = {}) {
  const data = new Uint8ClampedArray(width * height * 4);
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let c = y >= Math.round(height * bottomFrac) ? BOTTOM : WATER;
      for (const e of echoes) {
        if (y >= Math.round(height * e.from) && y < Math.round(height * e.to)) c = ECHO;
      }
      for (const r of rows) if (y === r) c = [255, 255, 255];
      const i = (y * width + x) * 4;
      const n = noise ? (rand() - 0.5) * noise : 0;
      data[i] = c[0] + n; data[i + 1] = c[1] + n; data[i + 2] = c[2] + n; data[i + 3] = 255;
    }
  }
  return { width, height, data };
}

test("頁面公開的 helper 契約", async () => {
  const { app } = await loadPage();
  for (const name of [
    "thresholdFor", "normalizeRoi", "rowToDepth", "formatDepth", "alertPhrase", "shallowPhrase",
    "estimateBackground", "columnProfile", "findBottom", "findTargets", "updateStaticEma",
    "staticMaskFrom", "exposureWarning", "analyzeFrame", "updateTracker", "shallowCheck",
    "containRect", "boxToSource",
  ]) {
    assert.equal(typeof app.helpers[name], "function", `缺 helper: ${name}`);
  }
  assert.equal(typeof app.init, "function");
});

test("乾淨的水層：找得到海底，沒有回波", async () => {
  const { app } = await loadPage();
  const r = app.helpers.analyzeFrame(sonarImage({ noise: 20 }), { sensitivity: 5, surfaceFrac: 0.08 });
  assert.ok(Math.abs(r.bottomFrac - 0.75) < 0.01, `海底應在 0.75，得到 ${r.bottomFrac}`);
  assert.equal(r.targets.length, 0);
  assert.equal(r.exposure, null);
});

test("水層中的回波：位置對、而且不會被當成海底", async () => {
  const { app } = await loadPage();
  const r = app.helpers.analyzeFrame(sonarImage({ echoes: [{ from: 0.40, to: 0.43 }], noise: 20 }), { sensitivity: 5, surfaceFrac: 0.08 });
  assert.ok(Math.abs(r.bottomFrac - 0.75) < 0.01);
  assert.equal(r.targets.length, 1);
  assert.ok(Math.abs(r.targets[0].centerFrac - 0.415) < 0.01, `回波中心 ${r.targets[0].centerFrac}`);
});

test("水面帶裡的雜訊會被略過", async () => {
  const { app } = await loadPage();
  const img = sonarImage({ echoes: [{ from: 0.0, to: 0.05 }] });
  assert.equal(app.helpers.analyzeFrame(img, { sensitivity: 5, surfaceFrac: 0.08 }).targets.length, 0);
  assert.equal(app.helpers.analyzeFrame(img, { sensitivity: 5, surfaceFrac: 0 }).targets.length, 1);
});

test("離海底太近的回波不報（分不出是魚還是底）", async () => {
  const { app } = await loadPage();
  // 回波在 144〜147 列，中間隔兩列水，海底從 150 列開始：沒有黏在一起，
  // 是靠「海底上方留一段間隙」那條規則擋掉的，不是被併進海底。
  const r = app.helpers.analyzeFrame(sonarImage({ echoes: [{ from: 0.72, to: 0.74 }] }), { sensitivity: 5, surfaceFrac: 0.08 });
  assert.ok(Math.abs(r.bottomFrac - 0.75) < 0.01, `海底應在 0.75，得到 ${r.bottomFrac}`);
  assert.equal(r.targets.length, 0);
});

test("沒有海底的畫面回 null，不猜", async () => {
  const { app } = await loadPage();
  const r = app.helpers.analyzeFrame(sonarImage({ bottomFrac: 1.2 }), { sensitivity: 5 });
  assert.equal(r.bottomFrac, null);
});

test("長時間固定在同一列的強回波（刻度字、水面雜訊）會被壓掉", async () => {
  const { app } = await loadPage();
  const { analyzeFrame, updateStaticEma, staticMaskFrom } = app.helpers;
  const img = sonarImage({ echoes: [{ from: 0.30, to: 0.32 }] });
  let ema = null;
  let last = null;
  for (let i = 0; i < 120; i++) {
    last = analyzeFrame(img, { sensitivity: 5, surfaceFrac: 0.08, staticMask: staticMaskFrom(ema) });
    ema = updateStaticEma(ema, last.profile);
  }
  assert.equal(last.targets.length, 0, "固定不動的列應該被當成背景");
  // 新出現在別的深度的回波仍然要抓得到
  const fresh = analyzeFrame(sonarImage({ echoes: [{ from: 0.30, to: 0.32 }, { from: 0.55, to: 0.58 }] }),
    { sensitivity: 5, surfaceFrac: 0.08, staticMask: staticMaskFrom(ema) });
  assert.equal(fresh.targets.length, 1);
  assert.ok(Math.abs(fresh.targets[0].centerFrac - 0.565) < 0.01);
});

test("連續兩幀才報、同一深度帶有冷卻、整體有最短間隔", async () => {
  const { app } = await loadPage();
  const { updateTracker } = app.helpers;
  const t = (c) => ({ centerFrac: c, startFrac: c - 0.01, endFrac: c + 0.01, peak: 1 });
  let r = updateTracker(null, [t(0.4)], 0);
  assert.equal(r.alerts.length, 0, "單幀不報");
  r = updateTracker(r.state, [t(0.41)], 120);
  assert.equal(r.alerts.length, 1, "第二幀在相近深度才報");
  r = updateTracker(r.state, [t(0.41)], 240);
  assert.equal(r.alerts.length, 0, "最短間隔內不再報");
  r = updateTracker(r.state, [t(0.41)], 4000);
  assert.equal(r.alerts.length, 0, "同一深度帶還在冷卻");
  r = updateTracker(r.state, [t(0.70)], 4100);
  r = updateTracker(r.state, [t(0.70)], 4200);
  assert.equal(r.alerts.length, 1, "別的深度帶過了最短間隔可以報");
  r = updateTracker(r.state, [t(0.41)], 9000);
  r = updateTracker(r.state, [t(0.41)], 9100);
  assert.equal(r.alerts.length, 1, "冷卻結束後同一深度帶可以再報");
});

test("深度換算：量程不合理回 null，不回 0", async () => {
  const { app } = await loadPage();
  const { rowToDepth, formatDepth, alertPhrase, shallowPhrase } = app.helpers;
  assert.equal(rowToDepth(0.5, 0, 10), 5);
  assert.equal(rowToDepth(0.25, 2, 10), 4);
  assert.equal(rowToDepth(0.5, 10, 10), null);
  assert.equal(rowToDepth(0.5, 10, 5), null);
  assert.equal(rowToDepth(0.5, "", "abc"), null);
  assert.equal(formatDepth(7.0), "7");
  assert.equal(formatDepth(7.46), "7.5");
  assert.equal(formatDepth(null), "—");
  assert.equal(alertPhrase(3.24), "3.2 米有回波");
  assert.equal(shallowPhrase(1.5), "水深剩 1.5 米");
});

test("淺水提醒：取中位數、有門檻才響、有冷卻", async () => {
  const { app } = await loadPage();
  const { shallowCheck } = app.helpers;
  let s = shallowCheck(null, 1.2, 0, 0);
  assert.equal(s.fire, false, "門檻 0 ＝ 關");
  s = shallowCheck(null, 1.2, 0, 2);
  assert.equal(s.fire, true);
  s = shallowCheck(s.state, 1.2, 1000, 2);
  assert.equal(s.fire, false, "冷卻中");
  s = shallowCheck(s.state, 1.2, 25000, 2);
  assert.equal(s.fire, true, "冷卻結束");
  let t = shallowCheck(null, 5, 0, 2);
  t = shallowCheck(t.state, 5, 100, 2);
  t = shallowCheck(t.state, 0.5, 200, 2);
  assert.equal(t.fire, false, "單幀的離群值不觸發");
  assert.equal(shallowCheck(null, null, 0, 2).fire, false, "沒偵測到海底不觸發");
});

test("框選座標正規化與 object-fit: contain 的換算", async () => {
  const { app } = await loadPage();
  const { normalizeRoi, containRect, boxToSource } = app.helpers;
  assert.deepEqual(plain(normalizeRoi({ x0: 0.9, y0: 0.8, x1: 0.1, y1: 0.2 })), { x0: 0.1, y0: 0.2, x1: 0.9, y1: 0.8 });
  assert.equal(normalizeRoi({ x0: 0.5, y0: 0.5, x1: 0.52, y1: 0.9 }), null, "太窄的框無效");
  assert.equal(normalizeRoi(null), null);
  assert.equal(normalizeRoi({ x0: "a", y0: 0, x1: 1, y1: 1 }), null);
  // 1280×720 的影格放進 400×400 的框：上下留黑邊
  const rect = plain(containRect(1280, 720, 400, 400));
  assert.equal(rect.w, 400);
  assert.equal(rect.h, 225);
  assert.equal(rect.y, 87.5);
  assert.deepEqual(plain(boxToSource(200, 200, rect)), { u: 0.5, v: 0.5 });
  assert.equal(boxToSource(200, 10, rect), null, "點在黑邊上不算");
});

test("畫面過曝與過暗會提示", async () => {
  const { app } = await loadPage();
  const { exposureWarning } = app.helpers;
  const solid = (v) => ({ width: 10, height: 10, data: new Uint8ClampedArray(400).fill(v) });
  assert.equal(exposureWarning(solid(250)), "glare");
  assert.equal(exposureWarning(solid(5)), "dark");
  assert.equal(exposureWarning(sonarImage()), null);
});

test("靈敏度越高門檻越低，超出範圍會被夾住", async () => {
  const { app } = await loadPage();
  const { thresholdFor } = app.helpers;
  assert.ok(thresholdFor(10) < thresholdFor(1));
  assert.equal(thresholdFor(99), thresholdFor(10));
  assert.equal(thresholdFor("x"), thresholdFor(5));
});
