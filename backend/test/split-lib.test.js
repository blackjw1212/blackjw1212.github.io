import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  Md5, SampleHasher, crc8, crc16, decodeFlacBuffer, FlacEncoder, readFlacMetadata, parseStreamInfo, FlacError,
} from "../../split/lib/flac.mjs";
import {
  parseCue, parseMsf, framesToSamples, detectCueEncoding, decodeCueBytes, looksLikeCue,
  trackListFromCue, trackListFromCueSheetBlock, planTracks, buildTrackComments,
  sanitizeFileName, trackFileName, uniqueNames, CueError,
} from "../../split/lib/cue.mjs";
import { readWavInfo } from "../../split/lib/wav.mjs";
import { buildZip, crc32 } from "../../split/lib/zip.mjs";
import { splitAudio } from "../../split/lib/split.mjs";

// 參考檔由 libFLAC 1.4.3（flac -8 與 -5）與 ffmpeg 6.1 的 FLAC 編碼器產生，
// 檔頭的 MD5 是它們寫的，不是我們算的——解碼器錯一個樣本就對不上。
const fixture = (name) => new Uint8Array(readFileSync(fileURLToPath(new URL(`./fixtures/split/${name}`, import.meta.url))));
const REFERENCE_FILES = ["libflac-16bit-cuesheet.flac", "libflac-24bit.flac", "ffmpeg-midside.flac"];

function memoryReader(bytes) {
  return {
    size: bytes.length,
    read: async (offset, length) => bytes.subarray(offset, Math.min(bytes.length, offset + length)),
  };
}

function decodeAll(bytes) {
  const chans = [];
  let hasher = null;
  const r = decodeFlacBuffer(bytes, (ch, n, fr) => {
    if (!hasher) {
      hasher = new SampleHasher(fr.channels, fr.bps);
      for (let c = 0; c < fr.channels; c++) chans.push([]);
    }
    hasher.update(ch, 0, n);
    for (let c = 0; c < fr.channels; c++) chans[c].push(Int32Array.from(ch[c].subarray(0, n)));
  });
  const joined = chans.map((parts) => {
    const out = new Int32Array(parts.reduce((a, p) => a + p.length, 0));
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  });
  return { ...r, md5: hasher ? hasher.hex() : null, chans: joined };
}

function synth({ samples, channels, bps, kind = "music", seed = 1 }) {
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
  const max = 2 ** (bps - 1) - 1;
  const out = [];
  for (let c = 0; c < channels; c++) {
    const a = new Int32Array(samples);
    for (let i = 0; i < samples; i++) {
      let v;
      if (kind === "noise") v = (rnd() * 2 - 1) * max;
      else if (kind === "constant") v = -1234 % max;
      else if (kind === "wasted") v = Math.round((Math.sin(i * 0.01 * (c + 1)) * max * 0.4) / 256) * 256;
      else if (kind === "extreme") v = i % 2 ? max : -max - 1;
      else if (kind === "pure-sine") v = Math.sin(i * 0.02 * (c + 1)) * max * 0.9;
      else if (kind === "quiet-noise") v = Math.round((rnd() * 2 - 1) * 40);
      else if (kind === "smooth") v = Math.sin(i * 0.002 * (c + 1)) * max * 0.9 + Math.sin(i * 0.0031) * max * 0.05;
      else v = (Math.sin(i * 0.013 * (c + 1)) * 0.5 + Math.sin(i * 0.0007) * 0.3 + (rnd() - 0.5) * 0.02) * max;
      a[i] = Math.max(-max - 1, Math.min(max, Math.round(v)));
    }
    out.push(a);
  }
  return out;
}

function encode(chans, { sampleRate = 44100, bps, chunk = 3001, comments = [], lpcOrder }) {
  const enc = new FlacEncoder({ sampleRate, channels: chans.length, bps, ...(lpcOrder === undefined ? {} : { lpcOrder }) });
  const n = chans[0].length;
  for (let o = 0; o < n; o += chunk) enc.push(chans, o, Math.min(chunk, n - o));
  return enc.finish({ comments });
}

/* ------------------------------------------------------------------ */

test("MD5 matches node:crypto across block boundaries and split updates", () => {
  for (const len of [0, 1, 55, 56, 57, 63, 64, 65, 119, 120, 128, 1000, 70000]) {
    const data = new Uint8Array(len);
    for (let i = 0; i < len; i++) data[i] = (i * 31 + 7) & 0xff;
    const whole = new Md5();
    whole.update(data);
    const pieces = new Md5();
    for (let i = 0; i < len; i += 37) pieces.update(data, i, Math.min(37, len - i));
    const expected = createHash("md5").update(data).digest("hex");
    assert.equal(Buffer.from(whole.digest()).toString("hex"), expected, `len ${len}`);
    assert.equal(Buffer.from(pieces.digest()).toString("hex"), expected, `len ${len} pieces`);
  }
});

test("CRC check values match the published catalogue", () => {
  const check = new TextEncoder().encode("123456789");
  assert.equal(crc8(check, 0, check.length), 0xf4, "CRC-8 (poly 0x07)");
  assert.equal(crc16(check, 0, check.length), 0xfee8, "CRC-16/UMTS (poly 0x8005)");
  assert.equal(crc32(check), 0xcbf43926, "CRC-32 (zip)");
});

test("decoder reproduces the MD5 that libFLAC and ffmpeg wrote into STREAMINFO", () => {
  for (const name of REFERENCE_FILES) {
    const bytes = fixture(name);
    const r = decodeAll(bytes);
    assert.ok(r.streamInfo.md5, `${name} should carry an MD5`);
    assert.equal(r.md5, r.streamInfo.md5, name);
    assert.equal(r.samples, r.streamInfo.totalSamples, name);
  }
});

test("decoder rejects a corrupted frame instead of returning wrong audio", () => {
  const bytes = fixture("libflac-16bit-cuesheet.flac").slice();
  bytes[bytes.length - 300] ^= 0x10;
  assert.throws(() => decodeAll(bytes), (err) => err instanceof FlacError && err.code === "crc");
});

test("encoder output decodes back to the exact input (shapes, depths and edge cases)", () => {
  const cases = [
    { channels: 2, bps: 16, samples: 50000, kind: "music" },
    { channels: 2, bps: 16, samples: 20000, kind: "noise" },
    { channels: 1, bps: 16, samples: 9000, kind: "music" },
    { channels: 2, bps: 24, samples: 30000, kind: "music" },
    { channels: 2, bps: 24, samples: 12000, kind: "wasted" },
    { channels: 2, bps: 16, samples: 9000, kind: "constant" },
    { channels: 2, bps: 16, samples: 5000, kind: "extreme" },
    { channels: 6, bps: 16, samples: 9000, kind: "music" },
    { channels: 2, bps: 8, samples: 9000, kind: "music" },
    { channels: 2, bps: 20, samples: 9000, kind: "music" },
    { channels: 2, bps: 16, samples: 4096, kind: "music" },
    { channels: 2, bps: 16, samples: 4097, kind: "music" },
    { channels: 2, bps: 16, samples: 300, kind: "music" },
    { channels: 2, bps: 16, samples: 4096 + 20, kind: "music" },
    { channels: 2, bps: 16, samples: 9000, kind: "quiet-noise" },
    { channels: 2, bps: 24, samples: 9000, kind: "smooth" },
    { channels: 2, bps: 24, samples: 9000, kind: "pure-sine" },
    { channels: 2, bps: 16, samples: 3, kind: "music" },
  ];
  // lpcOrder: 0 關掉 LPC，逼編碼器走固定預測（0～4 階）那條路——預設設定下 LPC 幾乎每次都贏，
  // 固定預測的分支只靠預設案例是測不到的（突變測試證實過）。
  for (const c of cases.flatMap((x) => [x, { ...x, lpcOrder: 0 }])) {
    const input = synth(c);
    const out = encode(input, { bps: c.bps, sampleRate: 48000, lpcOrder: c.lpcOrder });
    const label = JSON.stringify(c);
    const back = decodeAll(out.bytes);
    assert.equal(back.samples, c.samples, label);
    assert.equal(back.streamInfo.totalSamples, c.samples, label);
    assert.equal(back.streamInfo.sampleRate, 48000, label);
    assert.equal(back.streamInfo.bps, c.bps, label);
    assert.equal(back.streamInfo.channels, c.channels, label);
    assert.equal(back.streamInfo.md5, out.md5, label);
    assert.equal(back.md5, out.md5, label);
    for (let ch = 0; ch < c.channels; ch++) assert.deepEqual(back.chans[ch], input[ch], `${label} ch${ch}`);
  }
});

test("encoder writes Vorbis comments as UTF-8", async () => {
  const out = encode(synth({ channels: 2, bps: 16, samples: 5000 }), { bps: 16, comments: [["TITLE", "魔鬼中的天使"], ["ARTIST", "田馥甄"]] });
  const meta = await readFlacMetadata(memoryReader(out.bytes).read, out.bytes.length);
  assert.deepEqual(meta.vorbis.comments, [["TITLE", "魔鬼中的天使"], ["ARTIST", "田馥甄"]]);
  assert.equal(meta.streamInfo.totalSamples, 5000);
});

test("metadata reader finds the embedded CUESHEET block and skips a leading ID3v2 tag", async () => {
  const flac = fixture("libflac-16bit-cuesheet.flac");
  const id3 = new Uint8Array(10 + 20);
  id3.set([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 20]);
  const withId3 = new Uint8Array(id3.length + flac.length);
  withId3.set(id3);
  withId3.set(flac, id3.length);
  for (const bytes of [flac, withId3]) {
    const meta = await readFlacMetadata(memoryReader(bytes).read, bytes.length);
    assert.equal(meta.streamInfo.sampleRate, 44100);
    assert.ok(meta.cueSheet, "CUESHEET block");
    const list = trackListFromCueSheetBlock(meta.cueSheet);
    assert.deepEqual(list.map((t) => t.start), [0, 23520], "INDEX 01 of track 2 is 0:00:40 = 40 × 588 samples");
    assert.ok(meta.vorbis.comments.some(([k]) => k === "CUESHEET"));
  }
  await assert.rejects(readFlacMetadata(memoryReader(new Uint8Array(64)).read, 64), /不是 FLAC/);
});

test("STREAMINFO parsing keeps 36-bit sample counts", () => {
  const b = new Uint8Array(34);
  b[10] = 0x0a; b[11] = 0xc4; b[12] = 0x42; b[13] = 0xf3; b[14] = 0xff; b[15] = 0xff; b[16] = 0xff; b[17] = 0xff;
  const si = parseStreamInfo(b);
  assert.equal(si.sampleRate, 44100);
  assert.equal(si.channels, 2);
  assert.equal(si.bps, 16);
  assert.equal(si.totalSamples, 3 * 2 ** 32 + 0xffffffff);
  assert.equal(si.md5, null, "an all-zero MD5 means unknown");
});

/* ---------------------------- CUE ---------------------------------- */

test("CUE time maths: frames are 1/75 s", () => {
  assert.equal(parseMsf("04:00:00"), 18000);
  assert.equal(parseMsf("08:12:74"), (8 * 60 + 12) * 75 + 74);
  assert.equal(parseMsf("00:60:00"), null);
  assert.equal(parseMsf("00:00:75"), null);
  assert.equal(framesToSamples(1, 44100), 588);
  assert.equal(framesToSamples(1, 48000), 640);
  assert.equal(framesToSamples(1, 96000), 1280);
});

test("CUE encoding detection picks the right legacy code page for Chinese titles", () => {
  const expected = { "album-big5.cue": "big5", "album-gbk.cue": "gbk", "album-utf16.cue": "utf-16le", "album-utf8bom.cue": "utf-8" };
  for (const [name, enc] of Object.entries(expected)) {
    const bytes = fixture(name);
    assert.equal(detectCueEncoding(bytes), enc, name);
    const { text } = decodeCueBytes(bytes);
    assert.ok(looksLikeCue(text), name);
    const cue = parseCue(text);
    assert.equal(cue.performer, "田馥甄", name);
    assert.deepEqual(cue.tracks.map((t) => t.title), ["寂寞寂寞就好", "你就不要想起我", "魔鬼中的天使"], name);
  }
});

test("CUE parser keeps album vs track fields apart and records INDEX 00/01", () => {
  const cue = parseCue(decodeCueBytes(fixture("album-big5.cue")).text);
  assert.equal(cue.title, "To Hebe");
  assert.equal(cue.rem.GENRE, "Pop");
  assert.equal(cue.rem.DATE, "2010");
  assert.equal(cue.files[0].name, "田馥甄 - To Hebe.flac");
  assert.equal(cue.tracks[1].indexes[0], parseMsf("03:58:20"));
  assert.equal(cue.tracks[1].indexes[1], parseMsf("04:00:00"));
  assert.equal(cue.tracks[2].performer, "田馥甄 Hebe");
  assert.equal(cue.tracks[0].performer, null);
});

test("split points: each track starts at INDEX 01, gaps go to the previous track, lead-in folds into track 1", () => {
  const cue = parseCue(`FILE "a.wav" WAVE
  TRACK 01 AUDIO
    INDEX 00 00:00:00
    INDEX 01 00:02:00
  TRACK 02 AUDIO
    INDEX 00 00:09:00
    INDEX 01 00:10:00
  TRACK 03 AUDIO
    INDEX 01 00:20:00`);
  const list = trackListFromCue(cue, 44100);
  const { tracks, leadInSamples } = planTracks(list, 44100 * 30);
  assert.equal(leadInSamples, 44100 * 2);
  assert.deepEqual(tracks.map((t) => [t.start, t.end]), [[0, 441000], [441000, 882000], [882000, 1323000]]);
  // 所有段首尾相接、合起來就是整個檔案
  for (let i = 1; i < tracks.length; i++) assert.equal(tracks[i].start, tracks[i - 1].end);
  assert.equal(planTracks(list, 0).tracks[2].end, null, "unknown length → last track runs to the end");
});

test("bad CUEs are refused with a reason instead of producing wrong cuts", () => {
  const order = parseCue(`FILE "a.wav" WAVE
  TRACK 01 AUDIO
    INDEX 01 00:10:00
  TRACK 02 AUDIO
    INDEX 01 00:05:00`);
  assert.throws(() => planTracks(trackListFromCue(order, 44100), 44100 * 60), (e) => e instanceof CueError && e.code === "order");
  const beyond = parseCue(`FILE "a.wav" WAVE
  TRACK 01 AUDIO
    INDEX 01 00:00:00
  TRACK 02 AUDIO
    INDEX 01 09:00:00`);
  assert.throws(() => planTracks(trackListFromCue(beyond, 44100), 44100 * 60), (e) => e.code === "beyond");
  const multi = parseCue(`FILE "1.wav" WAVE
  TRACK 01 AUDIO
    INDEX 01 00:00:00
FILE "2.wav" WAVE
  TRACK 02 AUDIO
    INDEX 01 00:00:00`);
  assert.throws(() => trackListFromCue(multi, 44100), (e) => e.code === "multi-file");
  assert.throws(() => trackListFromCue(parseCue('FILE "a" WAVE\n  TRACK 01 MODE1/2352\n    INDEX 01 00:00:00'), 44100), (e) => e.code === "no-tracks");
  assert.throws(() => trackListFromCue(parseCue('FILE "a" WAVE\n  TRACK 01 AUDIO\n    INDEX 00 00:00:00'), 44100), (e) => e.code === "no-index");
});

test("track tags: CUE overrides, album-only tags dropped, artist falls back to the album performer", () => {
  const cue = parseCue(decodeCueBytes(fixture("album-utf8bom.cue")).text);
  const list = trackListFromCue(cue, 44100);
  const source = [["ALBUM", "舊名"], ["REPLAYGAIN_ALBUM_GAIN", "-1 dB"], ["CUESHEET", "..."], ["LABEL", "華研"], ["TITLE", "整張"]];
  const c1 = buildTrackComments({ album: cue, track: list[0], trackTotal: 3, sourceComments: source });
  const get = (c, k) => c.filter(([key]) => key === k).map(([, v]) => v);
  assert.deepEqual(get(c1, "ALBUM"), ["To Hebe"]);
  assert.deepEqual(get(c1, "TITLE"), ["寂寞寂寞就好"]);
  assert.deepEqual(get(c1, "ARTIST"), ["田馥甄"]);
  assert.deepEqual(get(c1, "ALBUMARTIST"), ["田馥甄"]);
  assert.deepEqual(get(c1, "TRACKNUMBER"), ["1"]);
  assert.deepEqual(get(c1, "TRACKTOTAL"), ["3"]);
  assert.deepEqual(get(c1, "DATE"), ["2010"]);
  assert.deepEqual(get(c1, "LABEL"), ["華研"], "unrelated album tags are kept");
  assert.deepEqual(get(c1, "REPLAYGAIN_ALBUM_GAIN"), []);
  assert.deepEqual(get(c1, "CUESHEET"), []);
  const c3 = buildTrackComments({ album: cue, track: list[2], trackTotal: 3, sourceComments: source });
  assert.deepEqual(get(c3, "ARTIST"), ["田馥甄 Hebe"]);
  const blockOnly = buildTrackComments({ album: {}, track: { number: 7, rem: {} }, trackTotal: 12, sourceComments: [["ARTIST", "整張的演出者"]] });
  assert.deepEqual(get(blockOnly, "TITLE"), ["Track 07"]);
  assert.deepEqual(get(blockOnly, "ARTIST"), ["整張的演出者"]);
});

test("track-level REM lines (DATE/GENRE/COMMENT) override the album-level ones", () => {
  const cue = parseCue(`REM DATE 2010
PERFORMER "田馥甄"
FILE "a.flac" WAVE
  TRACK 01 AUDIO
    TITLE "渺小"
    REM GENRE Mandopop
    REM DATE 2013
    REM COMMENT 收藏
    INDEX 01 00:00:00
  TRACK 02 AUDIO
    TITLE "矛盾"
    INDEX 01 04:44:21`);
  const list = trackListFromCue(cue, 44100);
  const get = (c, k) => c.filter(([key]) => key === k).map(([, v]) => v);
  const c1 = buildTrackComments({ album: cue, track: list[0], trackTotal: 2, sourceComments: [["GENRE", "原檔類型"]] });
  assert.deepEqual(get(c1, "DATE"), ["2013"]);
  assert.deepEqual(get(c1, "GENRE"), ["Mandopop"]);
  assert.deepEqual(get(c1, "COMMENT"), ["收藏"]);
  const c2 = buildTrackComments({ album: cue, track: list[1], trackTotal: 2, sourceComments: [["GENRE", "原檔類型"]] });
  assert.deepEqual(get(c2, "DATE"), ["2010"], "falls back to the album REM");
  assert.deepEqual(get(c2, "GENRE"), ["原檔類型"], "falls back to the source file's tag");
});

test("file names are safe on Windows and never collide", () => {
  assert.equal(sanitizeFileName('魔鬼: 天使? <Live> "x"|y/z\\w*'), "魔鬼： 天使？ ＜Live＞ ＂x＂｜y／z＼w＊");
  assert.equal(sanitizeFileName("CON"), "_CON");
  assert.equal(sanitizeFileName("  ...  "), "track");
  assert.equal(sanitizeFileName("tail. "), "tail");
  assert.equal(Array.from(sanitizeFileName("字".repeat(300))).length, 120);
  assert.equal(trackFileName("num-title", { number: 3, title: "小幸運" }, 12), "03 - 小幸運.flac");
  assert.equal(trackFileName("num-dot-title", { number: 3, title: "小幸運" }, 120), "003. 小幸運.flac");
  assert.equal(trackFileName("num-artist-title", { number: 1, title: "A", artist: "田馥甄" }, 9), "01 - 田馥甄 - A.flac");
  assert.equal(trackFileName("num-title", { number: 5, title: "" }, 9), "05 - Track 05.flac");
  assert.deepEqual(uniqueNames(["a.flac", "A.flac", "a (2).flac", "a.flac"]), ["a.flac", "A (2).flac", "a (2) (2).flac", "a (3).flac"]);
});

/* ---------------------------- 整條流程 ------------------------------ */

async function runSplit(sourceBytes, kind, planCue, opts = {}) {
  const reader = memoryReader(sourceBytes);
  const source = kind === "flac"
    ? { kind, meta: await readFlacMetadata(reader.read, sourceBytes.length) }
    : { kind, wav: await readWavInfo(reader.read, sourceBytes.length) };
  const fmt = kind === "flac" ? source.meta.streamInfo : source.wav;
  const { tracks } = planTracks(trackListFromCue(parseCue(planCue), fmt.sampleRate), fmt.totalSamples);
  const plan = tracks.map((t) => ({ start: t.start, end: t.end, comments: [["TITLE", t.title || ""]] }));
  const outputs = [];
  const res = await splitAudio({ reader, source, plan, onTrack: (t) => { outputs.push(t); }, ...opts });
  return { res, outputs, tracks };
}

const FIXTURE_CUE = `FILE "x" WAVE
  TRACK 01 AUDIO
    TITLE "One"
    INDEX 01 00:00:00
  TRACK 02 AUDIO
    TITLE "Two"
    INDEX 00 00:00:30
    INDEX 01 00:00:40
  TRACK 03 AUDIO
    TITLE "Three"
    INDEX 01 00:00:63`;

test("splitting a libFLAC album: every track verified, concatenation equals the source sample for sample", async () => {
  const src = fixture("libflac-16bit-cuesheet.flac");
  const original = decodeAll(src);
  const { res, outputs, tracks } = await runSplit(src, "flac", FIXTURE_CUE);
  assert.equal(res.sourceMd5, "match");
  assert.equal(outputs.length, 3);
  let offset = 0;
  outputs.forEach((o, i) => {
    assert.equal(o.verified, true);
    assert.equal(o.crc32, crc32(o.bytes));
    const back = decodeAll(o.bytes);
    assert.equal(back.samples, tracks[i].end - tracks[i].start);
    for (let c = 0; c < 2; c++) {
      assert.deepEqual(back.chans[c], original.chans[c].subarray(offset, offset + back.samples), `track ${i + 1} ch${c}`);
    }
    offset += back.samples;
  });
  assert.equal(offset, original.samples);
  assert.equal(outputs[1].samples, (63 - 40) * 588, "track 2 runs from INDEX 01 to the next INDEX 01");
});

test("splitting a 24-bit file keeps 24-bit samples", async () => {
  const src = fixture("libflac-24bit.flac");
  const cue = 'FILE "x" WAVE\n  TRACK 01 AUDIO\n    INDEX 01 00:00:00\n  TRACK 02 AUDIO\n    INDEX 01 00:00:17';
  const { res, outputs } = await runSplit(src, "flac", cue);
  assert.equal(res.sourceMd5, "match");
  const back = decodeAll(outputs[1].bytes);
  assert.equal(back.streamInfo.bps, 24);
  assert.equal(back.streamInfo.sampleRate, 48000);
  assert.equal(outputs[0].samples, framesToSamples(17, 48000));
});

function wavBytes(chans, bps, sampleRate) {
  const nch = chans.length, n = chans[0].length, nb = bps / 8;
  const data = new Uint8Array(n * nch * nb);
  let p = 0;
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < nch; c++) {
      const v = chans[c][i];
      if (nb === 1) data[p++] = (v + 128) & 0xff;
      else for (let b = 0; b < nb; b++) data[p++] = (v >> (8 * b)) & 0xff;
    }
  }
  const head = new Uint8Array(44);
  const dv = new DataView(head.buffer);
  head.set([82, 73, 70, 70], 0); dv.setUint32(4, 36 + data.length, true); head.set([87, 65, 86, 69, 102, 109, 116, 32], 8);
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, nch, true); dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, sampleRate * nch * nb, true); dv.setUint16(32, nch * nb, true); dv.setUint16(34, bps, true);
  head.set([100, 97, 116, 97], 36); dv.setUint32(40, data.length, true);
  const out = new Uint8Array(44 + data.length);
  out.set(head); out.set(data, 44);
  return out;
}

test("splitting a WAV (8, 16 and 24 bit) produces FLAC tracks with the same samples", async () => {
  for (const bps of [8, 16, 24]) {
    const input = synth({ channels: 2, bps, samples: 44100 * 2 });
    const wav = wavBytes(input, bps, 44100);
    const cue = 'FILE "x.wav" WAVE\n  TRACK 01 AUDIO\n    INDEX 01 00:00:00\n  TRACK 02 AUDIO\n    INDEX 01 00:01:10';
    const { res, outputs } = await runSplit(wav, "wav", cue);
    assert.equal(res.sourceMd5, "not-applicable");
    const cut = framesToSamples(85, 44100);
    const b0 = decodeAll(outputs[0].bytes), b1 = decodeAll(outputs[1].bytes);
    assert.equal(b0.streamInfo.bps, bps);
    assert.deepEqual(b0.chans[0], input[0].subarray(0, cut), `bps ${bps}`);
    assert.deepEqual(b1.chans[1], input[1].subarray(cut), `bps ${bps}`);
  }
});

test("a lying STREAMINFO max frame size and short reads do not look like corruption", async () => {
  const src = fixture("libflac-16bit-cuesheet.flac").slice();
  const meta = await readFlacMetadata(memoryReader(src).read, src.length);
  const si = meta.blocks.find((b) => b.type === 0).offset;
  src[si + 7] = 0; src[si + 8] = 0; src[si + 9] = 16; // maxFrameSize = 16 bytes
  const reader = { size: src.length, read: async (o, l) => src.subarray(o, Math.min(src.length, o + Math.min(l, 1000))) };
  const fixed = await readFlacMetadata(reader.read, src.length);
  assert.equal(fixed.streamInfo.maxFrameSize, 16);
  const { tracks } = planTracks(trackListFromCue(parseCue(FIXTURE_CUE), 44100), fixed.streamInfo.totalSamples);
  const outputs = [];
  const res = await splitAudio({ reader, source: { kind: "flac", meta: fixed }, plan: tracks.map((t) => ({ start: t.start, end: t.end })), onTrack: (t) => { outputs.push(t); } });
  assert.equal(res.sourceMd5, "match");
  assert.equal(outputs.length, 3);
});

test("a corrupted frame in the source stops the split", async () => {
  const src = fixture("libflac-16bit-cuesheet.flac").slice();
  src[src.length - 5000] ^= 0x01;
  await assert.rejects(runSplit(src, "flac", FIXTURE_CUE), (err) => err instanceof FlacError && err.code === "crc");
});

test("a truncated source is reported, not silently split short", async () => {
  const src = fixture("libflac-16bit-cuesheet.flac");
  const cut = src.subarray(0, src.length - 20000);
  await assert.rejects(runSplit(cut, "flac", FIXTURE_CUE), /短|截斷|結束/);
});

/* ---------------------------- ZIP ---------------------------------- */

test("ZIP container: stored entries with UTF-8 names and correct CRC/offsets", async () => {
  const files = [
    { name: "01 - 小幸運.flac", data: new Uint8Array([1, 2, 3, 4, 5]) },
    { name: "02 - 魔鬼中的天使.flac", data: new Uint8Array(3000).fill(7) },
  ];
  const parts = buildZip(files.map((f) => ({ name: f.name, size: f.data.length, crc32: crc32(f.data), data: f.data })), new Date(2026, 11, 18, 12, 0, 0));
  const zip = new Uint8Array(await new Blob(parts).arrayBuffer());
  const dv = new DataView(zip.buffer);
  const eocd = zip.length - 22;
  assert.equal(dv.getUint32(eocd, true), 0x06054b50);
  assert.equal(dv.getUint16(eocd + 10, true), 2);
  let cd = dv.getUint32(eocd + 16, true);
  const dec = new TextDecoder();
  for (const f of files) {
    assert.equal(dv.getUint32(cd, true), 0x02014b50);
    assert.equal(dv.getUint16(cd + 8, true) & 0x0800, 0x0800, "UTF-8 flag");
    const nameLen = dv.getUint16(cd + 28, true);
    assert.equal(dec.decode(zip.subarray(cd + 46, cd + 46 + nameLen)), f.name);
    const local = dv.getUint32(cd + 42, true);
    assert.equal(dv.getUint32(local, true), 0x04034b50);
    const localName = dv.getUint16(local + 26, true);
    const body = zip.subarray(local + 30 + localName, local + 30 + localName + f.data.length);
    assert.deepEqual(body, f.data);
    assert.equal(dv.getUint32(cd + 16, true), crc32(body));
    cd += 46 + nameLen;
  }
});
