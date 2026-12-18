// WAV（PCM）讀取：只接整數 PCM，8／16／24 位元（含 WAVE_FORMAT_EXTENSIBLE 包著的 PCM）。

export class WavError extends Error {
  constructor(message, code = "wav") {
    super(message);
    this.name = "WavError";
    this.code = code;
  }
}

const ascii = (b, p, n) => String.fromCharCode(...b.subarray(p, p + n));
const u16 = (b, p) => b[p] | (b[p + 1] << 8);
const u32 = (b, p) => (b[p] | (b[p + 1] << 8) | (b[p + 2] << 16) | (b[p + 3] << 24)) >>> 0;

export async function readWavInfo(read, fileSize) {
  const head = await read(0, 12);
  const riff = ascii(head, 0, 4);
  if (riff === "RF64") throw new WavError("超過 4 GB 的 RF64 WAV 不支援", "unsupported");
  if (riff !== "RIFF" || ascii(head, 8, 4) !== "WAVE") throw new WavError("不是 WAV 檔", "not-wav");
  let pos = 12;
  let fmt = null;
  let dataOffset = -1;
  let dataLength = 0;
  while (pos + 8 <= fileSize) {
    const h = await read(pos, 8);
    const id = ascii(h, 0, 4);
    const size = u32(h, 4);
    if (id === "fmt ") {
      const b = await read(pos + 8, Math.min(size, 64));
      const tag = u16(b, 0);
      fmt = {
        formatTag: tag === 0xfffe && size >= 26 ? u16(b, 24) : tag,
        channels: u16(b, 2),
        sampleRate: u32(b, 4),
        blockAlign: u16(b, 12),
        bitsPerSample: u16(b, 14),
        validBits: tag === 0xfffe && size >= 20 ? u16(b, 18) : 0,
      };
    } else if (id === "data") {
      dataOffset = pos + 8;
      dataLength = size === 0 || dataOffset + size > fileSize ? fileSize - dataOffset : size;
      if (fmt) break;
    }
    pos += 8 + size + (size & 1);
  }
  if (!fmt) throw new WavError("WAV 缺少 fmt 區塊", "corrupt");
  if (dataOffset < 0) throw new WavError("WAV 缺少 data 區塊", "corrupt");
  if (fmt.formatTag !== 1) throw new WavError("只支援整數 PCM 的 WAV（不支援浮點或壓縮格式）", "unsupported");
  const container = fmt.bitsPerSample;
  if (![8, 16, 24].includes(container)) throw new WavError(`不支援 ${container} 位元的 WAV`, "unsupported");
  if (fmt.channels < 1 || fmt.channels > 8) throw new WavError("聲道數要在 1 到 8 之間", "unsupported");
  if (fmt.blockAlign !== fmt.channels * (container / 8)) throw new WavError("WAV 的 blockAlign 不合理", "corrupt");
  const bps = fmt.validBits && fmt.validBits <= container ? fmt.validBits : container;
  return {
    sampleRate: fmt.sampleRate,
    channels: fmt.channels,
    bps,
    containerBits: container,
    blockAlign: fmt.blockAlign,
    dataOffset,
    dataLength,
    totalSamples: Math.floor(dataLength / fmt.blockAlign),
  };
}

// bytes 從某個 frame 邊界開始；把 frames 個 frame 拆進每個聲道的 Int32Array。
export function pcmToChannels(bytes, frames, info, chans) {
  const nch = info.channels;
  const nb = info.containerBits >> 3;
  const shift = info.containerBits - info.bps;
  let p = 0;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < nch; c++) {
      let v;
      if (nb === 1) v = bytes[p] - 128;
      else if (nb === 2) v = (bytes[p] | (bytes[p + 1] << 8)) << 16 >> 16;
      else v = (bytes[p] | (bytes[p + 1] << 8) | (bytes[p + 2] << 16)) << 8 >> 8;
      chans[c][i] = shift ? v >> shift : v;
      p += nb;
    }
  }
}
