// 把整軌音檔依分軌計畫切成一首一首的 FLAC。瀏覽器的 worker 與 node --test 共用這一支。
//
// reader = { size, read(offset, length) → Promise<Uint8Array> }
// source = { kind: "flac", meta } 或 { kind: "wav", wav }
// plan   = [{ start, end, comments }]，start/end 是樣本位置，end === null 表示到檔尾。

import { FlacEncoder, FlacError, SampleHasher, createDecodeWorkspace, decodeFrame, decodeFlacBuffer } from "./flac.mjs";
import { pcmToChannels } from "./wav.mjs";
import { crc32 } from "./zip.mjs";

const CHUNK = 4 << 20;

export function sourceFormat(source) {
  if (source.kind === "flac") {
    const si = source.meta.streamInfo;
    return { sampleRate: si.sampleRate, channels: si.channels, bps: si.bps, totalSamples: si.totalSamples };
  }
  const w = source.wav;
  return { sampleRate: w.sampleRate, channels: w.channels, bps: w.bps, totalSamples: w.totalSamples };
}

async function* flacBlocks(reader, meta) {
  const si = meta.streamInfo;
  const total = si.totalSamples;
  const lookahead = si.maxFrameSize > 0 ? si.maxFrameSize + 64 : 1 << 20;
  const ws = createDecodeWorkspace(si.channels, Math.max(si.maxBlockSize, 16));
  let buf = new Uint8Array(0);
  let pos = 0;
  let next = meta.audioOffset;
  const ensure = async (n) => {
    while (buf.length - pos < n && next < reader.size) {
      const chunk = await reader.read(next, Math.min(CHUNK, reader.size - next));
      if (!chunk.length) break;
      next += chunk.length;
      const merged = new Uint8Array(buf.length - pos + chunk.length);
      merged.set(buf.subarray(pos), 0);
      merged.set(chunk, buf.length - pos);
      buf = merged;
      pos = 0;
    }
  };
  let decoded = 0;
  let frameIndex = 0;
  let want = lookahead;
  for (;;) {
    if (total && decoded >= total) break;
    await ensure(want);
    if (buf.length - pos < 2) break;
    let fr;
    try {
      fr = decodeFrame(buf, pos, si, ws);
    } catch (err) {
      // STREAMINFO 的最大 frame 長度寫錯（或沒寫）時，緩衝區裡可能只有半個 frame：讀到界外的
      // 位元會變成 CRC 不符或資料不足。先加讀一大段再試一次；已經有一整塊還失敗才算真的損毀。
      if ((err.code === "truncated" || err.code === "crc") && next < reader.size && buf.length - pos < CHUNK) {
        want = buf.length - pos + CHUNK;
        continue;
      }
      if (!total && err.code === "sync") break;
      throw err;
    }
    want = lookahead;
    const expected = fr.variable ? decoded : frameIndex;
    if (fr.number !== expected) {
      throw new FlacError(`第 ${frameIndex + 1} 個 frame 的編號不連續，檔案中間可能少了一段`, "gap");
    }
    pos = fr.next;
    frameIndex++;
    let count = fr.blockSize;
    if (total && decoded + count > total) count = total - decoded;
    yield { chans: ws.chans, count };
    decoded += count;
  }
  if (total && decoded < total) {
    throw new FlacError(`音訊比檔頭宣告的短了 ${total - decoded} 個樣本，檔案可能下載不完整`, "truncated");
  }
}

async function* wavBlocks(reader, wav) {
  const frames = 4096;
  const chans = [];
  for (let c = 0; c < wav.channels; c++) chans.push(new Int32Array(frames));
  let done = 0;
  let pos = wav.dataOffset;
  const total = wav.totalSamples;
  // 一次讀一大塊再切，比每 4096 個 frame 讀一次快很多。
  const span = Math.max(1, Math.floor(CHUNK / wav.blockAlign)) * wav.blockAlign;
  while (done < total) {
    const want = Math.min(span, (total - done) * wav.blockAlign);
    const bytes = await reader.read(pos, want);
    if (bytes.length < wav.blockAlign) throw new Error("WAV 的音訊資料比檔頭宣告的短");
    pos += bytes.length;
    const inChunk = Math.floor(bytes.length / wav.blockAlign);
    for (let f = 0; f < inChunk; f += frames) {
      const n = Math.min(frames, inChunk - f);
      pcmToChannels(bytes.subarray(f * wav.blockAlign), n, wav, chans);
      yield { chans, count: n };
    }
    done += inChunk;
  }
}

// 剛寫出的 FLAC 用同一個解碼器解回來，比對樣本數與 MD5。
export function verifyFlacBytes(bytes, expectedMd5, expectedSamples) {
  let hasher = null;
  const r = decodeFlacBuffer(bytes, (chans, n, fr) => {
    if (!hasher) hasher = new SampleHasher(fr.channels, fr.bps);
    hasher.update(chans, 0, n);
  });
  const md5 = hasher ? hasher.hex() : null;
  return r.samples === expectedSamples && r.streamInfo.totalSamples === expectedSamples && md5 === expectedMd5;
}

export async function splitAudio({ reader, source, plan, pictures = [], verify = true, onProgress, onTrack, isCancelled }) {
  const fmt = sourceFormat(source);
  const total = fmt.totalSamples;
  const declaredMd5 = source.kind === "flac" ? source.meta.streamInfo.md5 : null;
  const sourceHasher = declaredMd5 ? new SampleHasher(fmt.channels, fmt.bps) : null;
  const newEncoder = () => new FlacEncoder({ sampleRate: fmt.sampleRate, channels: fmt.channels, bps: fmt.bps });
  const blocks = source.kind === "flac" ? flacBlocks(reader, source.meta) : wavBlocks(reader, source.wav);

  let ti = 0;
  let enc = plan.length ? newEncoder() : null;
  let pos = 0;

  const finishTrack = async () => {
    const t = plan[ti];
    const r = enc.finish({ comments: t.comments || [], pictures });
    const expected = t.end === null ? r.totalSamples : t.end - t.start;
    if (r.totalSamples !== expected) {
      throw new Error(`第 ${ti + 1} 軌的樣本數不對（${r.totalSamples}，應為 ${expected}）`);
    }
    const verified = verify ? verifyFlacBytes(r.bytes, r.md5, r.totalSamples) : null;
    if (verify && !verified) throw new Error(`第 ${ti + 1} 軌寫出後重新解碼比對不一致，已停止`);
    await onTrack?.({ index: ti, bytes: r.bytes, md5: r.md5, samples: r.totalSamples, verified, crc32: crc32(r.bytes) });
    ti++;
    enc = ti < plan.length ? newEncoder() : null;
  };

  for await (const { chans, count } of blocks) {
    if (sourceHasher) sourceHasher.update(chans, 0, count);
    let off = 0;
    while (off < count && ti < plan.length) {
      const t = plan[ti];
      const at = pos + off;
      if (at < t.start) {
        off += Math.min(t.start - at, count - off);
        continue;
      }
      const end = t.end === null ? Infinity : t.end;
      const take = Math.min(count - off, end - at);
      if (take > 0) {
        enc.push(chans, off, take);
        off += take;
      }
      if (pos + off >= end) await finishTrack();
    }
    pos += count;
    onProgress?.(pos, total);
    if (isCancelled?.()) throw new Error("已取消");
  }
  if (ti < plan.length) {
    if (plan[ti].end === null && ti === plan.length - 1) await finishTrack();
    else throw new Error("音檔在最後一軌結束前就沒了");
  }
  let sourceMd5 = source.kind === "flac" ? "absent" : "not-applicable";
  if (sourceHasher) sourceMd5 = sourceHasher.hex() === declaredMd5 ? "match" : "mismatch";
  return { sourceMd5, samples: pos };
}
