import { compactSizeLength } from "./bytes";
import {
  isPqcKey,
  SCHEME_P521,
  SCHEME_SECP256K1,
  type LeafInfo,
  type MrKey,
} from "./policy";

export const SHRINCS_STATELESS_SIGNATURE_SIZE = 5777;
export const P521_SIGNATURE_SIZE = 132;
export const SECP256K1_SIGNATURE_SIZE = 64;

/**
 * A Ledger SHRINCS key's stateful signature size after `counter` earlier
 * ones (548 bytes first, up to 789); its tree has 17 leaves.
 */
export const LEDGER_STATEFUL_CAPACITY = 17;
export function ledgerStatefulSignatureSize(counter: number): number {
  const depth = Math.min(counter + 1, 16);
  return 1 + 16 + Math.floor((depth + 7) / 8) + 2 + 32 * 16 + 16 * depth;
}

/**
 * The largest signature of `key` as it goes in the witness, with SHRINCS
 * signatures of `shrincsSize` bytes. PQC signatures always carry a hash type
 * byte; ECC ones do under SIGHASH_DEFAULT only if `eccHashType`.
 */
export function signatureSize(
  key: MrKey,
  shrincsSize = SHRINCS_STATELESS_SIGNATURE_SIZE,
  eccHashType = false,
): number {
  const secp = key.schemes & SCHEME_SECP256K1 ? SECP256K1_SIGNATURE_SIZE : 0;
  const p521 = key.schemes & SCHEME_P521 ? P521_SIGNATURE_SIZE : 0;
  if (isPqcKey(key)) return secp + p521 + shrincsSize + 1;
  return secp + p521 + (eccHashType ? 1 : 0);
}

const item = (size: number) => compactSizeLength(size) + size;

/** Witness bytes (= weight units) of one input spent through `leaf`. */
export function leafWitnessSize(
  leaf: LeafInfo,
  shrincsSize = SHRINCS_STATELESS_SIGNATURE_SIZE,
): number {
  const sigs = leaf.leaf.keys
    .map((k) => signatureSize(k, shrincsSize))
    .sort((a, b) => b - a);
  const signing = leaf.leaf.threshold ?? 1;
  const elements = leaf.leaf.keys.length + 2;
  return (
    compactSizeLength(elements) +
    sigs.slice(0, signing).reduce((s, size) => s + item(size), 0) +
    (leaf.leaf.keys.length - signing) * item(0) +
    item(leaf.script.length) +
    item(leaf.controlBlock.length)
  );
}

/**
 * Virtual size of a transaction spending `numInputs` P2MR coins through
 * `leaf`, to outputs whose scripts are `outputScriptSizes` bytes.
 */
export function p2mrTxVsize(
  leaf: LeafInfo,
  numInputs: number,
  outputScriptSizes: number[],
  shrincsSize = SHRINCS_STATELESS_SIGNATURE_SIZE,
): number {
  const base =
    4 + // version
    compactSizeLength(numInputs) +
    numInputs * (32 + 4 + 1 + 4) + // outpoint, empty scriptSig, sequence
    compactSizeLength(outputScriptSizes.length) +
    outputScriptSizes.reduce((s, size) => s + 8 + item(size), 0) +
    4; // locktime
  const witness = 2 + numInputs * leafWitnessSize(leaf, shrincsSize);
  return Math.ceil((base * 4 + witness) / 4);
}
