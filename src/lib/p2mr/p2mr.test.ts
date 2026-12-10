// @vitest-environment node
/**
 * Checked against shrincsnet/bitcoin-dev's consensus test vectors
 * (src/test/data/p2mr_hybrid_secp256k1_vectors.json, branch
 * 26-12-08-p2mr-shrincs-p521) and the Tripwire address of doc/p2mr-pqc.md.
 */
import { describe, expect, it } from "vitest";
import { Network } from "@caravan/bitcoin";
import { Psbt, Transaction } from "bitcoinjs-lib-v6";
import vectors from "./__fixtures__/p2mr_hybrid_secp256k1_vectors.json";
import {
  LEAF_VERSION_ECC,
  LEAF_VERSION_PQC,
  MrPolicy,
  decodeP2mrAddress,
  descriptorChecksum,
  keyVersion,
  parseDescriptor,
} from "./policy";
import {
  addSignatures,
  buildP2mrPsbt,
  collectSignatures,
  countLeafSignatures,
  finalizeP2mr,
  leafWitness,
  readSignatures,
} from "./psbt";
import { p2mrSighash, type Prevout } from "./sighash";
import { leafWitnessSize, p2mrTxVsize } from "./size";

const { keys } = vectors;
const valid = vectors.vectors.filter((v) => v.error === null);

/** The vectors' tree: a 0x07 PQC leaf and a 98-byte ECC leaf. */
const policy = new MrPolicy(
  "mr({pk_mr(hybrid(@0,@1,@2)),pk_mr(p521(@1,@2))})",
  [keys.shrincs_pubkey, keys.p521_pubkey, keys.secp256k1_pubkey],
);
const leafFor = (version: number) =>
  policy.leaves.find((l) => l.leafVersion === version)!;

function parsePrevout(hex: string): Prevout {
  const b = Buffer.from(hex, "hex");
  const value = Number(b.readBigUInt64LE(0));
  const len = b[8];
  return { value, script: b.subarray(9, 9 + len) };
}

describe("P2MR policy against the consensus vectors", () => {
  it("builds the same leaf scripts, hashes, control blocks and root", () => {
    for (const v of vectors.vectors) {
      const leaf = leafFor(v.leaf_version);
      expect(leaf.script.toString("hex")).toBe(v.leaf_script);
      expect(leaf.leafHash.toString("hex")).toBe(v.leaf_hash);
      expect(leaf.controlBlock.toString("hex")).toBe(v.control_block);
      expect(leaf.scriptKeys[0].toString("hex")).toBe(v.pubkey);
      expect(policy.merkleRoot.toString("hex")).toBe(v.merkle_root);
      expect(policy.scriptPubKey.toString("hex")).toBe(v.script_pubkey);
      expect(keyVersion(leaf.leaf.keys[0])).toBe(v.key_version);
    }
    expect(leafFor(LEAF_VERSION_PQC).scriptKeys[0].toString("hex")).toBe(
      keys.pqc_pubkey_0x07,
    );
    expect(leafFor(LEAF_VERSION_ECC).scriptKeys[0].toString("hex")).toBe(
      keys.ecc_pubkey_98,
    );
  });

  it("computes the signature message for every hash type", () => {
    for (const v of vectors.vectors) {
      const tx = Transaction.fromHex(v.unsigned_tx);
      const sighash = p2mrSighash(
        tx,
        v.prevouts.map(parsePrevout),
        v.input_index,
        v.hash_type,
        Buffer.from(v.leaf_hash, "hex"),
        v.key_version,
      );
      expect(sighash.toString("hex"), v.comment).toBe(v.sighash);
    }
  });

  it("assembles the witness and the signed transaction", () => {
    for (const v of valid) {
      const leaf = leafFor(v.leaf_version);
      const witness = leafWitness(leaf, [
        {
          scriptKey: Buffer.from(v.pubkey, "hex"),
          leafHash: leaf.leafHash,
          signature: Buffer.from(v.signature, "hex"),
        },
      ]);
      expect(witness?.map((w) => w.toString("hex"))).toEqual(v.witness);
      const tx = Transaction.fromHex(v.unsigned_tx);
      tx.setWitness(v.input_index, witness!);
      expect(tx.toHex(), v.comment).toBe(v.tx);
    }
  });

  it("estimates the exact witness and virtual size", () => {
    for (const v of valid) {
      const leaf = leafFor(v.leaf_version);
      const tx = Transaction.fromHex(v.tx);
      const shrincsSize = v.shrincs_sig ? v.shrincs_sig.length / 2 : undefined;
      const eccHashType =
        v.leaf_version === LEAF_VERSION_ECC && v.hash_type !== 0;
      if (eccHashType) continue; // the estimate assumes SIGHASH_DEFAULT on ECC leaves
      expect(leafWitnessSize(leaf, shrincsSize)).toBe(
        tx.ins[0].witness.reduce(
          (s, w) => s + (w.length < 0xfd ? 1 : 3) + w.length,
          1,
        ),
      );
      expect(
        p2mrTxVsize(
          leaf,
          1,
          tx.outs.map((o) => o.script.length),
          shrincsSize,
        ),
      ).toBe(tx.virtualSize());
    }
  });

  it("round-trips through a PSBT to the same signed transaction", () => {
    for (const v of valid) {
      const unsigned = Transaction.fromHex(v.unsigned_tx);
      const leafIndex = policy.leaves.indexOf(leafFor(v.leaf_version));
      const leaf = policy.leaves[leafIndex];
      const psbt = buildP2mrPsbt({
        policy,
        leafIndex,
        network: Network.TESTNET,
        inputs: unsigned.ins.map((input, i) => ({
          txid: Buffer.from(input.hash).reverse().toString("hex"),
          vout: input.index,
          valueSats: parsePrevout(v.prevouts[i]).value,
        })),
        outputs: [],
      });
      // The vectors' output is a P2WPKH script; add it the way a coordinator would.
      const p = Psbt.fromBase64(psbt);
      unsigned.outs.forEach((o) =>
        p.addOutput({ script: o.script, value: o.value }),
      );
      const withOutput = p.toBase64();
      const signed = addSignatures(withOutput, 0, [
        {
          scriptKey: Buffer.from(v.pubkey, "hex"),
          leafHash: leaf.leafHash,
          signature: Buffer.from(v.signature, "hex"),
        },
      ]);
      expect(readSignatures(signed)[0]).toHaveLength(1);
      expect(
        countLeafSignatures(leaf, collectSignatures(withOutput, [signed])),
      ).toBe(1);
      const { hex } = finalizeP2mr(policy, leafIndex, withOutput, [signed]);
      expect(hex).toBe(v.tx);
    }
  });
});

describe("Tripwire", () => {
  const K =
    "0000bfe86a12f143db5220fa5bd86835014a0e76e7cfa755febe50605ecd89c1b25cec53c71b436fe869b5f23ef380e0b85791fde78ff190f76f9341a05414474ad8";

  it("matches the published Tripwire address", () => {
    const tripwire = new MrPolicy(`mr({pk_mr(p521(${K})),pk_mr(p521(${K}))})`);
    expect(tripwire.keysInfo).toEqual([K]);
    expect(tripwire.address("tb")).toBe(
      "tb1zd8qd9ha9sult899pgpjqd7lqwfnsjkta98djs533e084rcpuhhpqye7xhs",
    );
    expect(decodeP2mrAddress(tripwire.address("tb"))).toEqual(
      tripwire.merkleRoot,
    );
  });
});

describe("parsing", () => {
  const S = keys.shrincs_pubkey;
  const P = keys.p521_pubkey;
  const X = keys.secp256k1_pubkey;

  it("reads inline BDK descriptors into the Ledger template form", () => {
    const inline = `mr({pk_mr(hybrid(${S},${P},${X})),pk_mr(p521(${P},${X}))})`;
    const parsed = new MrPolicy(`${inline}#${descriptorChecksum(inline)}`);
    expect(parsed.template).toBe(
      "mr({pk_mr(hybrid(@0,@1,@2)),pk_mr(p521(@1,@2))})",
    );
    expect(parsed.merkleRoot).toEqual(policy.merkleRoot);
    expect(parsed.inlineDescriptor()).toBe(
      `${inline}#${descriptorChecksum(inline)}`,
    );
  });

  it("accepts the wrapped key form and key origins", () => {
    const origin = "[f5acc2fd/360'/1'/0'/0']";
    const { keysInfo } = parseDescriptor(
      `mr({pk_mr(hybrid(shrincs(${origin}${S}),p521(${P}))),pk_mr(p521(${P}))})`,
    );
    expect(keysInfo).toEqual([`${origin}${S}`, P]);
  });

  it("computes BIP 380 checksums", () => {
    expect(descriptorChecksum("raw(deadbeef)")).toBe("89f8spxm");
  });

  it("rejects mixed leaves, bad thresholds and wrong key sizes", () => {
    expect(() =>
      parseDescriptor(`mr(multi_mr(2,shrincs(${S}),p521(${P})))`),
    ).toThrow(/mix/);
    expect(() =>
      parseDescriptor(`mr(multi_mr(3,shrincs(${S}),shrincs(${S})))`),
    ).toThrow(/k <= n/);
    expect(() => parseDescriptor(`mr(pk_mr(shrincs(${P})))`)).toThrow(
      /48 bytes/,
    );
  });

  it("warns about one-leaf trees and trees with no PQC leaf", () => {
    expect(new MrPolicy(`mr(pk_mr(shrincs(${S})))`).warnings().join()).toMatch(
      /anyone/,
    );
    expect(
      new MrPolicy(`mr({pk_mr(p521(${P})),pk_mr(p521(${P},${X}))})`)
        .warnings()
        .join(),
    ).toMatch(/post-quantum/);
    expect(policy.warnings()).toEqual([]);
  });
});

describe("multi_mr", () => {
  // Distinct SHRINCS keys made by flipping a byte of the vectors' key.
  const shrincs = [0, 1, 2].map((i) => {
    const k = Buffer.from(keys.shrincs_pubkey, "hex");
    k[47] ^= i;
    return k.toString("hex");
  });
  const vault = new MrPolicy(
    `mr({multi_mr(2,shrincs(${shrincs[0]}),shrincs(${shrincs[1]}),shrincs(${shrincs[2]})),pk_mr(p521(${keys.p521_pubkey}))})`,
  );
  const leaf = vault.leaves[0];

  it("scripts k-of-n with CHECKSIG, CHECKSIGADD and NUMEQUAL", () => {
    const pushes = shrincs.map((k) => `3101${k}`);
    expect(leaf.script.toString("hex")).toBe(
      `${pushes[0]}ac${pushes[1]}ba${pushes[2]}ba529c`,
    );
    expect(vault.template).toBe(
      "mr({multi_mr(2,shrincs(@0),shrincs(@1),shrincs(@2)),pk_mr(p521(@3))})",
    );
  });

  it("puts signatures last key first, with empty elements for non-signers", () => {
    const sig = (i: number) => ({
      scriptKey: leaf.scriptKeys[i],
      leafHash: leaf.leafHash,
      signature: Buffer.from([0xa0 + i]),
    });
    const hex = (w: Buffer[] | null) => w?.map((x) => x.toString("hex"));
    expect(hex(leafWitness(leaf, [sig(0), sig(2)]))?.slice(0, 3)).toEqual([
      "a2",
      "",
      "a0",
    ]);
    // Three signatures for a 2-of-3: keep the last two, like the Ledger client.
    expect(
      hex(leafWitness(leaf, [sig(0), sig(1), sig(2)]))?.slice(0, 3),
    ).toEqual(["a2", "a1", ""]);
    expect(leafWitness(leaf, [sig(1)])).toBeNull();
  });
});
