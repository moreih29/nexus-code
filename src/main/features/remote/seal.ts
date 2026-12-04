import { promisify } from "node:util";
import { deflateRaw, inflateRaw, constants as zlib } from "node:zlib";
import {
  aadOf,
  DEFLATED_FRAME_TAG,
  type Delivered,
  type DeviceId,
  MAX_FRAME_BYTES,
  type Outgoing,
  type SealedEnvelope,
  SealedEnvelopeSchema,
} from "../../../../packages/remote-protocol/src";
import { fromBase64Url, toBase64Url } from "./account-key";
import { sodium } from "./sodium";

export interface RoomKey {
  readonly kid: number;
  readonly key: Uint8Array;
}

const deflate = promisify(deflateRaw);
const inflate = promisify(inflateRaw);

export const DEFLATE_MIN_BYTES = 4096;

async function plaintextOf(envelope: SealedEnvelope, compress: boolean): Promise<Uint8Array> {
  const json = Buffer.from(JSON.stringify(envelope), "utf8");
  if (!compress || json.byteLength < DEFLATE_MIN_BYTES) return json;
  const packed = await deflate(json, { level: zlib.Z_BEST_SPEED });
  if (packed.byteLength + 1 >= json.byteLength) return json;
  const plain = new Uint8Array(packed.byteLength + 1);
  plain[0] = DEFLATED_FRAME_TAG;
  plain.set(packed, 1);
  return plain;
}

async function textOf(plain: Uint8Array): Promise<string> {
  if (plain[0] !== DEFLATED_FRAME_TAG) return new TextDecoder().decode(plain);
  const json = await inflate(plain.subarray(1), { maxOutputLength: MAX_FRAME_BYTES });
  return json.toString("utf8");
}

export async function sealMessage(options: {
  room: RoomKey;
  from: DeviceId;
  to: string;
  seq: number;
  envelope: SealedEnvelope;
  compress?: boolean;
}): Promise<Outgoing> {
  const lib = await sodium();
  const { room, from, to, seq } = options;
  const plain = await plaintextOf(options.envelope, options.compress === true);
  const nonce = lib.randombytes_buf(lib.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES);
  const box = lib.crypto_aead_xchacha20poly1305_ietf_encrypt(
    plain,
    aadOf({ from, to, seq, kid: room.kid }),
    null,
    nonce,
    room.key,
  );
  return { t: "send", to, seq, kid: room.kid, nonce: toBase64Url(nonce), box: toBase64Url(box) };
}

export async function openMessage(room: RoomKey, frame: Delivered): Promise<SealedEnvelope | null> {
  if (frame.kid !== room.kid) return null;
  const lib = await sodium();
  try {
    const plain = lib.crypto_aead_xchacha20poly1305_ietf_decrypt(
      null,
      fromBase64Url(frame.box),
      aadOf(frame),
      fromBase64Url(frame.nonce),
      room.key,
    );
    const parsed = SealedEnvelopeSchema.safeParse(JSON.parse(await textOf(plain)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
