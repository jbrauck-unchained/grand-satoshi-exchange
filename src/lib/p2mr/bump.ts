/**
 * Speeding up a stuck P2MR spend by replace-by-fee: the same inputs and the
 * same payments, with more fee taken from the change. GSE's spends signal
 * replaceability (sequence 0xfffffffd), and switching to a smaller leaf can
 * make the replacement much cheaper than the original.
 *
 * Bitcoin Core accepts a replacement that pays at least the original's fee
 * plus the incremental relay fee for its own size, at a higher fee rate.
 */

import type { Network } from "@caravan/bitcoin";
import type { EsploraTx } from "../chain";
import {
  outputScript,
  type P2mrSpendInput,
  type P2mrSpendOutput,
} from "./psbt";
import type { MrPolicy } from "./policy";
import { p2mrTxVsize } from "./size";
import { DUST_SATS } from "../spend";

/** Core's default incremental relay fee, in sat/vB. */
export const INCREMENTAL_RELAY_FEE = 1;

export interface Replacement {
  inputs: P2mrSpendInput[];
  outputs: P2mrSpendOutput[];
  leafIndex: number;
  vsize: number;
  feeSats: number;
  /** What the replacement pays per vB. */
  feeRate: number;
  originalFee: number;
  originalVsize: number;
  /** Change left after the extra fee; 0 if it went to the fee. */
  changeSats: number;
  /** The first payment to someone else, for the offer's slot. */
  payment: P2mrSpendOutput;
}

export class BumpError extends Error {}

/**
 * The replacement for `original` paying at least `targetRate` sat/vB,
 * through the leaf at `leafIndex`.
 */
export function planReplacement({
  original,
  policy,
  vaultAddress,
  leafIndex,
  targetRate,
  network,
}: {
  original: EsploraTx & { weight?: number; status: { confirmed: boolean } };
  policy: MrPolicy;
  vaultAddress: string;
  leafIndex: number;
  targetRate: number;
  network: Network;
}): Replacement {
  if (original.status.confirmed) throw new BumpError("It's already mined");
  const leaf = policy.leaves[leafIndex];
  if (!leaf) throw new BumpError(`No leaf ${leafIndex}`);

  const inputs = original.vin.map((input) => {
    if (input.prevout?.scriptpubkey_address !== vaultAddress) {
      throw new BumpError("It spends coins this stronghold can't sign for");
    }
    return {
      txid: input.txid as string,
      vout: input.vout as number,
      valueSats: input.prevout.value,
    };
  });
  const outputs = original.vout.map((o) => ({
    address: o.scriptpubkey_address as string,
    valueSats: o.value,
  }));
  if (outputs.some((o) => !o.address)) {
    throw new BumpError("It has an output GSE can't rebuild");
  }
  const changeIndex = outputs.findIndex((o) => o.address === vaultAddress);
  if (changeIndex < 0) {
    throw new BumpError("It has no change to take a bigger fee from");
  }
  const payment = outputs.find((o) => o.address !== vaultAddress) ?? outputs[0];

  const originalFee = original.fee ?? 0;
  const originalVsize = Math.ceil((original.weight ?? 0) / 4) || 1;
  const sizeOf = (outs: P2mrSpendOutput[]) =>
    p2mrTxVsize(
      leaf,
      inputs.length,
      outs.map((o) => outputScript(o.address, network).length),
    );
  const feeFor = (vsize: number) =>
    Math.max(
      Math.ceil(targetRate * vsize),
      originalFee + INCREMENTAL_RELAY_FEE * vsize,
      // and a strictly higher fee rate than the original's
      Math.floor((originalFee / originalVsize) * vsize) + 1,
    );

  let vsize = sizeOf(outputs);
  let feeSats = feeFor(vsize);
  let changeSats = outputs[changeIndex].valueSats - (feeSats - originalFee);
  let kept = outputs.map((o, i) =>
    i === changeIndex ? { ...o, valueSats: changeSats } : o,
  );

  if (changeSats < DUST_SATS) {
    // Too little change left for an output: it all goes to the fee.
    kept = outputs.filter((_, i) => i !== changeIndex);
    if (kept.length === 0) throw new BumpError("Nothing would be left to pay");
    vsize = sizeOf(kept);
    const total = inputs.reduce((s, i) => s + i.valueSats, 0);
    feeSats = total - kept.reduce((s, o) => s + o.valueSats, 0);
    changeSats = 0;
    if (feeSats < feeFor(vsize)) {
      throw new BumpError("The change can't cover that fee rate");
    }
  }

  return {
    inputs,
    outputs: kept,
    leafIndex,
    vsize,
    feeSats,
    feeRate: Math.round((feeSats / vsize) * 100) / 100,
    originalFee,
    originalVsize,
    changeSats,
    payment,
  };
}
