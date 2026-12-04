import { describe, expect, test } from "bun:test";
import { deflateRawSync } from "node:zlib";
import {
  aadOf,
  type Delivered,
  MAX_FRAME_BYTES,
  type SealedEnvelope,
} from "../../../../../packages/remote-protocol/src";
import {
  newAccountKey,
  roomKeyOf,
  toBase64Url,
} from "../../../../../src/main/features/remote/account-key";
import {
  DEFLATE_MIN_BYTES,
  openMessage,
  type RoomKey,
  sealMessage,
} from "../../../../../src/main/features/remote/seal";
import { sodium } from "../../../../../src/main/features/remote/sodium";

async function roomKey(): Promise<RoomKey> {
  return { kid: 1, key: roomKeyOf(await newAccountKey()) };
}

function envelope(text: string): SealedEnvelope {
  return {
    epoch: "e".repeat(22),
    peer: "p".repeat(22),
    message: { jsonrpc: "2.0", id: 1, result: { text } },
  };
}

async function sealed(room: RoomKey, body: SealedEnvelope, compress: boolean) {
  const frame = await sealMessage({ room, from: "a", to: "b", seq: 1, envelope: body, compress });
  return { ...frame, t: "message", from: "a" } as Delivered;
}

describe("a sealed message", () => {
  test("goes deflated when asked, smaller, and opens to the same envelope", async () => {
    const room = await roomKey();
    const body = envelope("line of a log\n".repeat(40_000));
    const plain = await sealed(room, body, false);
    const packed = await sealed(room, body, true);
    expect(packed.box.length * 20).toBeLessThan(plain.box.length);
    expect(await openMessage(room, packed)).toEqual(body);
    expect(await openMessage(room, plain)).toEqual(body);
  });

  test("stays as JSON when small or when deflating would not make it smaller", async () => {
    const room = await roomKey();
    const small = envelope("x".repeat(DEFLATE_MIN_BYTES / 2));
    expect((await sealed(room, small, true)).box).toHaveLength(
      (await sealed(room, small, false)).box.length,
    );
    const noise = envelope(toBase64Url(crypto.getRandomValues(new Uint8Array(30_000))));
    const packed = await sealed(room, noise, true);
    expect(await openMessage(room, packed)).toEqual(noise);
  });

  test("a deflated frame that inflates past the frame limit does not open", async () => {
    const room = await roomKey();
    const lib = await sodium();
    const json = Buffer.from(JSON.stringify(envelope("x".repeat(MAX_FRAME_BYTES + 10))), "utf8");
    const plain = Buffer.concat([Buffer.from([0]), deflateRawSync(json)]);
    const frame = { from: "a", to: "b", seq: 1, kid: room.kid };
    const nonce = lib.randombytes_buf(lib.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES);
    const box = lib.crypto_aead_xchacha20poly1305_ietf_encrypt(
      plain,
      aadOf(frame),
      null,
      nonce,
      room.key,
    );
    const delivered = {
      ...frame,
      t: "message",
      nonce: toBase64Url(nonce),
      box: toBase64Url(box),
    } as Delivered;
    expect(await openMessage(room, delivered)).toBeNull();
  });
});
