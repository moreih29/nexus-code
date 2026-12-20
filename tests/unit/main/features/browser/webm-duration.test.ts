import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  withDuration,
  writeWebmDuration,
} from "../../../../../src/main/features/browser/webm-duration";

const EBML = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x81, 0x00]);
const SEGMENT = Buffer.from([
  0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
]);
const SCALE = Buffer.from([0x2a, 0xd7, 0xb1, 0x83, 0x0f, 0x42, 0x40]);
const CLUSTER = Buffer.from([0x1f, 0x43, 0xb6, 0x75, 0x82, 0xaa, 0xbb]);

function info(...children: Buffer[]): Buffer {
  const data = Buffer.concat(children);
  return Buffer.concat([Buffer.from([0x15, 0x49, 0xa9, 0x66, 0x80 | data.length]), data]);
}

function recorded(): Buffer {
  return Buffer.concat([EBML, SEGMENT, info(SCALE), CLUSTER]);
}

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-webm-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("withDuration", () => {
  test("adds the length to the info of a recording that has none", () => {
    const patched = withDuration(recorded(), 6.5);
    if (!patched) throw new Error("not patched");
    const at = patched.head.indexOf(Buffer.from([0x44, 0x89, 0x88]));
    expect(at).toBeGreaterThan(0);
    expect(patched.head.readDoubleBE(at + 3)).toBe(6500);
    expect(patched.head.length).toBe(patched.cut + 7 + 11);
  });

  test("the info's size grows by the length it gained", () => {
    const patched = withDuration(recorded(), 1);
    if (!patched) throw new Error("not patched");
    const sizeAt = EBML.length + SEGMENT.length + 4;
    expect(patched.head[sizeAt]).toBe(0x01);
    expect(Number(patched.head.readBigUInt64BE(sizeAt) & 0x00ffffffffffffffn)).toBe(
      SCALE.length + 11,
    );
  });

  test("leaves a file that has a length, or is not a WebM recording, alone", () => {
    const duration = Buffer.from([0x44, 0x89, 0x84, 0, 0, 0, 0]);
    expect(withDuration(Buffer.concat([EBML, SEGMENT, info(SCALE, duration)]), 2)).toBeNull();
    expect(withDuration(Buffer.from("not a video at all"), 2)).toBeNull();
  });
});

describe("writeWebmDuration", () => {
  test("rewrites the file with the length in it and everything after it kept", async () => {
    const file = path.join(dir, "clip.webm");
    fs.writeFileSync(file, recorded());

    expect(await writeWebmDuration(file, 3)).toBe(true);

    const written = fs.readFileSync(file);
    expect(written.subarray(written.length - CLUSTER.length)).toEqual(CLUSTER);
    expect(written.length).toBe(recorded().length + 7 + 11);
    expect(fs.existsSync(`${file}.part`)).toBe(false);
  });

  test("does nothing for a recording with no length to write", async () => {
    const file = path.join(dir, "clip.webm");
    fs.writeFileSync(file, recorded());
    expect(await writeWebmDuration(file, 0)).toBe(false);
    expect(fs.readFileSync(file)).toEqual(recorded());
  });
});
