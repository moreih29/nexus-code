import fs from "node:fs";

const EBML_HEADER = 0x1a45dfa3;
const SEGMENT = 0x18538067;
const INFO = 0x1549a966;
const TIMECODE_SCALE = 0x2ad7b1;
const DURATION = 0x4489;
const HEAD_BYTES = 64 * 1024;
const DEFAULT_TIMECODE_SCALE = 1_000_000;

interface Element {
  readonly id: number;
  readonly sizeAt: number;
  readonly dataAt: number;
  readonly size: number | null;
}

function vintLength(first: number): number {
  for (let length = 1; length <= 8; length++) {
    if (first & (0x80 >> (length - 1))) return length;
  }
  return 0;
}

function elementAt(bytes: Buffer, at: number): Element | null {
  const idLength = vintLength(bytes[at] ?? 0);
  if (idLength === 0 || idLength > 4 || at + idLength >= bytes.length) return null;
  const id = bytes.readUIntBE(at, idLength);
  const sizeAt = at + idLength;
  const sizeLength = vintLength(bytes[sizeAt] ?? 0);
  if (sizeLength === 0 || sizeAt + sizeLength > bytes.length) return null;
  let size = (bytes[sizeAt] as number) & (0xff >> sizeLength);
  let unknown = size === 0xff >> sizeLength;
  for (let i = 1; i < sizeLength; i++) {
    const byte = bytes[sizeAt + i] as number;
    unknown &&= byte === 0xff;
    size = size * 256 + byte;
  }
  return { id, sizeAt, dataAt: sizeAt + sizeLength, size: unknown ? null : size };
}

function child(bytes: Buffer, from: number, to: number, id: number): Element | null {
  let at = from;
  while (at < to) {
    const element = elementAt(bytes, at);
    if (!element) return null;
    if (element.id === id) return element;
    if (element.size === null) return null;
    at = element.dataAt + element.size;
  }
  return null;
}

export function withDuration(head: Buffer, seconds: number): { head: Buffer; cut: number } | null {
  const header = elementAt(head, 0);
  if (!header || header.id !== EBML_HEADER || header.size === null) return null;
  const segment = elementAt(head, header.dataAt + header.size);
  if (!segment || segment.id !== SEGMENT) return null;
  const info = child(head, segment.dataAt, head.length, INFO);
  if (!info || info.size === null) return null;
  const infoEnd = info.dataAt + info.size;
  if (infoEnd > head.length) return null;
  if (child(head, info.dataAt, infoEnd, DURATION)) return null;
  const scale = child(head, info.dataAt, infoEnd, TIMECODE_SCALE);
  const nanosPerTick =
    scale && scale.size !== null && scale.size > 0 && scale.size <= 6
      ? head.readUIntBE(scale.dataAt, scale.size)
      : DEFAULT_TIMECODE_SCALE;
  const duration = Buffer.alloc(11);
  duration.writeUInt16BE(DURATION, 0);
  duration[2] = 0x88;
  duration.writeDoubleBE((seconds * 1_000_000_000) / nanosPerTick, 3);
  const size = Buffer.alloc(8);
  size.writeBigUInt64BE(BigInt(info.size + duration.length));
  size[0] = 0x01;
  return {
    head: Buffer.concat([
      head.subarray(0, info.sizeAt),
      size,
      head.subarray(info.dataAt, infoEnd),
      duration,
    ]),
    cut: infoEnd,
  };
}

export async function writeWebmDuration(file: string, seconds: number): Promise<boolean> {
  if (!(seconds > 0)) return false;
  const source = await fs.promises.open(file, "r");
  const temp = `${file}.part`;
  try {
    const head = Buffer.alloc(HEAD_BYTES);
    const { bytesRead } = await source.read(head, 0, HEAD_BYTES, 0);
    const patched = withDuration(head.subarray(0, bytesRead), seconds);
    if (!patched) return false;
    const target = await fs.promises.open(temp, "w");
    try {
      await target.write(patched.head);
      const piece = Buffer.alloc(1024 * 1024);
      let at = patched.cut;
      for (;;) {
        const read = await source.read(piece, 0, piece.length, at);
        if (read.bytesRead === 0) break;
        await target.write(piece.subarray(0, read.bytesRead));
        at += read.bytesRead;
      }
    } finally {
      await target.close();
    }
  } finally {
    await source.close();
  }
  await fs.promises.rename(temp, file);
  return true;
}
