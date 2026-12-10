import { sha256 } from "@noble/hashes/sha2";

export const toHex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

export function fromHex(hex: string): Buffer {
  if (!/^([0-9a-fA-F]{2})*$/.test(hex)) throw new Error(`Not hex: ${hex}`);
  return Buffer.from(hex, "hex");
}

export function compactSize(n: number): Buffer {
  if (n < 0xfd) return Buffer.from([n]);
  if (n <= 0xffff) {
    const b = Buffer.alloc(3);
    b[0] = 0xfd;
    b.writeUInt16LE(n, 1);
    return b;
  }
  const b = Buffer.alloc(5);
  b[0] = 0xfe;
  b.writeUInt32LE(n, 1);
  return b;
}

/** Bytes needed to serialize `n` as a compact size. */
export const compactSizeLength = (n: number) =>
  n < 0xfd ? 1 : n <= 0xffff ? 3 : 5;

const OP_PUSHDATA1 = 0x4c;
const OP_PUSHDATA2 = 0x4d;

/** A minimal script push of `data`. */
export function push(data: Uint8Array): Buffer {
  const len = data.length;
  if (len < OP_PUSHDATA1) return Buffer.concat([Buffer.from([len]), data]);
  if (len <= 0xff) {
    return Buffer.concat([Buffer.from([OP_PUSHDATA1, len]), data]);
  }
  if (len <= 0xffff) {
    const head = Buffer.alloc(3);
    head[0] = OP_PUSHDATA2;
    head.writeUInt16LE(len, 1);
    return Buffer.concat([head, data]);
  }
  throw new Error("Push too long");
}

export const sha256b = (data: Uint8Array) => Buffer.from(sha256(data));

const tagCache = new Map<string, Buffer>();

/** BIP 340 tagged hash with SHA-256. */
export function taggedHash(tag: string, data: Uint8Array): Buffer {
  let tagHash = tagCache.get(tag);
  if (!tagHash) {
    tagHash = sha256b(Buffer.from(tag, "utf8"));
    tagCache.set(tag, tagHash);
  }
  return sha256b(Buffer.concat([tagHash, tagHash, data]));
}
