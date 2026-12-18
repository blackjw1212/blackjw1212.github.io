// /split/ 的分割引擎跑在這個 module worker 裡，主執行緒只管畫面。
// 收：{ file, kind, plan, keepPictures, verify }
// 送：progress → track（每完成一首）→ done，或 error。

import { readFlacMetadata } from "./lib/flac.mjs";
import { readWavInfo } from "./lib/wav.mjs";
import { splitAudio } from "./lib/split.mjs";

self.onmessage = async (event) => {
  const { file, kind, plan, keepPictures = true, verify = true } = event.data || {};
  const reader = {
    size: file.size,
    read: async (offset, length) => new Uint8Array(await file.slice(offset, offset + length).arrayBuffer()),
  };
  try {
    const source = kind === "flac"
      ? { kind, meta: await readFlacMetadata(reader.read, file.size) }
      : { kind, wav: await readWavInfo(reader.read, file.size) };
    const pictures = kind === "flac" && keepPictures ? source.meta.pictures : [];
    const started = performance.now();
    let lastPost = 0;
    const result = await splitAudio({
      reader,
      source,
      plan,
      pictures,
      verify,
      onProgress(done, total) {
        const now = performance.now();
        if (now - lastPost > 120 || done >= total) {
          lastPost = now;
          self.postMessage({ type: "progress", done, total });
        }
      },
      onTrack(track) {
        const blob = new Blob([track.bytes], { type: "audio/flac" });
        self.postMessage({
          type: "track",
          index: track.index,
          blob,
          size: track.bytes.length,
          crc32: track.crc32,
          md5: track.md5,
          samples: track.samples,
          verified: track.verified,
        });
      },
    });
    self.postMessage({ type: "done", sourceMd5: result.sourceMd5, samples: result.samples, ms: performance.now() - started });
  } catch (err) {
    self.postMessage({ type: "error", message: (err && err.message) || String(err), code: (err && err.code) || null });
  }
};
