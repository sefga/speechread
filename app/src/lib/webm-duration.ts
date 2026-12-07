// Chromium puts Segment/Info before the first Cluster of a live MediaRecorder stream.
// Only its header is read into JS memory, even when the audio is several GB long.
const HEADER_BYTES = 64 * 1024;
const SEGMENT = 0x18538067, INFO = 0x1549a966, VOID = 0xec;

interface ElementHeader {
  id: number;
  sizeOffset: number;
  data: number;
  size: number;
}

function width(first: number, max: number): number {
  for (let i = 1; i <= max; i++) if (first & (0x80 >> (i - 1))) return i;
  return 0;
}

function element(bytes: Uint8Array, offset: number): ElementHeader | undefined {
  const idWidth = width(bytes[offset], 4);
  const sizeOffset = offset + idWidth;
  const sizeWidth = width(bytes[sizeOffset], 8);
  const data = sizeOffset + sizeWidth;
  if (!idWidth || !sizeWidth || data > bytes.length) return;
  let id = 0;
  for (let i = offset; i < sizeOffset; i++) id = id * 256 + bytes[i];
  const mask = 0xff >> sizeWidth;
  let size = bytes[sizeOffset] & mask;
  let unknown = size === mask;
  for (let i = sizeOffset + 1; i < data; i++) {
    size = size * 256 + bytes[i];
    unknown = unknown && bytes[i] === 255;
  }
  if (!unknown && !Number.isSafeInteger(size)) return;
  return { id, sizeOffset, data, size: unknown ? Infinity : size };
}

function sizeBytes(size: number, minWidth: number): Uint8Array<ArrayBuffer> {
  let count = minWidth;
  while (size >= 2 ** (7 * count) - 1) count++;
  const bytes = new Uint8Array(count);
  for (let i = count - 1; i >= 0; i--) {
    bytes[i] = size % 256;
    size = Math.floor(size / 256);
  }
  bytes[0] |= 0x80 >> (count - 1);
  return bytes;
}

/** Adds Duration to a streaming WebM. Nonstandard headers keep their original audio. */
export async function withWebmDuration(blob: Blob, durationMs: number): Promise<Blob> {
  if (!blob.size || !Number.isFinite(durationMs) || durationMs <= 0) return blob;
  try {
    const bytes = new Uint8Array(await blob.slice(0, HEADER_BYTES).arrayBuffer());
    let segment = element(bytes, 0);
    if (segment?.id === 0x1a45dfa3) segment = element(bytes, segment.data + segment.size);
    if (segment?.id !== SEGMENT) return blob;
    const end = segment.data + segment.size;
    if (Number.isFinite(end) && end > blob.size) return blob;
    let info = element(bytes, segment.data);
    while (info?.id === VOID) info = element(bytes, info.data + info.size);
    if (info?.id !== INFO) return blob;
    const infoEnd = info.data + info.size;
    if (infoEnd > bytes.length || infoEnd > end) return blob;
    let timeScale = 1_000_000;
    let duration: ElementHeader | undefined;
    for (let offset = info.data; offset < infoEnd;) {
      const field = element(bytes, offset);
      if (!field || field.data + field.size > infoEnd || field.id === 0xbf) return blob;
      if (field.id === 0x2ad7b1) {
        timeScale = 0;
        for (let i = field.data; i < field.data + field.size; i++) timeScale = timeScale * 256 + bytes[i];
        if (!Number.isSafeInteger(timeScale) || timeScale <= 0) return blob;
      }
      if (field.id === 0x4489) duration = field;
      offset = field.data + field.size;
    }
    const ticks = durationMs * 1_000_000 / timeScale;
    if (!Number.isFinite(ticks)) return blob;
    if (duration) {
      const field = new DataView(bytes.buffer, duration.data, duration.size);
      if (duration.size === 8) field.setFloat64(0, ticks);
      else if (duration.size === 4) field.setFloat32(0, ticks);
      else return blob;
      return new Blob([bytes.subarray(0, infoEnd), blob.slice(infoEnd)], { type: blob.type });
    }
    // A finalized segment can contain cues relative to its start. Growing Info
    // there would invalidate seek offsets; live captures use an unknown-size Segment.
    if (Number.isFinite(end) && infoEnd !== end) return blob;
    const value = new Uint8Array([0x44, 0x89, 0x88, 0, 0, 0, 0, 0, 0, 0, 0]);
    new DataView(value.buffer).setFloat64(3, ticks);
    const oldInfoWidth = info.data - info.sizeOffset;
    const infoSize = sizeBytes(info.size + value.length, oldInfoWidth);
    const added = value.length + infoSize.length - oldInfoWidth;
    const segmentSize = Number.isFinite(end)
      ? sizeBytes(segment.size + added, segment.data - segment.sizeOffset)
      : bytes.subarray(segment.sizeOffset, segment.data);
    return new Blob([
      bytes.subarray(0, segment.sizeOffset), segmentSize, bytes.subarray(segment.data, info.sizeOffset),
      infoSize, bytes.subarray(info.data, infoEnd), value, blob.slice(infoEnd),
    ], { type: blob.type });
  } catch {
    return blob;
  }
}
