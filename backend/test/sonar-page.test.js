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

// ── 合成畫面 ────────────────────────────────────────────────────────────
// 標準方向（深度往下、最新資料在右）的 2D 聲納畫面。預設是藍色水層＋黃色海底；
// white:true 是白底調色盤（實機截圖那一種）。
const BLUE_WATER = [20, 60, 140];
const WHITE_WATER = [235, 236, 232];
const BOTTOM = [230, 170, 40];
const ECHO = [200, 40, 30];
function sonarImage({ width = 120, height = 200, bottomFrac = 0.75, echoes = [], noise = 0, white = false, speckles = 0, lines = [], deepBlue = false, menu = false } = {}) {
  const water = white ? WHITE_WATER : BLUE_WATER;
  const data = new Uint8ClampedArray(width * height * 4);
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const put = (x, y, c) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const i = (y * width + x) * 4;
    data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = 255;
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      // 海底回波是顆粒狀的（真實魚探都是這樣），水層是平滑的。deepBlue 模擬白底調色盤：
      // 海底上半是黃綠、越深越是藍色的弱回波。
      let c = water;
      if (y >= Math.round(height * bottomFrac)) {
        const g = (rand() - 0.5) * 80;
        const deep = deepBlue && y > height * (bottomFrac + (1 - bottomFrac) / 2);
        const base = deep ? [40, 70, 200] : BOTTOM;
        c = [base[0] + g, base[1] + g, base[2] + g];
      }
      // menu：右側 20% 是深色底的彩色圖示（調色盤選單），暖色居多
      if (menu && x >= width * 0.8) c = (Math.floor(y / 12) % 2) ? [230, 120, 40] : [30, 30, 36];
      for (const e of echoes) {
        const inX = e.x0 === undefined || (x >= Math.round(width * e.x0) && x < Math.round(width * e.x1));
        if (inX && y >= Math.round(height * e.from) && y < Math.round(height * e.to)) c = ECHO;
      }
      const n = noise ? (rand() - 0.5) * noise : 0;
      put(x, y, [c[0] + n, c[1] + n, c[2] + n]);
    }
  }
  // 散落的單點雜訊：只畫在水層裡
  for (let k = 0; k < speckles; k++) {
    put(Math.floor(rand() * width), Math.floor(rand() * height * bottomFrac * 0.95), [30, 40, 120]);
  }
  // 細斜線（小魚在 2D 畫面上的樣子）：每一列只佔 1〜2 個像素
  for (const l of lines) {
    for (let t = 0; t < l.len; t++) {
      put(Math.round(width * l.x) + t, Math.round(height * l.y) - Math.round(t * 0.6), [30, 40, 150]);
      put(Math.round(width * l.x) + t + 1, Math.round(height * l.y) - Math.round(t * 0.6), [30, 40, 150]);
    }
  }
  return { width, height, data };
}

// canonicalize 的反函數：把標準方向的畫面轉成「相機裡看到的樣子」。
function rotateToCamera(img, dir) {
  const sideways = dir === "left" || dir === "right";
  const W = sideways ? img.height : img.width;
  const H = sideways ? img.width : img.height;
  const data = new Uint8ClampedArray(W * H * 4);
  for (let cy = 0; cy < H; cy++) {
    for (let cx = 0; cx < W; cx++) {
      let ox, oy;
      if (dir === "left") { oy = W - 1 - cx; ox = cy; }
      else if (dir === "up") { ox = W - 1 - cx; oy = H - 1 - cy; }
      else if (dir === "right") { oy = cx; ox = H - 1 - cy; }
      else { ox = cx; oy = cy; }
      const si = (oy * img.width + ox) * 4, di = (cy * W + cx) * 4;
      data[di] = img.data[si]; data[di + 1] = img.data[si + 1]; data[di + 2] = img.data[si + 2]; data[di + 3] = 255;
    }
  }
  return { width: W, height: H, data };
}

// 把螢幕畫面貼進一張深色背景的相機畫面裡（模擬魚探外框與背景）。
function inFrame(screen, { width = 400, height = 520, x = 60, y = 90 } = {}) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) { data[i] = 28; data[i + 1] = 30; data[i + 2] = 34; data[i + 3] = 255; }
  for (let sy = 0; sy < screen.height; sy++) {
    for (let sx = 0; sx < screen.width; sx++) {
      const si = (sy * screen.width + sx) * 4, di = ((y + sy) * width + x + sx) * 4;
      data[di] = screen.data[si]; data[di + 1] = screen.data[si + 1]; data[di + 2] = screen.data[si + 2];
    }
  }
  return { img: { width, height, data }, rect: { x0: x / width, y0: y / height, x1: (x + screen.width) / width, y1: (y + screen.height) / height } };
}

const OPTS = { sensitivity: 5, surfaceFrac: 0.08 };

// 魚探放在相機畫面裡：上方有一大片亮的背景（天空、螢幕上的影片）一路連到畫面邊緣，
// 下面是有深色外框的魚探螢幕。
function sceneWithSky(screen, { width = 400, height = 600, x = 70, y = 300 } = {}) {
  const { img, rect } = inFrame(screen, { width, height, x, y });
  for (let yy = 0; yy < height * 0.35; yy++) {
    for (let xx = 0; xx < width; xx++) {
      const i = (yy * width + xx) * 4;
      img.data[i] = 190; img.data[i + 1] = 215; img.data[i + 2] = 240;
    }
  }
  return { img, rect };
}

// 側掃畫面：左右兩半是橘色紋理，中間一條黑色水柱。
function sideScanImage(width = 280, height = 200) {
  const data = new Uint8ClampedArray(width * height * 4);
  let seed = 11;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const center = x > width * 0.45 && x < width * 0.55;
      const g = (rand() - 0.5) * 60;
      const c = center ? [12, 10, 10] : [200 + g, 110 + g, 40 + g / 2];
      data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = 255;
    }
  }
  return { width, height, data };
}

test("頁面公開的 helper 契約", async () => {
  const { app } = await loadPage();
  for (const name of [
    "thresholdFor", "minBlobFracFor", "normalizeRoi", "rowToDepth", "formatDepth", "alertPhrase", "shallowPhrase",
    "calibrationRatio", "detectScreenRect", "detectDepthDir", "colorAxisFrom", "axisOf", "reconcileDir", "voteDir", "adaptiveThreshold", "edgeProfiles", "estimateShift", "cropPixels", "updatePixelStatic", "alertPhraseMany", "depthDirScores", "looksLikeSideScan",
    "lineFeatures", "columnFeatures", "locateNewest", "scrollVotes", "detectScrollDir", "canonicalize", "canonToCam", "nextDir",
    "estimateBackground", "stripBounds", "columnProfile", "findBottom", "findTargets", "updateStaticEma",
    "rowHits", "staticAlpha", "staticMaskFrom", "exposureWarning", "analyzeFrame", "iou", "smoothDetection", "updateTracker", "shallowCheck",
    "containRect", "coverRect", "boxToSource",
  ]) {
    assert.equal(typeof app.helpers[name], "function", `缺 helper: ${name}`);
  }
  assert.equal(typeof app.init, "function");
});

// ── 判讀（標準方向）────────────────────────────────────────────────────

test("乾淨的水層：找得到海底，沒有回波（藍底與白底兩種調色盤）", async () => {
  const { app } = await loadPage();
  for (const white of [false, true]) {
    const r = app.helpers.analyzeFrame(sonarImage({ noise: 20, white }), OPTS);
    assert.ok(Math.abs(r.bottomFrac - 0.75) < 0.01, `white=${white} 海底應在 0.75，得到 ${r.bottomFrac}`);
    assert.equal(r.targets.length, 0, `white=${white}`);
    assert.equal(r.exposure, null, `white=${white} 白底不可以被當成反光`);
  }
});

test("水層中的回波：位置對、而且不會被當成海底", async () => {
  const { app } = await loadPage();
  const r = app.helpers.analyzeFrame(sonarImage({ echoes: [{ from: 0.40, to: 0.43 }], noise: 20 }), OPTS);
  assert.ok(Math.abs(r.bottomFrac - 0.75) < 0.01);
  assert.equal(r.targets.length, 1);
  assert.ok(Math.abs(r.targets[0].centerFrac - 0.415) < 0.01, `回波中心 ${r.targets[0].centerFrac}`);
});

test("細斜線的小魚抓得到，散落的單點雜訊不算", async () => {
  const { app } = await loadPage();
  // 判讀條在 x 0.82〜0.88（離右緣 12%、寬 6%）
  const fish = sonarImage({ width: 300, height: 300, white: true, lines: [{ x: 0.83, y: 0.42, len: 12 }] });
  const r = app.helpers.analyzeFrame(fish, OPTS);
  assert.equal(r.targets.length, 1, "細斜線應該被抓到");
  assert.ok(Math.abs(r.targets[0].centerFrac - 0.40) < 0.03, `小魚中心 ${r.targets[0].centerFrac}`);
  const noisy = sonarImage({ width: 300, height: 300, white: true, speckles: 600 });
  assert.equal(app.helpers.analyzeFrame(noisy, OPTS).targets.length, 0, "散落雜點不應該被當成回波");
});

test("只看最新資料那一條：刻度字所在的最右緣與舊資料都不看", async () => {
  const { app } = await loadPage();
  const edge = sonarImage({ echoes: [{ x0: 0.94, x1: 1, from: 0.3, to: 0.34 }] });
  assert.equal(app.helpers.analyzeFrame(edge, OPTS).targets.length, 0, "最右緣（刻度字）不看");
  const old = sonarImage({ echoes: [{ x0: 0, x1: 0.5, from: 0.3, to: 0.34 }] });
  assert.equal(app.helpers.analyzeFrame(old, OPTS).targets.length, 0, "舊資料不看");
  const inStrip = sonarImage({ echoes: [{ x0: 0.82, x1: 0.88, from: 0.3, to: 0.34 }] });
  assert.equal(app.helpers.analyzeFrame(inStrip, OPTS).targets.length, 1);
  assert.deepEqual(plain(app.helpers.stripBounds(100, 0.06, 0.12)), [82, 88]);
});

test("水面帶裡、或從水面帶一路連下來的強回波都不算", async () => {
  const { app } = await loadPage();
  // 整塊在水面帶裡
  assert.equal(app.helpers.analyzeFrame(sonarImage({ echoes: [{ from: 0.0, to: 0.05 }] }), OPTS).targets.length, 0);
  // 從水面帶連到水面帶外（斜拍時的外框角落、水面雜訊）
  assert.equal(app.helpers.analyzeFrame(sonarImage({ echoes: [{ from: 0.0, to: 0.12 }] }), OPTS).targets.length, 0);
  // 同一塊回波，關掉水面帶之後它離開水面就抓得到
  const shallow = sonarImage({ echoes: [{ from: 0.03, to: 0.06 }] });
  assert.equal(app.helpers.analyzeFrame(shallow, { ...OPTS, surfaceFrac: 0.08 }).targets.length, 0);
  assert.equal(app.helpers.analyzeFrame(shallow, { ...OPTS, surfaceFrac: 0 }).targets.length, 1);
});

test("離海底太近的回波不報（分不出是魚還是底）", async () => {
  const { app } = await loadPage();
  // 回波在 144〜147 列，中間只隔兩列水，海底從 150 列開始：findBottom 會把只隔幾列的段
  // 併進海底（海底回波裡常夾淡的一兩列），所以海底讀成 0.72〜0.75 都對，重點是不報這條魚。
  const r = app.helpers.analyzeFrame(sonarImage({ echoes: [{ from: 0.72, to: 0.74 }] }), OPTS);
  assert.ok(r.bottomFrac >= 0.715 && r.bottomFrac <= 0.76, `海底應在 0.72〜0.75，得到 ${r.bottomFrac}`);
  assert.equal(r.targets.length, 0);
  // 隔得夠遠（一成）的魚就不能被併成海底
  const far = app.helpers.analyzeFrame(sonarImage({ echoes: [{ from: 0.6, to: 0.63 }] }), OPTS);
  assert.ok(Math.abs(far.bottomFrac - 0.75) < 0.01, `海底應在 0.75，得到 ${far.bottomFrac}`);
});

test("海底中間夾了幾列淡的（底部數字、反光）時，海底的上緣不會被報到縫的下面", async () => {
  const { app } = await loadPage();
  const prof = new Array(200).fill(0);
  for (let y = 120; y < 200; y++) prof[y] = 1;
  prof[180] = 0.2; prof[181] = 0.3;   // 夾在海底裡的淡縫
  assert.equal(app.helpers.findBottom(prof), 120);
});

test("沒有海底的畫面回 null，不猜", async () => {
  const { app } = await loadPage();
  assert.equal(app.helpers.analyzeFrame(sonarImage({ bottomFrac: 1.2 }), OPTS).bottomFrac, null);
});

test("固定不動的細字（選單、刻度）在暖機期內就會被當成背景", async () => {
  const { app } = await loadPage();
  const { analyzeFrame, updateStaticEma, staticMaskFrom, staticAlpha } = app.helpers;
  // 細斜線代表選單上的字：每列只佔一兩個像素，舊算法永遠壓不掉它
  const img = sonarImage({ width: 300, height: 300, white: true, lines: [{ x: 0.83, y: 0.30, len: 12 }] });
  let ema = null, last = null;
  for (let f = 0; f < 12; f++) {   // 約 1.5 秒（8 fps）
    last = analyzeFrame(img, { ...OPTS, staticMask: staticMaskFrom(ema) });
    ema = updateStaticEma(ema, last.hits, staticAlpha(f));
  }
  assert.equal(analyzeFrame(img, { ...OPTS, staticMask: staticMaskFrom(ema) }).targets.length, 0);
  assert.equal(staticAlpha(0), 0.12);
  assert.equal(staticAlpha(100), 0.02);
});

test("長時間固定在同一列的強回波（刻度字、疊在畫面上的文字）會被壓掉", async () => {
  const { app } = await loadPage();
  const { analyzeFrame, updateStaticEma, staticMaskFrom } = app.helpers;
  const img = sonarImage({ echoes: [{ from: 0.30, to: 0.32 }] });
  let ema = null;
  let last = null;
  for (let i = 0; i < 120; i++) {
    last = analyzeFrame(img, { ...OPTS, staticMask: staticMaskFrom(ema) });
    ema = updateStaticEma(ema, last.hits, 0.02);
  }
  assert.equal(last.targets.length, 0, "固定不動的列應該被當成背景");
  const fresh = analyzeFrame(sonarImage({ echoes: [{ from: 0.30, to: 0.32 }, { from: 0.55, to: 0.58 }] }),
    { ...OPTS, staticMask: staticMaskFrom(ema) });
  assert.equal(fresh.targets.length, 1, "新出現在別的深度的回波仍然要抓得到");
  assert.ok(Math.abs(fresh.targets[0].centerFrac - 0.565) < 0.01);
});

// ── 自動偵測 ────────────────────────────────────────────────────────────

test("找得到相機畫面裡的魚探螢幕", async () => {
  const { app } = await loadPage();
  for (const white of [false, true]) {
    const { img, rect } = inFrame(sonarImage({ width: 280, height: 340, white, noise: 16 }));
    const got = app.helpers.detectScreenRect(img);
    assert.ok(got, `white=${white} 應該找得到螢幕`);
    assert.ok(app.helpers.iou(got, rect) > 0.8, `white=${white} 外框差太多：${JSON.stringify(plain(got))}`);
  }
});

test("上方有大片亮背景連到畫面邊緣時，仍然找的是有外框的魚探螢幕", async () => {
  const { app } = await loadPage();
  // 實機截圖：螢幕上的影片上半部是天空，第一版把天空當成螢幕
  const { img, rect } = sceneWithSky(sonarImage({ width: 260, height: 230, white: true }));
  const got = app.helpers.detectScreenRect(img);
  assert.ok(got, "應該找得到螢幕");
  assert.ok(app.helpers.iou(got, rect) > 0.75, `找到的不是魚探螢幕：${JSON.stringify(plain(got))}`);
});

test("側掃畫面被中間的黑色水柱切成兩半，仍然框成同一塊，並且認得出是側掃", async () => {
  const { app } = await loadPage();
  const screen = sideScanImage();
  const { img, rect } = inFrame(screen, { width: 420, height: 400, x: 60, y: 100 });
  const got = app.helpers.detectScreenRect(img);
  assert.ok(got && app.helpers.iou(got, rect) > 0.75, `側掃螢幕沒有框完整：${JSON.stringify(got && plain(got))}`);
  assert.equal(app.helpers.looksLikeSideScan(screen), true);
  assert.equal(app.helpers.looksLikeSideScan(sonarImage({ width: 200, height: 200 })), false, "2D 不可以被當成側掃");
  assert.equal(app.helpers.looksLikeSideScan(sonarImage({ width: 200, height: 200, white: true })), false);
});

// 手機橫拿、魚探在畫面中間偏左，右邊是拿著魚探的手和反光的海面——兩張橫拿的實機截圖
// 的樣子。dark:true 是深藍調色盤（水層比外面的海面還暗），否則是白底調色盤＋被太陽曬成
// 灰色的外框。螢幕右側 20% 是調色盤選單。回傳整個螢幕與聲納那一格兩個框。
function landscapeScene({ dark = false, width = 640, height = 220 } = {}) {
  const data = new Uint8ClampedArray(width * height * 4);
  let seed = 23;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const put = (x, y, c) => { const i = (y * width + x) * 4; data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = 255; };
  const bz = { x0: 150, y0: 30, x1: 470, y1: 205 };      // 外框
  const sc = { x0: 190, y0: 55, x1: 430, y1: 180 };      // 螢幕
  const pane = { x0: sc.x0, y0: sc.y0, x1: sc.x0 + Math.round((sc.x1 - sc.x0) * 0.8), y1: sc.y1 };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const ripple = (rand() - 0.5) * 70 + 25 * Math.sin(x * 0.35 + y * 0.9);
      let c = [150 + ripple, 170 + ripple, 190 + ripple];                     // 反光的海面
      if (x < 140 - y * 0.3 && y > 60) c = [45 + ripple * 0.2, 48, 60];      // 船身（暗，斜邊）
      if (((x - 500) / 70) ** 2 + ((y - 120) / 95) ** 2 < 1) c = [200 + ripple * 0.3, 150, 120]; // 手
      if (x >= bz.x0 && x < bz.x1 && y >= bz.y0 && y < bz.y1) {
        c = dark ? [18, 18, 22] : [118, 120, 124];
        if (y < bz.y0 + 6) c = [130, 132, 136];                                // 上緣被曬亮
      }
      if (x >= sc.x0 && x < sc.x1 && y >= sc.y0 && y < sc.y1) {
        const fy = (y - sc.y0) / (sc.y1 - sc.y0);
        const g = (rand() - 0.5) * 60;
        if (dark) {
          c = [10, 22, 72];
          if (fy < 0.06) c = [90, 200, 220];
          else if (fy > 0.55 && fy < 0.66) c = [70 + g, 200 + g, 40];
          else if (fy >= 0.66) c = [30 + g / 2, 45 + g / 2, 120 + g];
        } else {
          c = [236, 237, 233];
          if (fy > 0.6 && fy < 0.72) c = [80 + g, 190 + g, 60];
          else if (fy >= 0.72) c = [40 + g / 2, 60 + g / 2, 190 + g];
        }
        if (x >= pane.x1) c = (Math.floor(y / 10) % 3 === 0) ? [40, 90, 230] : [36, 36, 44];
      }
      put(x, y, c.map((v) => Math.max(0, Math.min(255, v))));
    }
  }
  const norm = (r) => ({ x0: r.x0 / width, y0: r.y0 / height, x1: r.x1 / width, y1: r.y1 / height });
  return { img: { width, height, data }, screen: norm(sc), pane: norm(pane) };
}

test("手機橫拿：深藍調色盤比外面的海面還暗，仍然找得到螢幕", async () => {
  const { app } = await loadPage();
  for (const dark of [true, false]) {
    const { img, screen, pane } = landscapeScene({ dark });
    const got = app.helpers.detectScreenRect(img);
    assert.ok(got, `dark=${dark} 應該找得到螢幕`);
    const best = Math.max(app.helpers.iou(got, screen), app.helpers.iou(got, pane));
    assert.ok(best > 0.75, `dark=${dark} 找到的不是螢幕：${JSON.stringify(plain(got))}`);
  }
});

test("側掃旁邊分割出一塊海圖時，水柱不在正中間也認得出來；深藍的 2D 不會被當成側掃", async () => {
  const { app } = await loadPage();
  const ss = sideScanImage(230, 200);
  const W = 300, data = new Uint8ClampedArray(W * 200 * 4);
  for (let y = 0; y < 200; y++) {
    for (let x = 0; x < W; x++) {
      const di = (y * W + x) * 4;
      if (x < 230) { const si = (y * 230 + x) * 4; data[di] = ss.data[si]; data[di + 1] = ss.data[si + 1]; data[di + 2] = ss.data[si + 2]; }
      else { const v = ((x >> 3) + (y >> 3)) % 4 ? 235 : 20; data[di] = v; data[di + 1] = v; data[di + 2] = v; }
      data[di + 3] = 255;
    }
  }
  assert.equal(app.helpers.looksLikeSideScan({ width: W, height: 200, data }), true);
  const { img, pane } = landscapeScene({ dark: true });
  const px = Math.round(pane.x0 * img.width), py = Math.round(pane.y0 * img.height);
  const pw = Math.round((pane.x1 - pane.x0) * img.width), ph = Math.round((pane.y1 - pane.y0) * img.height);
  const crop = new Uint8ClampedArray(pw * ph * 4);
  for (let y = 0; y < ph; y++) crop.set(img.data.subarray(((py + y) * img.width + px) * 4, ((py + y) * img.width + px + pw) * 4), y * pw * 4);
  assert.equal(app.helpers.looksLikeSideScan({ width: pw, height: ph, data: crop }), false, "深藍調色盤的 2D 不可以被當成側掃");
});

test("顏色很確定深度軸時，另一個軸的捲動（整個螢幕在鏡頭裡晃）不能蓋過顏色", async () => {
  const { app } = await loadPage();
  const h = app.helpers;
  assert.equal(h.colorAxisFrom({ strengthV: 0.7, strengthH: 0 }), "v");
  assert.equal(h.colorAxisFrom({ strengthV: 0, strengthH: 0.79 }), "h");
  assert.equal(h.colorAxisFrom({ strengthV: 0.27, strengthH: 0.06 }), null, "沒把握就不擋");
  assert.equal(h.colorAxisFrom({ strengthV: 0.7, strengthH: 0.4 }), null, "兩軸都有訊號就不擋");
  assert.equal(h.reconcileDir("right", "down", "v"), "down", "上下晃動不是聲納在捲");
  assert.equal(h.reconcileDir("up", "down", "v"), "up", "同一軸時捲動仍然優先");
  assert.equal(h.reconcileDir("right", "left", "h"), "right");
  assert.equal(h.reconcileDir("right", "down", null), "right", "顏色沒把握時照舊信捲動");
  assert.equal(h.reconcileDir(null, "down", "v"), "down");
});

test("整片同一個亮度（沒有螢幕）時回 null，不猜", async () => {
  const { app } = await loadPage();
  const flat = { width: 200, height: 200, data: new Uint8ClampedArray(200 * 200 * 4).fill(90) };
  assert.equal(app.helpers.detectScreenRect(flat), null);
});

test("四種擺法都判得出深淺方向，轉回標準方向後判讀結果一樣", async () => {
  const { app } = await loadPage();
  const { detectDepthDir, canonicalize, analyzeFrame } = app.helpers;
  for (const white of [false, true]) {
    const base = sonarImage({ width: 160, height: 200, white, echoes: [{ x0: 0.8, x1: 0.9, from: 0.40, to: 0.44 }] });
    for (const dir of ["down", "left", "up", "right"]) {
      const cam = rotateToCamera(base, dir);
      assert.equal(detectDepthDir(cam), dir, `white=${white} dir=${dir}`);
      const r = analyzeFrame(canonicalize(cam, dir), OPTS);
      assert.ok(Math.abs(r.bottomFrac - 0.75) < 0.01, `${dir}: 海底 ${r.bottomFrac}`);
      assert.equal(r.targets.length, 1, `${dir}: 回波數`);
      assert.ok(Math.abs(r.targets[0].centerFrac - 0.42) < 0.01, `${dir}: 回波 ${r.targets[0].centerFrac}`);
    }
  }
});

test("白底調色盤深處是藍色弱回波、旁邊開著彩色選單，仍然判成海底在下", async () => {
  const { app } = await loadPage();
  // 實機截圖：第二版只看暖度，被右側彩色選單與深處的藍色騙成「海底在右」
  const img = sonarImage({ width: 260, height: 200, white: true, deepBlue: true, menu: true, bottomFrac: 0.55 });
  assert.equal(app.helpers.detectDepthDir(img), "down");
  // 同一張轉 90 度後也要判對（橫的要明顯比較強才換）
  assert.equal(app.helpers.detectDepthDir(rotateToCamera(sonarImage({ width: 200, height: 200, white: true, deepBlue: true, bottomFrac: 0.55 }), "left")), "left");
});

test("分不出方向時回 null（整片同色）", async () => {
  const { app } = await loadPage();
  const flat = { width: 50, height: 50, data: new Uint8ClampedArray(50 * 50 * 4).fill(200) };
  assert.equal(app.helpers.detectDepthDir(flat), null);
});

test("從捲動找最新資料的位置：刻度、A-scope 這些不會捲的東西自動排除", async () => {
  const { app } = await loadPage();
  const { columnFeatures, locateNewest } = app.helpers;
  // 寬 300：左邊 0〜240 是會往左捲的聲納影像，240〜300 是固定不動的刻度與 A-scope
  const W = 300, Hh = 160, SHIFT = 8, SONAR = 240;
  let seed = 5;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const tape = Array.from({ length: SONAR + SHIFT }, () => Math.round(Hh * (0.5 + 0.3 * rand())));
  const frame = (offset) => {
    const data = new Uint8ClampedArray(W * Hh * 4);
    for (let y = 0; y < Hh; y++) {
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        let c;
        if (x < SONAR) c = y >= tape[x + offset] ? [230, 170, 40] : [20, 60, 140];
        else c = (y % 20 < 3 && x > SONAR + 30) ? [255, 255, 255] : (x < SONAR + 20 && y > Hh * 0.6 ? [60, 200, 90] : [20, 60, 140]);
        data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = 255;
      }
    }
    return { width: W, height: Hh, data };
  };
  const prev = columnFeatures(frame(0));
  const cur = columnFeatures(frame(SHIFT));
  const loc = locateNewest(cur, prev);
  assert.ok(loc, "應該看得出在捲");
  assert.equal(loc.shift, SHIFT);
  assert.ok(Math.abs(loc.newestFrac - SONAR / W) < 0.03, `最新資料應在 ${SONAR / W}，得到 ${loc.newestFrac}`);
  assert.equal(locateNewest(prev, prev), null, "畫面沒動（靜態截圖）時回 null");
});

test("由捲動方向判斷深淺方向：四種擺法都對，而且不看顏色", async () => {
  const { app } = await loadPage();
  const { lineFeatures, detectScrollDir } = app.helpers;
  // 標準方向的捲動畫面：內容往左捲 8 px。故意做成「水層有雜點、海底是純色」，
  // 這種畫面用紋理判方向會判反，捲動不受影響。
  const W = 220, Hh = 160, SHIFT = 8;
  let seed = 9;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const tape = Array.from({ length: W + SHIFT }, () => Math.round(Hh * (0.55 + 0.25 * rand())));
  const speck = Array.from({ length: (W + SHIFT) * Hh }, () => rand() < 0.08);
  const frame = (offset) => {
    const data = new Uint8ClampedArray(W * Hh * 4);
    for (let y = 0; y < Hh; y++) {
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        const c = y >= tape[x + offset] ? [230, 140, 40] : (speck[(x + offset) * Hh + y] ? [60, 110, 190] : [20, 60, 140]);
        data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = 255;
      }
    }
    return { width: W, height: Hh, data };
  };
  const a = frame(0), b = frame(SHIFT);
  for (const dir of ["down", "left", "up", "right"]) {
    const ca = rotateToCamera(a, dir), cb = rotateToCamera(b, dir);
    const got = detectScrollDir(lineFeatures(cb, "h"), lineFeatures(ca, "h"), lineFeatures(cb, "v"), lineFeatures(ca, "v"));
    assert.equal(got, dir, `擺法 ${dir} 由捲動判成 ${got}`);
  }
  assert.equal(detectScrollDir(lineFeatures(a, "h"), lineFeatures(a, "h"), lineFeatures(a, "v"), lineFeatures(a, "v")), null, "沒動就回 null");
});

test("canonToCam 與 canonicalize 用的是同一套座標", async () => {
  const { app } = await loadPage();
  const { canonToCam, canonicalize } = app.helpers;
  const W = 40, H = 30;
  for (const dir of ["down", "left", "up", "right"]) {
    const canon = { width: W, height: H, data: new Uint8ClampedArray(W * H * 4) };
    const px = Math.floor(0.8 * W), py = Math.floor(0.3 * H);
    canon.data[(py * W + px) * 4] = 255;
    const cam = rotateToCamera(canon, dir);
    const p = canonToCam((px + 0.5) / W, (py + 0.5) / H, { x0: 0, y0: 0, x1: 1, y1: 1 }, dir);
    const cx = Math.floor(p.x * cam.width), cy = Math.floor(p.y * cam.height);
    assert.equal(cam.data[(cy * cam.width + cx) * 4], 255, `${dir}: canonToCam 指到 (${cx},${cy})`);
    const back = canonicalize(cam, dir);
    assert.equal(back.data[(py * W + px) * 4], 255, `${dir}: canonicalize 沒轉回原位`);
  }
});

test("偵測結果要穩定下來才換，連續失敗三次才宣告找不到", async () => {
  const { app } = await loadPage();
  const { smoothDetection } = app.helpers;
  const A = { x0: 0.1, y0: 0.1, x1: 0.8, y1: 0.9 };
  const B = { x0: 0.5, y0: 0.5, x1: 0.95, y1: 0.95 };
  let s = smoothDetection(null, { rect: A, dir: "left" });
  assert.deepEqual(plain(s.rect), A);
  assert.equal(s.dir, "left");
  s = smoothDetection(s, { rect: B, dir: "down" });
  assert.deepEqual(plain(s.rect), A, "差很多的外框只出現一次，不換");
  s = smoothDetection(s, { rect: B, dir: "down" });
  assert.deepEqual(plain(s.rect), B, "連續兩次一樣才換");
  s = smoothDetection(s, null);
  s = smoothDetection(s, null);
  assert.ok(s.rect, "失敗兩次還沿用");
  s = smoothDetection(s, null);
  assert.equal(s.rect, null, "失敗三次宣告找不到");
  let t = null;
  for (const d of ["left", "left", "up", "left", "up"]) t = smoothDetection(t, { rect: A, dir: d });
  assert.equal(t.dir, "left", "方向取多數決");
});

test("換方向的按鈕依序輪過四個方向", async () => {
  const { app } = await loadPage();
  const { nextDir } = app.helpers;
  assert.deepEqual(["down", "left", "up", "right"].map(nextDir), ["left", "up", "right", "down"]);
  assert.equal(nextDir("x"), "down", "不認得的值回到預設的「海底在下」");
});

// ── 提醒與換算 ──────────────────────────────────────────────────────────

test("五幀裡有三幀才報、同一深度有冷卻、整體有最短間隔、暖機期不吃掉冷卻", async () => {
  const { app } = await loadPage();
  const { updateTracker } = app.helpers;
  const t = (c, peak = 1) => ({ centerFrac: c, startFrac: c - 0.01, endFrac: c + 0.01, peak });
  const run = (state, frames, from, cfg) => {
    const alerts = [];
    frames.forEach((f, i) => { const r = updateTracker(state, f, from + i * 120, cfg); state = r.state; r.alerts.forEach((a) => alerts.push(a.centerFrac)); });
    return { state, alerts };
  };
  assert.deepEqual(run(null, [[t(0.4)], [], [], [t(0.4)], []], 0).alerts, [], "閃一兩下的反光不報");
  let r = run(null, [[t(0.4)], [], [t(0.41)], [t(0.41)]], 0);
  assert.deepEqual(r.alerts, [0.41], "中間漏一幀仍然成立，而且只報一次");
  r = run(r.state, [[t(0.41)], [t(0.41)], [t(0.41)]], 4000);
  assert.deepEqual(r.alerts, [], "同一深度還在冷卻");
  // 舊版用 5% 一格記冷卻：0.424 與 0.426 落在不同格，會重複報。
  assert.deepEqual(run(run(null, [[t(0.424)], [t(0.424)], [t(0.424)]], 0).state, [[t(0.426)], [t(0.426)], [t(0.426)]], 4000).alerts, []);
  r = run(r.state, [[t(0.41)], [t(0.41)], [t(0.41)]], 9000);
  assert.deepEqual(r.alerts, [0.41], "冷卻結束後可以再報");
  assert.deepEqual(run(null, [[t(0.6), t(0.3)], [t(0.6), t(0.3)], [t(0.6), t(0.3)]], 0).alerts, [0.3, 0.6], "同時兩條一次報完，由淺到深");
  const warm = run(null, [[t(0.5)], [t(0.5)], [t(0.5)]], 0, { muted: true });
  assert.deepEqual(warm.alerts, []);
  assert.deepEqual(run(warm.state, [[t(0.5)]], 360).alerts, [0.5], "暖機一結束就能報還在畫面上的魚");
});

test("水很淺（海底佔掉大半畫面）時，水跟海底不會對調", async () => {
  const { app } = await loadPage();
  for (const white of [false, true]) {
    for (const bottomFrac of [0.2, 0.25, 0.3]) {
      const r = app.helpers.analyzeFrame(sonarImage({ bottomFrac, white, noise: 10 }), OPTS);
      assert.ok(r.bottomFrac !== null && Math.abs(r.bottomFrac - bottomFrac) < 0.02, `white=${white} 海底應在 ${bottomFrac}，得到 ${r.bottomFrac}`);
      assert.equal(r.targets.length, 0);
    }
  }
});

test("水面雜訊很厚時不會把雜訊當成水", async () => {
  const { app } = await loadPage();
  const img = sonarImage({ noise: 8 });
  for (let y = 0; y < img.height * 0.16; y++) for (let x = 0; x < img.width; x++) { const i = (y * img.width + x) * 4; img.data[i] = 230; img.data[i + 1] = 220; img.data[i + 2] = 60; }
  assert.ok(Math.abs(app.helpers.analyzeFrame(img, OPTS).bottomFrac - 0.75) < 0.01);
});

test("硬底的二次回波不會讓水深變成兩倍；刻度不是從 0 開始時不套用", async () => {
  const { app } = await loadPage();
  const prof = new Array(200).fill(0), strength = new Array(200).fill(5);
  for (let y = 70; y < 90; y++) { prof[y] = 1; strength[y] = 220; }
  for (let y = 141; y < 160; y++) { prof[y] = 1; strength[y] = 150; }
  assert.equal(app.helpers.findBottom(prof, strength), 70);
  assert.equal(app.helpers.findBottom(prof), 141);
  for (let y = 70; y < 90; y++) strength[y] = 100;
  assert.equal(app.helpers.findBottom(prof, strength), 141, "比較弱的那一段是魚群，不是海底");
});

test("強光把畫面洗淡時，海底與回波仍然抓得到；只有水的畫面不會被放大雜訊", async () => {
  const { app } = await loadPage();
  const wash = (img) => { for (let i = 0; i < img.data.length; i += 4) for (let k = 0; k < 3; k++) img.data[i + k] = img.data[i + k] * 0.33 + 118; return img; };
  const r = app.helpers.analyzeFrame(wash(sonarImage({ white: true, echoes: [{ from: 0.4, to: 0.43 }], noise: 10 })), OPTS);
  assert.ok(r.bottomFrac !== null && Math.abs(r.bottomFrac - 0.75) < 0.02, `得到 ${r.bottomFrac}`);
  assert.equal(r.targets.length, 1);
  const water = app.helpers.analyzeFrame(wash(sonarImage({ white: true, bottomFrac: 1.2, noise: 40 })), OPTS);
  assert.equal(water.bottomFrac, null);
  assert.equal(water.targets.length, 0);
});

test("海底這一幀沒抓到時，回波搜尋仍以剛才的海底為界", async () => {
  const { app } = await loadPage();
  const img = sonarImage({ bottomFrac: 1.2, echoes: [{ from: 0.3, to: 0.33 }, { from: 0.8, to: 0.83 }] });
  assert.equal(app.helpers.analyzeFrame(img, OPTS).targets.length, 2);
  assert.equal(app.helpers.analyzeFrame(img, { ...OPTS, bottomHint: 0.75 }).targets.length, 1);
});

test("刻度數字只排除自己的像素，同一深度旁邊的魚仍然抓得到", async () => {
  const { app } = await loadPage();
  const { analyzeFrame, updatePixelStatic } = app.helpers;
  const size = { width: 300, height: 200, noise: 4 };
  const digit = { from: 0.40, to: 0.43, x0: 0.86, x1: 0.88 };   // 判讀條是 0.82〜0.88
  let ema = null;
  const base = sonarImage({ ...size, echoes: [digit] });
  for (let k = 0; k < 20; k++) { const r = analyzeFrame(base, { ...OPTS, pixelStatic: ema }); ema = updatePixelStatic(ema, base, r.background, r.threshold, 0.12); }
  assert.equal(analyzeFrame(base, { ...OPTS, pixelStatic: ema }).targets.length, 0, "刻度字本身不報");
  const fish = sonarImage({ ...size, echoes: [digit, { from: 0.40, to: 0.43, x0: 0.82, x1: 0.845 }] });
  assert.equal(analyzeFrame(fish, { ...OPTS, pixelStatic: ema }).targets.length, 1, "旁邊的魚要報");
});

test("螢幕在鏡頭裡平移時追得到位移，畫面沒有邊緣可對時不猜", async () => {
  const { app } = await loadPage();
  const { edgeProfiles, estimateShift } = app.helpers;
  const at = (dx, dy) => inFrame(sonarImage({ width: 200, height: 160, noise: 10 }), { width: 320, height: 280, x: 60 + dx, y: 60 + dy }).img;
  const box = { x0: 60, y0: 60, x1: 260, y1: 220 };
  const ref = edgeProfiles(at(0, 0), box, 18);
  for (const [dx, dy] of [[0, 0], [7, -5], [-12, 11]]) {
    const s = estimateShift(ref, edgeProfiles(at(dx, dy), box, 36));
    assert.deepEqual([s.dx, s.dy, s.ok], [dx, dy, true]);
  }
  const flat = { width: 320, height: 280, data: new Uint8ClampedArray(320 * 280 * 4).fill(120) };
  const none = estimateShift(edgeProfiles(flat, box, 18), edgeProfiles(flat, box, 36));
  assert.deepEqual([none.dx, none.dy, none.ok], [0, 0, false]);
});

test("方向定了之後要有壓倒性的反證才會換", async () => {
  const { app } = await loadPage();
  const { voteDir } = app.helpers;
  assert.equal(voteDir(null, ["down", "left", "down", "down"]), null);
  assert.equal(voteDir(null, ["down", "left", "down", "down", "down"]), "down");
  assert.equal(voteDir("down", ["down", "down", "left", "left", "left", "left", "left"]), "down");
  assert.equal(voteDir("down", new Array(10).fill("left")), "left");
});

test("深度換算與語音文字：量程不合理回 null，單位跟著設定", async () => {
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
  assert.equal(alertPhrase(3.24, "m"), "3.2 米有回波");
  assert.equal(alertPhrase(12, "ft"), "12 呎有回波");
  assert.equal(shallowPhrase(1.5, "m"), "水深剩 1.5 米");
  assert.equal(shallowPhrase(6, "ft"), "水深剩 6 呎");
});

test("用魚探顯示的水深校正：差太多就不收", async () => {
  const { app } = await loadPage();
  const { calibrationRatio } = app.helpers;
  assert.ok(Math.abs(calibrationRatio(11.9, 14.9) - 0.7987) < 0.001);
  assert.equal(calibrationRatio(10, 30), null, "差超過一倍");
  assert.equal(calibrationRatio(10, 0), null);
  assert.equal(calibrationRatio("", 10), null);
  assert.equal(calibrationRatio(-1, 10), null);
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

test("框選座標正規化與 object-fit 的換算（contain 與滿版的 cover）", async () => {
  const { app } = await loadPage();
  const { normalizeRoi, containRect, coverRect, boxToSource } = app.helpers;
  assert.deepEqual(plain(normalizeRoi({ x0: 0.9, y0: 0.8, x1: 0.1, y1: 0.2 })), { x0: 0.1, y0: 0.2, x1: 0.9, y1: 0.8 });
  assert.equal(normalizeRoi({ x0: 0.5, y0: 0.5, x1: 0.52, y1: 0.9 }), null, "太窄的框無效");
  assert.equal(normalizeRoi(null), null);
  const contain = plain(containRect(1280, 720, 400, 400));
  assert.equal(contain.h, 225);
  assert.equal(contain.y, 87.5);
  assert.deepEqual(plain(boxToSource(200, 200, contain)), { u: 0.5, v: 0.5 });
  assert.equal(boxToSource(200, 10, contain), null, "點在黑邊上不算");
  // 直式手機（390×844）滿版顯示 720×1280 的影格：左右被裁掉
  const cover = plain(coverRect(720, 1280, 390, 844));
  assert.equal(cover.h, 844);
  assert.ok(cover.w > 390 && cover.x < 0);
  assert.deepEqual(plain(boxToSource(195, 422, cover)), { u: 0.5, v: 0.5 });
});

test("畫面過曝與過暗會提示，但白底調色盤不算過曝", async () => {
  const { app } = await loadPage();
  const { exposureWarning } = app.helpers;
  const solid = (v) => ({ width: 10, height: 10, data: new Uint8ClampedArray(400).fill(v) });
  assert.equal(exposureWarning(solid(255)), "glare");
  assert.equal(exposureWarning(solid(5)), "dark");
  assert.equal(exposureWarning(sonarImage()), null);
  assert.equal(exposureWarning(sonarImage({ white: true })), null);
});

test("靈敏度越高門檻越低，超出範圍會被夾住", async () => {
  const { app } = await loadPage();
  const { thresholdFor, minBlobFracFor } = app.helpers;
  assert.ok(thresholdFor(10) < thresholdFor(1));
  assert.ok(minBlobFracFor(10) < minBlobFracFor(1));
  assert.equal(thresholdFor(99), thresholdFor(10));
  assert.equal(thresholdFor("x"), thresholdFor(5));
});
