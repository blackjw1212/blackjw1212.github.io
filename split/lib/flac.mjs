// FLAC 解碼器與編碼器（純 JS、無相依）。
//
// 只為了 /split/ 這一件事而寫：把整軌 FLAC 逐樣本解開，再把每一段重新編成獨立的 FLAC。
// 解碼器要能吃 libFLAC／ffmpeg 等任何正規編碼器的產物（含 LPC、escape、wasted bits、
// 三種立體聲去相關），編碼器只需要產出「任何正規解碼器都讀得懂」的串流。
//
// 驗證錨點：解碼結果的 MD5 必須等於原始檔 STREAMINFO 裡由原編碼器寫下的 MD5。
// 那個數字不是我們算的，所以解碼器錯一個樣本都會被它抓到（backend/test/split-lib.test.js
// 用 libFLAC 1.4.3 產生的檔案釘住這件事）。

export const MAX_SUPPORTED_BPS = 24;
export const DEFAULT_BLOCK_SIZE = 4096;

export class FlacError extends Error {
  constructor(message, code = "flac") {
    super(message);
    this.name = "FlacError";
    this.code = code;
  }
}

/* ------------------------------------------------------------------ *
 * CRC
 * ------------------------------------------------------------------ */

const CRC8_TABLE = (() => {
  const t = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) c = c & 0x80 ? ((c << 1) ^ 0x07) & 0xff : (c << 1) & 0xff;
    t[i] = c;
  }
  return t;
})();

const CRC16_TABLE = (() => {
  const t = new Uint16Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i << 8;
    for (let j = 0; j < 8; j++) c = c & 0x8000 ? ((c << 1) ^ 0x8005) & 0xffff : (c << 1) & 0xffff;
    t[i] = c;
  }
  return t;
})();

export function crc8(buf, start, end) {
  let c = 0;
  for (let i = start; i < end; i++) c = CRC8_TABLE[c ^ buf[i]];
  return c;
}

export function crc16(buf, start, end) {
  let c = 0;
  for (let i = start; i < end; i++) c = ((c << 8) & 0xffff) ^ CRC16_TABLE[(c >>> 8) ^ buf[i]];
  return c;
}

/* ------------------------------------------------------------------ *
 * MD5（FLAC 的 STREAMINFO 用它做整條音訊的指紋）
 * ------------------------------------------------------------------ */

const MD5_K = new Int32Array(64);
for (let i = 0; i < 64; i++) MD5_K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) | 0;
const MD5_S = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21];

export class Md5 {
  constructor() {
    this.h = new Int32Array([0x67452301, 0xefcdab89 | 0, 0x98badcfe | 0, 0x10325476]);
    this.block = new Uint8Array(64);
    this.blockLen = 0;
    this.total = 0;
    this.w = new Int32Array(16);
  }

  update(data, off = 0, len = data.length - off) {
    this.total += len;
    let i = off;
    const end = off + len;
    if (this.blockLen) {
      const take = Math.min(64 - this.blockLen, len);
      this.block.set(data.subarray(i, i + take), this.blockLen);
      this.blockLen += take;
      i += take;
      if (this.blockLen === 64) {
        this._process(this.block, 0);
        this.blockLen = 0;
      }
    }
    while (end - i >= 64) {
      this._process(data, i);
      i += 64;
    }
    if (i < end) {
      this.block.set(data.subarray(i, end), 0);
      this.blockLen = end - i;
    }
  }

  _process(b, o) {
    const w = this.w;
    for (let j = 0; j < 16; j++) {
      const p = o + j * 4;
      w[j] = b[p] | (b[p + 1] << 8) | (b[p + 2] << 16) | (b[p + 3] << 24);
    }
    const h = this.h;
    let a = h[0], bb = h[1], c = h[2], d = h[3];
    for (let i = 0; i < 64; i++) {
      let f, g;
      if (i < 16) { f = (bb & c) | (~bb & d); g = i; }
      else if (i < 32) { f = (d & bb) | (~d & c); g = (5 * i + 1) & 15; }
      else if (i < 48) { f = bb ^ c ^ d; g = (3 * i + 5) & 15; }
      else { f = c ^ (bb | ~d); g = (7 * i) & 15; }
      const tmp = d;
      d = c;
      c = bb;
      const x = (a + f + MD5_K[i] + w[g]) | 0;
      const s = MD5_S[i];
      bb = (bb + ((x << s) | (x >>> (32 - s)))) | 0;
      a = tmp;
    }
    h[0] = (h[0] + a) | 0;
    h[1] = (h[1] + bb) | 0;
    h[2] = (h[2] + c) | 0;
    h[3] = (h[3] + d) | 0;
  }

  digest() {
    const bits = this.total * 8;
    const lo = (this.total % 0x20000000) * 8;
    const hi = Math.floor(bits / 4294967296);
    const padLen = this.blockLen < 56 ? 56 - this.blockLen : 120 - this.blockLen;
    const pad = new Uint8Array(padLen + 8);
    pad[0] = 0x80;
    pad[padLen] = lo & 0xff; pad[padLen + 1] = (lo >>> 8) & 0xff;
    pad[padLen + 2] = (lo >>> 16) & 0xff; pad[padLen + 3] = (lo >>> 24) & 0xff;
    pad[padLen + 4] = hi & 0xff; pad[padLen + 5] = (hi >>> 8) & 0xff;
    pad[padLen + 6] = (hi >>> 16) & 0xff; pad[padLen + 7] = (hi >>> 24) & 0xff;
    const total = this.total;
    this.update(pad);
    this.total = total;
    const out = new Uint8Array(16);
    for (let i = 0; i < 4; i++) {
      out[i * 4] = this.h[i] & 0xff;
      out[i * 4 + 1] = (this.h[i] >>> 8) & 0xff;
      out[i * 4 + 2] = (this.h[i] >>> 16) & 0xff;
      out[i * 4 + 3] = (this.h[i] >>> 24) & 0xff;
    }
    return out;
  }
}

export function toHex(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += bytes[i].toString(16).padStart(2, "0");
  return s;
}

// FLAC 的 MD5 定義：樣本以有號、小端序、每樣本 ceil(bps/8) 位元組、聲道交錯的方式餵進去。
export class SampleHasher {
  constructor(channels, bps) {
    this.channels = channels;
    this.bytes = (bps + 7) >> 3;
    this.md5 = new Md5();
    this.scratch = new Uint8Array(0);
  }

  update(chans, offset, count) {
    const need = count * this.channels * this.bytes;
    if (this.scratch.length < need) this.scratch = new Uint8Array(need);
    const out = this.scratch;
    const nch = this.channels;
    const nb = this.bytes;
    let p = 0;
    for (let i = offset, end = offset + count; i < end; i++) {
      for (let c = 0; c < nch; c++) {
        const v = chans[c][i];
        out[p++] = v & 0xff;
        if (nb > 1) out[p++] = (v >> 8) & 0xff;
        if (nb > 2) out[p++] = (v >> 16) & 0xff;
        if (nb > 3) out[p++] = (v >> 24) & 0xff;
      }
    }
    this.md5.update(out, 0, need);
  }

  hex() {
    return toHex(this.md5.digest());
  }
}

/* ------------------------------------------------------------------ *
 * 中繼資料
 * ------------------------------------------------------------------ */

const BLOCK_STREAMINFO = 0;
const BLOCK_PADDING = 1;
const BLOCK_VORBIS = 4;
const BLOCK_CUESHEET = 5;
const BLOCK_PICTURE = 6;

const utf8Decoder = new TextDecoder("utf-8");
const utf8Encoder = new TextEncoder();

function u32le(b, p) {
  return (b[p] | (b[p + 1] << 8) | (b[p + 2] << 16) | (b[p + 3] << 24)) >>> 0;
}

function u64be(b, p) {
  let v = 0;
  for (let i = 0; i < 8; i++) v = v * 256 + b[p + i];
  return v;
}

export function parseStreamInfo(b) {
  if (b.length < 34) throw new FlacError("STREAMINFO 長度不足", "metadata");
  const sampleRate = (b[10] << 12) | (b[11] << 4) | (b[12] >> 4);
  const channels = ((b[12] >> 1) & 7) + 1;
  const bps = (((b[12] & 1) << 4) | (b[13] >> 4)) + 1;
  const totalSamples = (b[13] & 0x0f) * 4294967296 + ((b[14] << 24) >>> 0) + (b[15] << 16) + (b[16] << 8) + b[17];
  const md5 = toHex(b.subarray(18, 34));
  return {
    minBlockSize: (b[0] << 8) | b[1],
    maxBlockSize: (b[2] << 8) | b[3],
    minFrameSize: (b[4] << 16) | (b[5] << 8) | b[6],
    maxFrameSize: (b[7] << 16) | (b[8] << 8) | b[9],
    sampleRate,
    channels,
    bps,
    totalSamples,
    md5: /^0+$/.test(md5) ? null : md5,
  };
}

export function parseVorbisComment(b) {
  let p = 0;
  const vendorLen = u32le(b, p); p += 4;
  const vendor = utf8Decoder.decode(b.subarray(p, p + vendorLen)); p += vendorLen;
  const count = u32le(b, p); p += 4;
  const comments = [];
  for (let i = 0; i < count && p + 4 <= b.length; i++) {
    const len = u32le(b, p); p += 4;
    const s = utf8Decoder.decode(b.subarray(p, p + len)); p += len;
    const eq = s.indexOf("=");
    if (eq > 0) comments.push([s.slice(0, eq).toUpperCase(), s.slice(eq + 1)]);
  }
  return { vendor, comments };
}

// METADATA_BLOCK_CUESHEET：位移都是樣本數，不是 CD 的 75 分之一秒。
export function parseCueSheetBlock(b) {
  let p = 128; // media catalog number
  const leadIn = u64be(b, p); p += 8;
  const isCd = (b[p] & 0x80) !== 0; p += 1 + 258;
  const nTracks = b[p++];
  const tracks = [];
  for (let t = 0; t < nTracks; t++) {
    const offset = u64be(b, p); p += 8;
    const number = b[p++];
    const isrc = String.fromCharCode(...b.subarray(p, p + 12)).replace(/\0+$/, ""); p += 12;
    const isAudio = (b[p] & 0x80) === 0; p += 1 + 13;
    const nIdx = b[p++];
    const indexes = [];
    for (let i = 0; i < nIdx; i++) {
      const off = u64be(b, p); p += 8;
      const num = b[p++]; p += 3;
      indexes.push({ number: num, offset: off });
    }
    tracks.push({ offset, number, isrc, isAudio, indexes });
  }
  return { leadIn, isCd, tracks };
}

// 讀到音訊第一個 frame 之前的所有中繼資料。read(offset, length) → Promise<Uint8Array>。
// 有些檔案在 fLaC 前面塞了 ID3v2（不合規但真的存在），先跳過它。
export async function readFlacMetadata(read, fileSize = Infinity) {
  let pos = 0;
  let head = await read(0, 10);
  if (head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33) {
    const size = ((head[6] & 0x7f) << 21) | ((head[7] & 0x7f) << 14) | ((head[8] & 0x7f) << 7) | (head[9] & 0x7f);
    pos = 10 + size + (head[5] & 0x10 ? 10 : 0);
    head = await read(pos, 4);
  }
  if (head[0] !== 0x66 || head[1] !== 0x4c || head[2] !== 0x61 || head[3] !== 0x43) {
    throw new FlacError("不是 FLAC 檔（找不到 fLaC 標記）", "not-flac");
  }
  pos += 4;
  const meta = { streamInfo: null, vorbis: null, cueSheet: null, pictures: [], blocks: [], audioOffset: 0 };
  for (;;) {
    if (pos + 4 > fileSize) throw new FlacError("中繼資料在檔案結尾前沒有結束", "metadata");
    const h = await read(pos, 4);
    const last = (h[0] & 0x80) !== 0;
    const type = h[0] & 0x7f;
    const length = (h[1] << 16) | (h[2] << 8) | h[3];
    const bodyOffset = pos + 4;
    meta.blocks.push({ type, offset: bodyOffset, length });
    if (type === BLOCK_STREAMINFO || type === BLOCK_VORBIS || type === BLOCK_CUESHEET || type === BLOCK_PICTURE) {
      const body = await read(bodyOffset, length);
      if (body.length < length) throw new FlacError("中繼資料被截斷", "metadata");
      if (type === BLOCK_STREAMINFO) meta.streamInfo = parseStreamInfo(body);
      else if (type === BLOCK_VORBIS) meta.vorbis = parseVorbisComment(body);
      else if (type === BLOCK_CUESHEET) meta.cueSheet = parseCueSheetBlock(body);
      else meta.pictures.push(body.slice());
    }
    pos = bodyOffset + length;
    if (last) break;
  }
  if (!meta.streamInfo) throw new FlacError("缺少 STREAMINFO", "metadata");
  meta.audioOffset = pos;
  return meta;
}

/* ------------------------------------------------------------------ *
 * 解碼
 * ------------------------------------------------------------------ */

const SAMPLE_RATES = [0, 88200, 176400, 192000, 8000, 16000, 22050, 24000, 32000, 44100, 48000, 96000];
const SAMPLE_SIZES = [0, 8, 12, 0, 16, 20, 24, 32];

function readBits(br, n) {
  const buf = br.buf;
  let pos = br.pos, bit = br.bit, v = 0;
  while (n > 0) {
    const avail = 8 - bit;
    const take = n < avail ? n : avail;
    const bits = (buf[pos] >>> (avail - take)) & ((1 << take) - 1);
    v = v * (1 << take) + bits;
    bit += take;
    n -= take;
    if (bit === 8) { bit = 0; pos++; }
  }
  br.pos = pos;
  br.bit = bit;
  return v;
}

function readSigned(br, n) {
  if (n === 0) return 0;
  const v = readBits(br, n);
  const half = 2 ** (n - 1);
  return v >= half ? v - half * 2 : v;
}

function readUnary(br) {
  const buf = br.buf;
  let pos = br.pos, bit = br.bit, q = 0;
  let byte = (buf[pos] << bit) & 0xff;
  while (byte === 0) {
    q += 8 - bit;
    pos++;
    bit = 0;
    if (pos >= buf.length) throw new FlacError("資料在一元碼中途結束", "truncated");
    byte = buf[pos];
  }
  const lz = Math.clz32(byte) - 24;
  q += lz;
  bit += lz + 1;
  if (bit >= 8) { pos += bit >> 3; bit &= 7; }
  br.pos = pos;
  br.bit = bit;
  return q;
}

function readRiceBlock(br, out, idx, count, k) {
  const buf = br.buf;
  const len = buf.length;
  let pos = br.pos, bit = br.bit;
  const mask = k >= 31 ? 0x7fffffff : (1 << k) - 1;
  for (let i = 0; i < count; i++) {
    let q = 0;
    let byte = (buf[pos] << bit) & 0xff;
    while (byte === 0) {
      q += 8 - bit;
      pos++;
      bit = 0;
      if (pos >= len) throw new FlacError("資料在殘差中途結束", "truncated");
      byte = buf[pos];
    }
    const lz = Math.clz32(byte) - 24;
    q += lz;
    bit += lz + 1;
    if (bit >= 8) { pos += bit >> 3; bit &= 7; }
    let r = 0;
    let n = k;
    while (n > 0) {
      const avail = 8 - bit;
      const take = n < avail ? n : avail;
      r = (r << take) | ((buf[pos] >>> (avail - take)) & ((1 << take) - 1));
      bit += take;
      n -= take;
      if (bit === 8) { bit = 0; pos++; }
    }
    const u = q * (mask + 1) + r;
    out[idx + i] = u % 2 ? -(u + 1) / 2 : u / 2;
  }
  br.pos = pos;
  br.bit = bit;
}

function decodeResidual(br, out, n, order) {
  const method = readBits(br, 2);
  if (method > 1) throw new FlacError("保留的殘差編碼方式", "reserved");
  const paramBits = method === 0 ? 4 : 5;
  const escape = method === 0 ? 15 : 31;
  const porder = readBits(br, 4);
  const psize = n >> porder;
  if (psize << porder !== n || psize < order) throw new FlacError("殘差分割與區塊大小不符", "corrupt");
  let idx = order;
  const parts = 1 << porder;
  for (let p = 0; p < parts; p++) {
    const cnt = p === 0 ? psize - order : psize;
    const k = readBits(br, paramBits);
    if (k === escape) {
      const nbits = readBits(br, 5);
      for (let i = 0; i < cnt; i++) out[idx + i] = readSigned(br, nbits);
    } else {
      readRiceBlock(br, out, idx, cnt, k);
    }
    idx += cnt;
  }
}

function decodeSubframe(br, out, n, bps) {
  if (readBits(br, 1)) throw new FlacError("子框架填充位不為 0", "corrupt");
  const type = readBits(br, 6);
  let wasted = 0;
  if (readBits(br, 1)) {
    wasted = readUnary(br) + 1;
    bps -= wasted;
    if (bps <= 0) throw new FlacError("wasted bits 超過樣本位元數", "corrupt");
  }
  if (type === 0) {
    out.fill(readSigned(br, bps), 0, n);
  } else if (type === 1) {
    for (let i = 0; i < n; i++) out[i] = readSigned(br, bps);
  } else if (type >= 8 && type <= 12) {
    const order = type - 8;
    if (order > n) throw new FlacError("預測階數大於區塊", "corrupt");
    for (let i = 0; i < order; i++) out[i] = readSigned(br, bps);
    decodeResidual(br, out, n, order);
    restoreFixed(out, n, order);
  } else if (type >= 32) {
    const order = (type & 31) + 1;
    if (order > n) throw new FlacError("預測階數大於區塊", "corrupt");
    for (let i = 0; i < order; i++) out[i] = readSigned(br, bps);
    const precision = readBits(br, 4) + 1;
    if (precision === 16) throw new FlacError("無效的係數精度", "corrupt");
    const shift = readSigned(br, 5);
    if (shift < 0) throw new FlacError("負的量化位移", "corrupt");
    const coefs = new Array(order);
    for (let i = 0; i < order; i++) coefs[i] = readSigned(br, precision);
    decodeResidual(br, out, n, order);
    restoreLpc(out, n, coefs, shift);
  } else {
    throw new FlacError(`保留的子框架類型 ${type}`, "reserved");
  }
  if (wasted) {
    const m = 2 ** wasted;
    for (let i = 0; i < n; i++) out[i] *= m;
  }
}

function restoreFixed(x, n, order) {
  switch (order) {
    case 0: break;
    case 1: for (let i = 1; i < n; i++) x[i] += x[i - 1]; break;
    case 2: for (let i = 2; i < n; i++) x[i] += 2 * x[i - 1] - x[i - 2]; break;
    case 3: for (let i = 3; i < n; i++) x[i] += 3 * x[i - 1] - 3 * x[i - 2] + x[i - 3]; break;
    case 4: for (let i = 4; i < n; i++) x[i] += 4 * x[i - 1] - 6 * x[i - 2] + 4 * x[i - 3] - x[i - 4]; break;
    default: throw new FlacError("固定預測階數超過 4", "corrupt");
  }
}

// 和 libFLAC 一樣：sum >> shift 是算術右移（往負無限大取整）。sum 可能超過 32 位元
// （24 位元音訊 × 15 位元係數 × 32 階），所以用雙精度算；最大約 2^45，仍在精確範圍內。
function restoreLpc(x, n, coefs, shift) {
  const order = coefs.length;
  const inv = 1 / 2 ** shift;
  for (let i = order; i < n; i++) {
    let sum = 0;
    for (let j = 0; j < order; j++) sum += coefs[j] * x[i - 1 - j];
    x[i] += Math.floor(sum * inv);
  }
}

export function createDecodeWorkspace(channels, maxBlockSize = 65536) {
  const chans = [];
  for (let c = 0; c < Math.max(channels, 2); c++) chans.push(new Int32Array(maxBlockSize));
  return { chans };
}

function readUtf8Number(buf, p) {
  const x = buf[p++];
  let num, extra;
  if (!(x & 0x80)) { num = x; extra = 0; }
  else if ((x & 0xe0) === 0xc0) { num = x & 0x1f; extra = 1; }
  else if ((x & 0xf0) === 0xe0) { num = x & 0x0f; extra = 2; }
  else if ((x & 0xf8) === 0xf0) { num = x & 0x07; extra = 3; }
  else if ((x & 0xfc) === 0xf8) { num = x & 0x03; extra = 4; }
  else if ((x & 0xfe) === 0xfc) { num = x & 0x01; extra = 5; }
  else if (x === 0xfe) { num = 0; extra = 6; }
  else throw new FlacError("frame 編號的編碼無效", "corrupt");
  for (let e = 0; e < extra; e++) {
    const y = buf[p++];
    if ((y & 0xc0) !== 0x80) throw new FlacError("frame 編號的編碼無效", "corrupt");
    num = num * 64 + (y & 0x3f);
  }
  return { num, p };
}

// 解一個 frame。buf 必須包含整個 frame（呼叫端負責預讀夠多的位元組）。
export function decodeFrame(buf, start, info, ws) {
  if (start + 6 > buf.length) throw new FlacError("資料在 frame 標頭中途結束", "truncated");
  if (buf[start] !== 0xff || (buf[start + 1] & 0xfe) !== 0xf8) throw new FlacError("找不到 frame 同步碼", "sync");
  const variable = buf[start + 1] & 1;
  const b2 = buf[start + 2], b3 = buf[start + 3];
  const bsCode = b2 >> 4, srCode = b2 & 15, chCode = b3 >> 4, ssCode = (b3 >> 1) & 7;
  if (b3 & 1) throw new FlacError("frame 標頭保留位不為 0", "corrupt");
  const un = readUtf8Number(buf, start + 4);
  let p = un.p;
  let blockSize;
  if (bsCode === 0) throw new FlacError("保留的區塊大小代碼", "reserved");
  else if (bsCode === 1) blockSize = 192;
  else if (bsCode <= 5) blockSize = 576 << (bsCode - 2);
  else if (bsCode === 6) blockSize = buf[p++] + 1;
  else if (bsCode === 7) { blockSize = ((buf[p] << 8) | buf[p + 1]) + 1; p += 2; }
  else blockSize = 256 << (bsCode - 8);
  let sampleRate;
  if (srCode === 0) sampleRate = info.sampleRate;
  else if (srCode <= 11) sampleRate = SAMPLE_RATES[srCode];
  else if (srCode === 12) sampleRate = buf[p++] * 1000;
  else if (srCode === 13) { sampleRate = (buf[p] << 8) | buf[p + 1]; p += 2; }
  else if (srCode === 14) { sampleRate = ((buf[p] << 8) | buf[p + 1]) * 10; p += 2; }
  else throw new FlacError("無效的取樣率代碼", "corrupt");
  const bps = ssCode === 0 ? info.bps : SAMPLE_SIZES[ssCode];
  if (!bps) throw new FlacError("保留的樣本位元數代碼", "reserved");
  if (bps > MAX_SUPPORTED_BPS) throw new FlacError(`不支援 ${bps} 位元的 FLAC`, "unsupported");
  let channels;
  if (chCode < 8) channels = chCode + 1;
  else if (chCode <= 10) channels = 2;
  else throw new FlacError("保留的聲道代碼", "reserved");
  if (channels !== info.channels) throw new FlacError("frame 的聲道數與 STREAMINFO 不符", "corrupt");
  if (crc8(buf, start, p) !== buf[p]) throw new FlacError("frame 標頭 CRC-8 不符，檔案可能損毀", "crc");
  p++;
  const br = { buf, pos: p, bit: 0 };
  const ch = ws.chans;
  if (ch[0].length < blockSize) for (let c = 0; c < ch.length; c++) ch[c] = new Int32Array(blockSize);
  for (let c = 0; c < channels; c++) {
    const side = (chCode === 8 && c === 1) || (chCode === 9 && c === 0) || (chCode === 10 && c === 1);
    decodeSubframe(br, ch[c], blockSize, bps + (side ? 1 : 0));
  }
  if (br.bit) { br.pos++; br.bit = 0; }
  const end = br.pos;
  if (end + 2 > buf.length) throw new FlacError("資料在 frame 結尾前結束", "truncated");
  const stored = (buf[end] << 8) | buf[end + 1];
  if (crc16(buf, start, end) !== stored) throw new FlacError("frame CRC-16 不符，檔案可能損毀", "crc");
  if (chCode >= 8) {
    const a = ch[0], b = ch[1];
    if (chCode === 8) {
      for (let i = 0; i < blockSize; i++) b[i] = a[i] - b[i];
    } else if (chCode === 9) {
      for (let i = 0; i < blockSize; i++) a[i] += b[i];
    } else {
      for (let i = 0; i < blockSize; i++) {
        const side = b[i];
        const mid = a[i] * 2 + (side & 1);
        a[i] = (mid + side) >> 1;
        b[i] = (mid - side) >> 1;
      }
    }
  }
  return { next: end + 2, blockSize, sampleRate, bps, channels, number: un.num, variable: variable === 1 };
}

// 整份 FLAC 已經在記憶體裡時用（驗證剛寫出的單曲）。onBlock(chans, count) 每個 frame 呼叫一次。
export function decodeFlacBuffer(bytes, onBlock) {
  let streamInfo = null;
  let p = 4;
  if (bytes[0] !== 0x66 || bytes[1] !== 0x4c || bytes[2] !== 0x61 || bytes[3] !== 0x43) {
    throw new FlacError("不是 FLAC 檔", "not-flac");
  }
  for (;;) {
    const last = (bytes[p] & 0x80) !== 0;
    const type = bytes[p] & 0x7f;
    const len = (bytes[p + 1] << 16) | (bytes[p + 2] << 8) | bytes[p + 3];
    if (type === BLOCK_STREAMINFO) streamInfo = parseStreamInfo(bytes.subarray(p + 4, p + 4 + len));
    p += 4 + len;
    if (last) break;
  }
  if (!streamInfo) throw new FlacError("缺少 STREAMINFO", "metadata");
  const ws = createDecodeWorkspace(streamInfo.channels, Math.max(streamInfo.maxBlockSize, 16));
  let samples = 0;
  while (p < bytes.length && (streamInfo.totalSamples === 0 || samples < streamInfo.totalSamples)) {
    const fr = decodeFrame(bytes, p, streamInfo, ws);
    onBlock(ws.chans, fr.blockSize, fr);
    samples += fr.blockSize;
    p = fr.next;
  }
  return { streamInfo, samples };
}

/* ------------------------------------------------------------------ *
 * 編碼
 * ------------------------------------------------------------------ */

class BitWriter {
  constructor(capacity = 65536) {
    this.buf = new Uint8Array(capacity);
    this.bitPos = 0;
  }

  ensure(nbits) {
    const need = ((this.bitPos + nbits + 7) >> 3) + 8;
    if (need > this.buf.length) {
      const grown = new Uint8Array(Math.max(need, this.buf.length * 2));
      grown.set(this.buf.subarray(0, (this.bitPos + 7) >> 3));
      this.buf = grown;
    }
  }

  // v 必須是 0 <= v < 2^n 的整數，n <= 32。
  write(v, n) {
    if (n === 0) return;
    this.ensure(n);
    const buf = this.buf;
    let pos = this.bitPos;
    while (n > 0) {
      const used = pos & 7;
      const space = 8 - used;
      const take = n < space ? n : space;
      n -= take;
      const chunk = (n >= 32 ? 0 : (v >>> n)) & ((1 << take) - 1);
      buf[pos >> 3] |= chunk << (space - take);
      pos += take;
    }
    this.bitPos = pos;
  }

  writeSigned(v, n) {
    this.write(v < 0 ? v + 2 ** n : v, n);
  }

  // 緩衝區一開始就是零，所以寫 0 只是往前移。
  zeros(n) {
    this.ensure(n);
    this.bitPos += n;
  }

  align() {
    this.bitPos = (this.bitPos + 7) & ~7;
  }

  get byteLength() {
    return (this.bitPos + 7) >> 3;
  }

  reset() {
    this.buf.fill(0, 0, this.byteLength + 8);
    this.bitPos = 0;
  }
}

function writeUtf8Number(bw, v) {
  if (v < 0x80) { bw.write(v, 8); return; }
  let bytes;
  if (v < 0x800) bytes = 2;
  else if (v < 0x10000) bytes = 3;
  else if (v < 0x200000) bytes = 4;
  else if (v < 0x4000000) bytes = 5;
  else if (v < 0x80000000) bytes = 6;
  else bytes = 7;
  const tail = [];
  let rest = v;
  for (let i = 1; i < bytes; i++) {
    tail.unshift(0x80 | (rest % 64));
    rest = Math.floor(rest / 64);
  }
  const lead = bytes === 7 ? 0xfe : ((0xff00 >> bytes) & 0xff) | rest;
  bw.write(lead, 8);
  for (const t of tail) bw.write(t, 8);
}

function blockSizeCode(n) {
  if (n === 192) return { code: 1 };
  for (let i = 2; i <= 5; i++) if (n === 576 << (i - 2)) return { code: i };
  for (let i = 8; i <= 15; i++) if (n === 256 << (i - 8)) return { code: i };
  if (n <= 256) return { code: 6, extra: n - 1, bits: 8 };
  return { code: 7, extra: n - 1, bits: 16 };
}

function sampleRateCode(rate) {
  const i = SAMPLE_RATES.indexOf(rate);
  return i > 0 ? i : 0;
}

function sampleSizeCode(bps) {
  const i = SAMPLE_SIZES.indexOf(bps);
  return i > 0 ? i : 0;
}

const zig = (r) => (r >= 0 ? r * 2 : -r * 2 - 1);

// 對一段殘差挑分割階數與每段的 Rice 參數。回傳估計位元數與計畫（真正寫出時照計畫寫）。
function planResidual(res, n, order, maxPorder) {
  let maxP = 0;
  while (maxP < maxPorder && (n & ((2 << maxP) - 1)) === 0 && (n >> (maxP + 1)) > order) maxP++;
  const parts = 1 << maxP;
  const psize = n >> maxP;
  const sums = new Float64Array(parts);
  const maxs = new Float64Array(parts);
  const counts = new Int32Array(parts);
  let idx = order;
  for (let p = 0; p < parts; p++) {
    const cnt = p === 0 ? psize - order : psize;
    let s = 0, m = 0;
    for (let i = 0; i < cnt; i++) {
      const u = zig(res[idx + i]);
      s += u;
      if (u > m) m = u;
    }
    sums[p] = s; maxs[p] = m; counts[p] = cnt;
    idx += cnt;
  }
  let best = null;
  let curSums = sums, curMaxs = maxs, curCounts = counts;
  for (let po = maxP; po >= 0; po--) {
    const np = 1 << po;
    if (po < maxP) {
      const s2 = new Float64Array(np), m2 = new Float64Array(np), c2 = new Int32Array(np);
      for (let p = 0; p < np; p++) {
        s2[p] = curSums[2 * p] + curSums[2 * p + 1];
        m2[p] = Math.max(curMaxs[2 * p], curMaxs[2 * p + 1]);
        c2[p] = curCounts[2 * p] + curCounts[2 * p + 1];
      }
      curSums = s2; curMaxs = m2; curCounts = c2;
    }
    let bits = 0;
    let wide = false;
    const params = new Int32Array(np);
    const rawBits = new Int32Array(np).fill(-1);
    const costs = new Float64Array(np);
    for (let p = 0; p < np; p++) {
      const c = curCounts[p], s = curSums[p];
      let k0 = s > c && c > 0 ? Math.floor(Math.log2(s / c)) : 0;
      if (k0 > 30) k0 = 30;
      let bestK = 0, bestCost = Infinity;
      for (let k = Math.max(0, k0 - 1); k <= Math.min(30, k0 + 1); k++) {
        const cost = c * (k + 1) + Math.floor(s / 2 ** k);
        if (cost < bestCost) { bestCost = cost; bestK = k; }
      }
      const m = curMaxs[p];
      const rb = m === 0 ? 0 : Math.floor(Math.log2(m)) + 1;
      const rawCost = rb <= 31 ? c * rb : Infinity;
      if (rawCost + 5 < bestCost) {
        rawBits[p] = rb;
        costs[p] = rawCost + 5;
      } else {
        params[p] = bestK;
        costs[p] = bestCost;
        if (bestK > 14) wide = true;
      }
    }
    const paramBits = wide ? 5 : 4;
    for (let p = 0; p < np; p++) bits += costs[p] + paramBits;
    bits += 6;
    if (!best || bits < best.bits) best = { bits, porder: po, params, rawBits, wide };
  }
  return best;
}

function writeResidual(bw, res, n, order, plan) {
  bw.write(plan.wide ? 1 : 0, 2);
  bw.write(plan.porder, 4);
  const np = 1 << plan.porder;
  const psize = n >> plan.porder;
  const paramBits = plan.wide ? 5 : 4;
  const escape = plan.wide ? 31 : 15;
  let idx = order;
  for (let p = 0; p < np; p++) {
    const cnt = p === 0 ? psize - order : psize;
    const rb = plan.rawBits[p];
    if (rb >= 0) {
      bw.write(escape, paramBits);
      bw.write(rb, 5);
      if (rb > 0) for (let i = 0; i < cnt; i++) bw.writeSigned(res[idx + i], rb);
    } else {
      const k = plan.params[p];
      bw.write(k, paramBits);
      const mask = (1 << k) - 1;
      const top = 1 << k;
      for (let i = 0; i < cnt; i++) {
        const u = zig(res[idx + i]);
        const q = k === 0 ? u : Math.floor(u / top);
        if (q) bw.zeros(q);
        bw.write(top | (u & mask), k + 1);
      }
    }
    idx += cnt;
  }
}

function fixedResidual(x, n, order, out) {
  switch (order) {
    case 0: for (let i = 0; i < n; i++) out[i] = x[i]; break;
    case 1: for (let i = 1; i < n; i++) out[i] = x[i] - x[i - 1]; break;
    case 2: for (let i = 2; i < n; i++) out[i] = x[i] - 2 * x[i - 1] + x[i - 2]; break;
    case 3: for (let i = 3; i < n; i++) out[i] = x[i] - 3 * x[i - 1] + 3 * x[i - 2] - x[i - 3]; break;
    case 4: for (let i = 4; i < n; i++) out[i] = x[i] - 4 * x[i - 1] + 6 * x[i - 2] - 4 * x[i - 3] + x[i - 4]; break;
    default: break;
  }
}

// 一次掃過算 0～4 階固定預測殘差的絕對值和，挑最小的那一階。
function bestFixedOrder(x, n) {
  if (n < 5) {
    let s = 0;
    for (let i = 0; i < n; i++) s += Math.abs(x[i]);
    return { order: 0, sum: s };
  }
  let s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0;
  let p2 = x[3] - x[2], p3 = x[3] - 2 * x[2] + x[1], p4 = p3 - (x[2] - 2 * x[1] + x[0]);
  for (let i = 4; i < n; i++) {
    const e0 = x[i];
    const e1 = e0 - x[i - 1];
    const e2 = e1 - p2;
    const e3 = e2 - p3;
    const e4 = e3 - p4;
    s0 += Math.abs(e0); s1 += Math.abs(e1); s2 += Math.abs(e2); s3 += Math.abs(e3); s4 += Math.abs(e4);
    p2 = e1; p3 = e2; p4 = e3;
  }
  let order = 0, best = s0;
  if (s1 < best) { best = s1; order = 1; }
  if (s2 < best) { best = s2; order = 2; }
  if (s3 < best) { best = s3; order = 3; }
  if (s4 < best) { best = s4; order = 4; }
  return { order, sum: best };
}

function estimateBits(sum, n) {
  if (n <= 0) return 0;
  const mean = sum / n;
  const k = mean > 1 ? Math.floor(Math.log2(mean)) : 0;
  return n * (k + 1) + sum / 2 ** k;
}

const windowCache = new Map();
function tukeyWindow(n) {
  let w = windowCache.get(n);
  if (w) return w;
  w = new Float64Array(n);
  const np = Math.floor(0.25 * n);
  for (let i = 0; i < n; i++) {
    if (np > 0 && i < np) w[i] = 0.5 * (1 - Math.cos((Math.PI * i) / np));
    else if (np > 0 && i >= n - np) w[i] = 0.5 * (1 - Math.cos((Math.PI * (n - 1 - i)) / np));
    else w[i] = 1;
  }
  if (windowCache.size > 8) windowCache.clear();
  windowCache.set(n, w);
  return w;
}

function computeLpc(x, n, maxOrder) {
  const w = tukeyWindow(n);
  const xs = new Float64Array(n);
  for (let i = 0; i < n; i++) xs[i] = x[i] * w[i];
  const r = new Float64Array(maxOrder + 1);
  for (let lag = 0; lag <= maxOrder; lag++) {
    let s = 0;
    for (let i = lag; i < n; i++) s += xs[i] * xs[i - lag];
    r[lag] = s;
  }
  if (!(r[0] > 0)) return null;
  r[0] *= 1 + 1e-9;
  const coefsByOrder = [];
  const errors = [];
  let a = new Float64Array(maxOrder + 1);
  let err = r[0];
  for (let i = 1; i <= maxOrder; i++) {
    let acc = r[i];
    for (let j = 1; j < i; j++) acc -= a[j] * r[i - j];
    const k = acc / err;
    const next = a.slice();
    next[i] = k;
    for (let j = 1; j < i; j++) next[j] = a[j] - k * a[i - j];
    a = next;
    err *= 1 - k * k;
    if (!(err > 0)) err = 1e-30;
    coefsByOrder.push(Array.from(a.subarray(1, i + 1)));
    errors.push(err);
  }
  return { coefsByOrder, errors };
}

// libFLAC 的 FLAC__lpc_quantize_coefficients：帶誤差回授的四捨五入，量化位移最多 15。
function quantizeLpc(lp, precision) {
  let cmax = 0;
  for (const c of lp) cmax = Math.max(cmax, Math.abs(c));
  if (!(cmax > 0)) return null;
  const p = precision - 1;
  const qmax = (1 << p) - 1;
  const qmin = -(1 << p);
  let shift = p - Math.floor(Math.log2(cmax)) - 1;
  if (shift > 15) shift = 15;
  if (shift < 0) return null;
  const q = new Array(lp.length);
  let error = 0;
  for (let i = 0; i < lp.length; i++) {
    error += lp[i] * 2 ** shift;
    let v = Math.round(error);
    if (v > qmax) v = qmax;
    else if (v < qmin) v = qmin;
    error -= v;
    q[i] = v;
  }
  return { q, shift };
}

function lpcResidual(x, n, q, shift, out) {
  const order = q.length;
  const inv = 1 / 2 ** shift;
  const limit = 2 ** 30;
  for (let i = order; i < n; i++) {
    let sum = 0;
    for (let j = 0; j < order; j++) sum += q[j] * x[i - 1 - j];
    const r = x[i] - Math.floor(sum * inv);
    if (r >= limit || r <= -limit) return false;
    out[i] = r;
  }
  return true;
}

function ilog2(v) {
  return 31 - Math.clz32(v);
}

// 挑一個子框架的編法並寫出去。x 會被改寫（wasted bits 右移），呼叫端傳拷貝。
function encodeSubframe(bw, x, n, bps, ws, opts) {
  let allSame = true;
  let orAll = 0;
  const v0 = x[0];
  for (let i = 0; i < n; i++) {
    const v = x[i];
    if (v !== v0) allSame = false;
    orAll |= v;
  }
  if (allSame) {
    bw.write(0, 1); bw.write(0, 6); bw.write(0, 1);
    bw.writeSigned(v0, bps);
    return;
  }
  let wasted = 0;
  if (orAll !== 0) {
    while (((orAll >> wasted) & 1) === 0) wasted++;
  }
  if (wasted > 0) {
    for (let i = 0; i < n; i++) x[i] >>= wasted;
    bps -= wasted;
  }

  const verbatimBits = n * bps;
  const res = ws.res;
  let best = { kind: "verbatim", bits: verbatimBits };

  if (n > 4) {
    const order = bestFixedOrder(x, n).order;
    const plan = planResidualFor(x, n, order, null, res);
    if (plan) {
      const bits = plan.bits + order * bps;
      if (bits < best.bits) best = { kind: "fixed", order, plan, bits };
    }
  }

  const maxOrder = Math.min(opts.lpcOrder, n - 1);
  if (maxOrder >= 1 && n >= 32) {
    const lpc = computeLpc(x, n, maxOrder);
    if (lpc) {
      let bestOrder = maxOrder, bestEst = Infinity;
      for (let i = 0; i < maxOrder; i++) {
        const order = i + 1;
        const e = lpc.errors[i];
        const bpsRes = e > 0 ? Math.max(0, 0.5 * Math.log2((0.5 / n) * e)) : 0;
        const est = (n - order) * bpsRes + order * (bps + 15);
        if (est < bestEst) { bestEst = est; bestOrder = order; }
      }
      // 誤差估計挑出的階數不一定最好（實測少挑了低階），所以另外實算三個候選，取真的最省的。
      const tried = new Set();
      for (const order of [bestOrder, maxOrder, Math.min(maxOrder, 8), Math.max(1, bestOrder - 2)]) {
        if (tried.has(order)) continue;
        tried.add(order);
        let precision = bps <= 17 ? Math.min(13, 32 - bps - ilog2(order)) : 15;
        if (precision < 5) precision = 5;
        const qz = quantizeLpc(lpc.coefsByOrder[order - 1], precision);
        if (!qz) continue;
        const plan = planResidualFor(x, n, order, qz, res);
        if (!plan) continue;
        const bits = plan.bits + order * bps + 4 + 5 + order * precision;
        if (bits < best.bits) best = { kind: "lpc", order, plan, qz, precision, bits };
      }
    }
  }

  const writeHeader = (type) => {
    bw.write(0, 1);
    bw.write(type, 6);
    if (wasted > 0) {
      bw.write(1, 1);
      if (wasted > 1) bw.zeros(wasted - 1);
      bw.write(1, 1);
    } else {
      bw.write(0, 1);
    }
  };

  if (best.kind === "verbatim") {
    writeHeader(1);
    for (let i = 0; i < n; i++) bw.writeSigned(x[i], bps);
  } else if (best.kind === "fixed") {
    writeHeader(8 + best.order);
    for (let i = 0; i < best.order; i++) bw.writeSigned(x[i], bps);
    fixedResidual(x, n, best.order, res);
    writeResidual(bw, res, n, best.order, best.plan);
  } else {
    writeHeader(32 + best.order - 1);
    for (let i = 0; i < best.order; i++) bw.writeSigned(x[i], bps);
    bw.write(best.precision - 1, 4);
    bw.writeSigned(best.qz.shift, 5);
    for (let i = 0; i < best.order; i++) bw.writeSigned(best.qz.q[i], best.precision);
    lpcResidual(x, n, best.qz.q, best.qz.shift, res);
    writeResidual(bw, res, n, best.order, best.plan);
  }
}

function planResidualFor(x, n, order, qz, res) {
  if (qz) {
    if (!lpcResidual(x, n, qz.q, qz.shift, res)) return null;
  } else {
    fixedResidual(x, n, order, res);
  }
  return planResidual(res, n, order, 8);
}

export function encodeFrame(chans, n, cfg, frameNumber, ws) {
  const { channels, bps, sampleRate } = cfg;
  const bw = ws.bw;
  bw.reset();

  let assignment = channels - 1;
  let sub = [];
  if (channels === 2 && n > 4) {
    const L = chans[0], R = chans[1];
    const M = ws.mid, S = ws.side;
    for (let i = 0; i < n; i++) {
      M[i] = (L[i] + R[i]) >> 1;
      S[i] = L[i] - R[i];
    }
    const est = (arr) => {
      const f = bestFixedOrder(arr, n);
      return estimateBits(f.sum, n - f.order);
    };
    const eL = est(L), eR = est(R), eM = est(M), eS = est(S);
    const options = [
      { code: 1, bits: eL + eR, a: L, b: R, sa: 0, sb: 0 },
      { code: 8, bits: eL + eS, a: L, b: S, sa: 0, sb: 1 },
      { code: 9, bits: eS + eR, a: S, b: R, sa: 1, sb: 0 },
      { code: 10, bits: eM + eS, a: M, b: S, sa: 0, sb: 1 },
    ];
    options.sort((p, q) => p.bits - q.bits);
    const pick = options[0];
    assignment = pick.code;
    sub = [{ data: pick.a, extra: pick.sa }, { data: pick.b, extra: pick.sb }];
  } else {
    for (let c = 0; c < channels; c++) sub.push({ data: chans[c], extra: 0 });
  }

  bw.write(0xfff8, 16);
  const bs = blockSizeCode(n);
  bw.write(bs.code, 4);
  const sr = sampleRateCode(sampleRate);
  bw.write(sr, 4);
  bw.write(assignment, 4);
  bw.write(sampleSizeCode(bps), 3);
  bw.write(0, 1);
  writeUtf8Number(bw, frameNumber);
  if (bs.bits) bw.write(bs.extra, bs.bits);
  const headerLen = bw.byteLength;
  bw.write(crc8(bw.buf, 0, headerLen), 8);

  const tmp = ws.tmp;
  for (const s of sub) {
    tmp.set(s.data.subarray(0, n));
    encodeSubframe(bw, tmp, n, bps + s.extra, ws, cfg);
  }
  bw.align();
  const bodyLen = bw.byteLength;
  bw.write(crc16(bw.buf, 0, bodyLen), 16);
  return bw.buf.slice(0, bw.byteLength);
}

export function createEncodeWorkspace(blockSize) {
  return {
    bw: new BitWriter(blockSize * 8 * 4 + 1024),
    mid: new Int32Array(blockSize),
    side: new Int32Array(blockSize),
    tmp: new Int32Array(blockSize),
    res: new Int32Array(blockSize),
  };
}

function metadataBlockHeader(type, length, last) {
  return new Uint8Array([(last ? 0x80 : 0) | type, (length >> 16) & 0xff, (length >> 8) & 0xff, length & 0xff]);
}

export function buildStreamInfo({ minBlockSize, maxBlockSize, minFrameSize, maxFrameSize, sampleRate, channels, bps, totalSamples, md5 }) {
  const b = new Uint8Array(34);
  b[0] = minBlockSize >> 8; b[1] = minBlockSize & 0xff;
  b[2] = maxBlockSize >> 8; b[3] = maxBlockSize & 0xff;
  b[4] = (minFrameSize >> 16) & 0xff; b[5] = (minFrameSize >> 8) & 0xff; b[6] = minFrameSize & 0xff;
  b[7] = (maxFrameSize >> 16) & 0xff; b[8] = (maxFrameSize >> 8) & 0xff; b[9] = maxFrameSize & 0xff;
  b[10] = (sampleRate >> 12) & 0xff;
  b[11] = (sampleRate >> 4) & 0xff;
  b[12] = ((sampleRate & 0x0f) << 4) | ((channels - 1) << 1) | ((bps - 1) >> 4);
  const hi = Math.floor(totalSamples / 4294967296) & 0x0f;
  const lo = totalSamples % 4294967296;
  b[13] = (((bps - 1) & 0x0f) << 4) | hi;
  b[14] = (lo >>> 24) & 0xff; b[15] = (lo >>> 16) & 0xff; b[16] = (lo >>> 8) & 0xff; b[17] = lo & 0xff;
  if (md5) for (let i = 0; i < 16; i++) b[18 + i] = parseInt(md5.slice(i * 2, i * 2 + 2), 16);
  return b;
}

export function buildVorbisComment(vendor, comments) {
  const enc = (s) => utf8Encoder.encode(s);
  const parts = [];
  const v = enc(vendor);
  const pushU32 = (n) => parts.push(new Uint8Array([n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff]));
  pushU32(v.length); parts.push(v);
  pushU32(comments.length);
  for (const [k, val] of comments) {
    const e = enc(`${k}=${val}`);
    pushU32(e.length); parts.push(e);
  }
  return concatBytes(parts);
}

export function concatBytes(parts) {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

export const ENCODER_VENDOR = "BJKW split 1.0";

// 一段一段 push 進來，滿一個區塊就編一個 frame。finish() 才寫中繼資料
// （總樣本數、MD5、最大最小 frame 大小要等全部編完才知道）。
export class FlacEncoder {
  constructor({ sampleRate, channels, bps, blockSize = DEFAULT_BLOCK_SIZE, lpcOrder = 12 }) {
    if (bps > MAX_SUPPORTED_BPS) throw new FlacError(`不支援 ${bps} 位元`, "unsupported");
    this.cfg = { sampleRate, channels, bps, lpcOrder };
    this.blockSize = blockSize;
    this.buf = [];
    for (let c = 0; c < channels; c++) this.buf.push(new Int32Array(blockSize));
    this.fill = 0;
    this.frames = [];
    this.frameNumber = 0;
    this.totalSamples = 0;
    this.bytes = 0;
    this.minFrame = Infinity;
    this.maxFrame = 0;
    this.hasher = new SampleHasher(channels, bps);
    this.ws = createEncodeWorkspace(blockSize);
  }

  push(chans, offset, count) {
    const nch = this.cfg.channels;
    while (count > 0) {
      const take = Math.min(this.blockSize - this.fill, count);
      for (let c = 0; c < nch; c++) this.buf[c].set(chans[c].subarray(offset, offset + take), this.fill);
      this.fill += take;
      offset += take;
      count -= take;
      if (this.fill === this.blockSize) this._flush();
    }
  }

  _flush() {
    const n = this.fill;
    if (!n) return;
    this.hasher.update(this.buf, 0, n);
    const frame = encodeFrame(this.buf, n, this.cfg, this.frameNumber, this.ws);
    this.frames.push(frame);
    this.frameNumber++;
    this.totalSamples += n;
    this.bytes += frame.length;
    if (frame.length < this.minFrame) this.minFrame = frame.length;
    if (frame.length > this.maxFrame) this.maxFrame = frame.length;
    this.fill = 0;
  }

  finish({ comments = [], vendor = ENCODER_VENDOR, pictures = [], padding = 4096 } = {}) {
    this._flush();
    const md5 = this.hasher.hex();
    const streamInfo = buildStreamInfo({
      minBlockSize: this.blockSize,
      maxBlockSize: this.blockSize,
      minFrameSize: this.frames.length ? this.minFrame : 0,
      maxFrameSize: this.maxFrame,
      sampleRate: this.cfg.sampleRate,
      channels: this.cfg.channels,
      bps: this.cfg.bps,
      totalSamples: this.totalSamples,
      md5,
    });
    const blocks = [[BLOCK_STREAMINFO, streamInfo], [BLOCK_VORBIS, buildVorbisComment(vendor, comments)]];
    for (const pic of pictures) blocks.push([BLOCK_PICTURE, pic]);
    if (padding > 0) blocks.push([BLOCK_PADDING, new Uint8Array(padding)]);
    const header = [new Uint8Array([0x66, 0x4c, 0x61, 0x43])];
    blocks.forEach(([type, body], i) => {
      header.push(metadataBlockHeader(type, body.length, i === blocks.length - 1));
      header.push(body);
    });
    const out = concatBytes([...header, ...this.frames]);
    this.frames = [];
    return { bytes: out, md5, totalSamples: this.totalSamples };
  }
}
