/**
 * PSBTs for P2MR spends, with the proprietary fields that both the Ledger
 * prototype and shrincsnet's BDK use:
 *
 *   key   = 0xFC ‖ 0x04 ‖ "p2mr" ‖ subtype ‖ key data
 *   0x00  key data: control block            value: leaf script
 *   0x01  key data: key as pushed ‖ leaf hash value: signature, as in the witness
 *
 * A signer signs, for each of its keys, every leaf the input carries the
 * script of; so an input should carry only the leaf it will be spent through.
 */

import { Psbt, Transaction, address as btcAddress } from "bitcoinjs-lib-v6";
import { Network, networkData } from "@caravan/bitcoin";
import {
  decodeP2mrAddress,
  p2mrScriptPubKey,
  requiredSignatures,
  type LeafInfo,
  type MrPolicy,
} from "./policy";

const PROPRIETARY = 0xfc;
const PREFIX = Buffer.from("p2mr", "ascii");
export const LEAF_SCRIPT_SUBTYPE = 0x00;
export const SIGNATURE_SUBTYPE = 0x01;

const proprietaryKey = (subtype: number, keyData: Buffer) =>
  Buffer.concat([
    Buffer.from([PROPRIETARY, PREFIX.length]),
    PREFIX,
    Buffer.from([subtype]),
    keyData,
  ]);

export const leafScriptKey = (controlBlock: Buffer) =>
  proprietaryKey(LEAF_SCRIPT_SUBTYPE, controlBlock);

export const signatureKey = (scriptKey: Buffer, leafHash: Buffer) =>
  proprietaryKey(SIGNATURE_SUBTYPE, Buffer.concat([scriptKey, leafHash]));

/** The subtype and key data of a P2MR proprietary key, or null for any other key. */
function parseProprietaryKey(
  key: Buffer,
): { subtype: number; data: Buffer } | null {
  const head = 2 + PREFIX.length;
  if (
    key.length <= head ||
    key[0] !== PROPRIETARY ||
    key[1] !== PREFIX.length ||
    !key.subarray(2, head).equals(PREFIX)
  ) {
    return null;
  }
  return { subtype: key[head], data: key.subarray(head + 1) };
}

/**
 * bitcoinjs parameters for a network. Caravan's networkData has no signet
 * case; signet's addresses and PSBT encoding are testnet's.
 */
export const bitcoinjsNetwork = (network: Network) =>
  networkData(network === Network.SIGNET ? Network.TESTNET : network);

/** The scriptPubKey for any address, P2MR included (bitcoinjs only warns on v2). */
export function outputScript(address: string, network: Network): Buffer {
  const program = decodeP2mrAddress(address);
  if (program) return p2mrScriptPubKey(program);
  return btcAddress.toOutputScript(address, bitcoinjsNetwork(network));
}

export interface P2mrSpendInput {
  txid: string;
  vout: number;
  valueSats: number;
}

export interface P2mrSpendOutput {
  address: string;
  valueSats: number;
}

/**
 * An unsigned PSBT spending P2MR coins of `policy` through the leaf at
 * `leafIndex`. Every input carries the witness UTXO (the signature message
 * commits to the amounts) and that leaf's script.
 */
export function buildP2mrPsbt({
  policy,
  leafIndex,
  inputs,
  outputs,
  network,
  locktime = 0,
}: {
  policy: MrPolicy;
  leafIndex: number;
  inputs: P2mrSpendInput[];
  outputs: P2mrSpendOutput[];
  network: Network;
  locktime?: number;
}): string {
  const leaf = policy.leaves[leafIndex];
  if (!leaf) throw new Error(`No leaf ${leafIndex}`);
  const psbt = new Psbt({ network: bitcoinjsNetwork(network) });
  psbt.setVersion(2);
  psbt.setLocktime(locktime);
  inputs.forEach((input, i) => {
    psbt.addInput({
      hash: input.txid,
      index: input.vout,
      sequence: 0xfffffffd,
      witnessUtxo: { script: policy.scriptPubKey, value: input.valueSats },
    });
    psbt.addUnknownKeyValToInput(i, {
      key: leafScriptKey(leaf.controlBlock),
      value: leaf.script,
    });
  });
  outputs.forEach((output) =>
    psbt.addOutput({
      script: outputScript(output.address, network),
      value: output.valueSats,
    }),
  );
  return psbt.toBase64();
}

export interface P2mrSignature {
  /** The key as the leaf script pushes it. */
  scriptKey: Buffer;
  leafHash: Buffer;
  signature: Buffer;
}

const loadPsbt = (encoded: string) => {
  const text = encoded.trim();
  return /^[0-9a-f]+$/i.test(text) ? Psbt.fromHex(text) : Psbt.fromBase64(text);
};

/** The P2MR signatures in a PSBT, per input. */
export function readSignatures(psbtText: string): P2mrSignature[][] {
  return loadPsbt(psbtText).data.inputs.map((input) =>
    (input.unknownKeyVals ?? []).flatMap(({ key, value }) => {
      const parsed = parseProprietaryKey(key);
      if (
        !parsed ||
        parsed.subtype !== SIGNATURE_SUBTYPE ||
        parsed.data.length <= 32
      ) {
        return [];
      }
      return [
        {
          scriptKey: parsed.data.subarray(0, parsed.data.length - 32),
          leafHash: parsed.data.subarray(parsed.data.length - 32),
          signature: value,
        },
      ];
    }),
  );
}

/** Add the signatures of a PSBT for one input, as a signer would. */
export function addSignatures(
  psbtText: string,
  inputIndex: number,
  signatures: P2mrSignature[],
): string {
  const psbt = loadPsbt(psbtText);
  signatures.forEach((s) =>
    psbt.addUnknownKeyValToInput(inputIndex, {
      key: signatureKey(s.scriptKey, s.leafHash),
      value: s.signature,
    }),
  );
  return psbt.toBase64();
}

/** Same transaction? Signatures from a PSBT of another one must not mix in. */
function unsignedTxOf(psbtText: string): Buffer {
  return Buffer.from(
    (
      loadPsbt(psbtText).data.globalMap.unsignedTx as unknown as {
        toBuffer(): Buffer;
      }
    ).toBuffer(),
  );
}

/** Every distinct signature across copies of the same PSBT, per input. */
export function collectSignatures(
  unsignedPsbt: string,
  signedPsbts: string[],
): P2mrSignature[][] {
  const tx = unsignedTxOf(unsignedPsbt);
  const inputs = readSignatures(unsignedPsbt);
  signedPsbts.forEach((signed) => {
    if (!unsignedTxOf(signed).equals(tx)) {
      throw new Error("A signed PSBT is for a different transaction");
    }
    readSignatures(signed).forEach((sigs, i) => {
      sigs.forEach((sig) => {
        const seen = inputs[i].some(
          (s) =>
            s.scriptKey.equals(sig.scriptKey) &&
            s.leafHash.equals(sig.leafHash),
        );
        if (!seen) inputs[i].push(sig);
      });
    });
  });
  return inputs;
}

/**
 * The witness of a spend through `leaf`: a signature or an empty element per
 * key, last key first (OP_CHECKSIGADD pops them in script order), then the
 * script and the control block. Uses at most `threshold` signatures, picked
 * from the last key backwards, like the Ledger client. Null if too few.
 */
export function leafWitness(
  leaf: LeafInfo,
  signatures: P2mrSignature[],
): Buffer[] | null {
  let needed = requiredSignatures(leaf.leaf);
  const stack: Buffer[] = [];
  [...leaf.scriptKeys].reverse().forEach((scriptKey) => {
    const found = signatures.find(
      (s) => s.scriptKey.equals(scriptKey) && s.leafHash.equals(leaf.leafHash),
    );
    if (found && needed > 0) {
      needed -= 1;
      stack.push(found.signature);
    } else {
      stack.push(Buffer.alloc(0));
    }
  });
  return needed === 0 ? [...stack, leaf.script, leaf.controlBlock] : null;
}

/** How many of the leaf's keys have signed every input. */
export function countLeafSignatures(
  leaf: LeafInfo,
  perInput: P2mrSignature[][],
): number {
  if (perInput.length === 0) return 0;
  return Math.min(
    ...perInput.map(
      (sigs) =>
        leaf.scriptKeys.filter((k) =>
          sigs.some(
            (s) => s.scriptKey.equals(k) && s.leafHash.equals(leaf.leafHash),
          ),
        ).length,
    ),
  );
}

/** Assemble the signed transaction for a spend through the leaf at `leafIndex`. */
export function finalizeP2mr(
  policy: MrPolicy,
  leafIndex: number,
  unsignedPsbt: string,
  signedPsbts: string[],
): { hex: string; txid: string } {
  const leaf = policy.leaves[leafIndex];
  const tx = Transaction.fromBuffer(unsignedTxOf(unsignedPsbt));
  const perInput = collectSignatures(unsignedPsbt, signedPsbts);
  perInput.forEach((sigs, i) => {
    const witness = leafWitness(leaf, sigs);
    if (!witness) {
      throw new Error(
        `Input ${i} has ${countLeafSignatures(leaf, [sigs])} of the ${requiredSignatures(leaf.leaf)} signatures it needs`,
      );
    }
    tx.setWitness(i, witness);
  });
  return { hex: tx.toHex(), txid: tx.getId() };
}
