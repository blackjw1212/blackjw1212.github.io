import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

// 主 script 必須是最後一個、且緊貼 </body>，否則這個正則抓不到。靜態契約有同一條斷言。
async function loadPage() {
  const htmlPath = fileURLToPath(new URL("../../split/index.html", import.meta.url));
  const html = await readFile(htmlPath, "utf8");
  const script = html.match(/<script>((?:(?!<\/script>)[\s\S])*)<\/script>\s*<\/body>/)?.[1];
  assert.ok(script, "split 頁的行內 script 應該存在且緊貼 </body>");
  const window = { __SPLIT_SKIP_AUTO_INIT__: true };
  const context = vm.createContext({
    console,
    document: { getElementById: () => null, addEventListener() {}, readyState: "complete" },
    setTimeout,
    URL,
    window,
  });
  vm.runInContext(script, context, { filename: "split/index.html" });
  return { app: context.window.SplitApp, html, script };
}

const bytes = (text, size = 16) => {
  const b = new Uint8Array(size);
  for (let i = 0; i < text.length; i++) b[i] = text.charCodeAt(i);
  return b;
};

test("file classification reads the header, not the extension", async () => {
  const { app } = await loadPage();
  const { classifyFile } = app.helpers;
  assert.equal(classifyFile("album.flac", bytes("fLaC")), "flac");
  assert.equal(classifyFile("renamed.wav", bytes("fLaC")), "flac", "magic wins over the extension");
  assert.equal(classifyFile("album.flac", bytes("ID3\x04")), "flac", "ID3v2-prefixed FLAC");
  assert.equal(classifyFile("song.mp3", bytes("ID3\x04")), "unknown", "an ID3 MP3 is not a FLAC");
  const wav = bytes("RIFF");
  wav.set([87, 65, 86, 69], 8);
  assert.equal(classifyFile("a.wav", wav), "wav");
  assert.equal(classifyFile("album.ape", bytes("MAC ")), "ape");
  assert.equal(classifyFile("album.wv", bytes("wvpk")), "wavpack");
  assert.equal(classifyFile("album.CUE", bytes("REM GENRE")), "cue");
  assert.equal(classifyFile("notes.txt", bytes("hello")), "unknown");
});

test("durations and sizes read like a track list", async () => {
  const { app } = await loadPage();
  const { formatDuration, formatBytes, describeFormat } = app.helpers;
  assert.equal(formatDuration(44100 * 225, 44100), "3:45");
  assert.equal(formatDuration(44100 * 3725, 44100), "1:02:05");
  assert.equal(formatDuration(0, 44100), "0:00");
  assert.equal(formatDuration(null, 44100), "—", "unknown length is not 0:00");
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(1536), "1.5 KB");
  assert.equal(formatBytes(312 * 1024 * 1024), "312.0 MB");
  assert.equal(describeFormat({ sampleRate: 44100, channels: 2, bps: 16 }, "flac"), "FLAC · 44.1 kHz · 16 bit · 立體聲");
  assert.equal(describeFormat({ sampleRate: 96000, channels: 1, bps: 24 }, "wav"), "WAV · 96 kHz · 24 bit · 單聲道");
});

test("the source-MD5 verdict never reads as a pass when it is not one", async () => {
  const { app } = await loadPage();
  const { sourceMd5Message } = app.helpers;
  assert.equal(sourceMd5Message("match").tone, "ok");
  assert.equal(sourceMd5Message("mismatch").tone, "error");
  assert.match(sourceMd5Message("mismatch").text, /損毀/);
  assert.equal(sourceMd5Message("absent").tone, "warn");
  assert.match(sourceMd5Message("absent").text, /無法對原檔做整體核對/);
});

test("adding files only builds the plan; splitting waits for the start button", async () => {
  const { script } = await loadPage();
  const addFiles = script.match(/async function addFiles\(fileList\) \{[\s\S]*?\n    \}\n/)?.[0];
  assert.ok(addFiles, "addFiles() 應該存在");
  assert.doesNotMatch(addFiles, /\bstart\(\)|postMessage/, "丟入檔案不應該直接開始分割");
  assert.match(script, /startBtn\.addEventListener\("click", start\)/);
});

test("clearing COMMENT removes every comment tag and nothing else", async () => {
  const { app } = await loadPage();
  const tags = [["TITLE", "矛盾"], ["COMMENT", "捌零賴子收藏"], ["comment", "另一筆"], ["ALBUM", "渺小"]];
  assert.deepEqual(JSON.parse(JSON.stringify(app.helpers.withoutTags(tags, ["COMMENT"]))), [["TITLE", "矛盾"], ["ALBUM", "渺小"]]);
  assert.equal(tags.length, 4, "the plan's own tag list is not mutated");
});

test("the worker gets the plan it shows: same start/end and the tags rendered in the list", async () => {
  const { script } = await loadPage();
  assert.match(script, /return \{ start: t\.start, end: t\.end, comments: dropComment \? withoutTags\(plan\.comments\[i\], \["COMMENT"\]\) : plan\.comments\[i\] \};/);
  assert.match(script, /var dropComment = dropCommentCheck\.checked;/);
  assert.match(script, /new Worker\(WORKER_URL, \{ type: "module" \}\)/);
});
