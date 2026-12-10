import type { Transaction } from "bitcoinjs-lib-v6";
import { compactSize, sha256b, taggedHash } from "./bytes";

export const SIGHASH_DEFAULT = 0x00;
export const SIGHASH_ALL = 0x01;
export const SIGHASH_NONE = 0x02;
export const SIGHASH_SINGLE = 0x03;
export const SIGHASH_ANYONECANPAY = 0x80;

const VALID_HASH_TYPES = new Set([0x00, 0x01, 0x02, 0x03, 0x81, 0x82, 0x83]);

export interface Prevout {
  value: number;
  script: Buffer;
}

const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0);
  return b;
};
const u64 = (n: number) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
};
const withLength = (data: Buffer) =>
  Buffer.concat([compactSize(data.length), data]);

/**
 * The signature hash of a P2MR script-path spend: BIP 341's signature
 * message with BIP 342's extension (ext_flag 1), where `keyVersion` is the
 * key type in the PQC leaf version, 0 for 66-byte P-521 keys and 0x06 for
 * P-521 + secp256k1 keys (doc/p2mr-pqc.md).
 */
export function p2mrSighash(
  tx: Transaction,
  prevouts: Prevout[],
  inputIndex: number,
  hashType: number,
  leafHash: Buffer,
  keyVersion: number,
  annex?: Buffer,
): Buffer {
  if (!VALID_HASH_TYPES.has(hashType)) {
    throw new Error(`Invalid hash type ${hashType}`);
  }
  if (prevouts.length !== tx.ins.length) {
    throw new Error("Need the output spent by every input");
  }
  const outputType = hashType === SIGHASH_DEFAULT ? SIGHASH_ALL : hashType & 3;
  const anyoneCanPay = (hashType & SIGHASH_ANYONECANPAY) !== 0;
  const parts: Buffer[] = [
    Buffer.from([0x00]), // sighash epoch
    Buffer.from([hashType]),
    u32(tx.version),
    u32(tx.locktime),
  ];

  if (!anyoneCanPay) {
    parts.push(
      sha256b(
        Buffer.concat(tx.ins.map((i) => Buffer.concat([i.hash, u32(i.index)]))),
      ),
      sha256b(Buffer.concat(prevouts.map((p) => u64(p.value)))),
      sha256b(Buffer.concat(prevouts.map((p) => withLength(p.script)))),
      sha256b(Buffer.concat(tx.ins.map((i) => u32(i.sequence)))),
    );
  }
  if (outputType === SIGHASH_ALL) {
    parts.push(
      sha256b(
        Buffer.concat(
          tx.outs.map((o) =>
            Buffer.concat([u64(o.value), withLength(o.script)]),
          ),
        ),
      ),
    );
  }

  parts.push(Buffer.from([2 + (annex ? 1 : 0)])); // ext_flag 1, annex bit
  if (anyoneCanPay) {
    const input = tx.ins[inputIndex];
    parts.push(
      input.hash,
      u32(input.index),
      u64(prevouts[inputIndex].value),
      withLength(prevouts[inputIndex].script),
      u32(input.sequence),
    );
  } else {
    parts.push(u32(inputIndex));
  }
  if (annex) parts.push(sha256b(withLength(annex)));
  if (outputType === SIGHASH_SINGLE) {
    const output = tx.outs[inputIndex];
    if (!output) throw new Error("SIGHASH_SINGLE without a matching output");
    parts.push(
      sha256b(Buffer.concat([u64(output.value), withLength(output.script)])),
    );
  }

  parts.push(leafHash, Buffer.from([keyVersion]), u32(0xffffffff));
  return taggedHash("TapSighash", Buffer.concat(parts));
}
