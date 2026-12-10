import {
  estimateMultisigTransactionFee,
  type MultisigAddressType,
} from "@caravan/bitcoin";
import type { MultisigWalletConfig } from "@caravan/multisig";
import {
  convertLegacyInput,
  convertLegacyOutput,
  getUnsignedMultisigPsbtV0,
} from "@caravan/psbt";
import { Psbt } from "bitcoinjs-lib-v6";
import type { ChainSource } from "./chain";
import { deriveMultisig } from "./derivation";
import type { AddressState, Utxo } from "./types";

/**
 * Change smaller than this is left to the fee instead of creating an
 * output nobody could economically spend. 546 sats is the strictest
 * standard dust limit across the address types this app supports.
 */
export const DUST_SATS = 546;

export interface SpendRequest {
  /** Coins the spend may use. With `useAll`, every one of them is spent. */
  coins: Utxo[];
  /** Spend exactly `coins` (the player picked them) instead of choosing. */
  useAll: boolean;
  destination: string;
  /** "max" sends everything in the spent coins, minus the fee. */
  amountSats: number | "max";
  /** sat/vB */
  feeRate: number;
}

export interface SpendPlan {
  inputs: Utxo[];
  destination: string;
  amountSats: number;
  feeSats: number;
  feeRate: number;
  /** 0 when the leftover was too small for its own output. */
  changeSats: number;
}

export class SpendError extends Error {}

export function estimateFee(
  config: MultisigWalletConfig,
  numInputs: number,
  numOutputs: number,
  feeRate: number,
): number {
  const fee = estimateMultisigTransactionFee({
    addressType: config.addressType as MultisigAddressType,
    numInputs,
    numOutputs,
    m: config.quorum.requiredSigners,
    n: config.quorum.totalSigners ?? config.extendedPublicKeys.length,
    feesPerByteInSatoshis: String(feeRate),
  });
  if (fee === null) {
    throw new SpendError(`Can't estimate fees for ${config.addressType}`);
  }
  return Number(fee);
}

/** Fee in sats for a spend of `numInputs` coins to `numOutputs` outputs. */
export type FeeEstimator = (
  numInputs: number,
  numOutputs: number,
  feeRate: number,
) => number;

export const multisigFeeEstimator =
  (config: MultisigWalletConfig): FeeEstimator =>
  (numInputs, numOutputs, feeRate) =>
    estimateFee(config, numInputs, numOutputs, feeRate);

const total = (coins: Utxo[]) => coins.reduce((s, c) => s + c.valueSats, 0);

/**
 * Settle the outputs for a fixed set of inputs: pay the destination, then
 * either return change or, if the change would be dust, let it go to fees.
 */
function settle(
  estimate: FeeEstimator,
  inputs: Utxo[],
  request: SpendRequest,
): SpendPlan | null {
  const { destination, feeRate } = request;
  const available = total(inputs);

  if (request.amountSats === "max") {
    const feeSats = estimate(inputs.length, 1, feeRate);
    const amountSats = available - feeSats;
    if (amountSats < DUST_SATS) return null;
    return {
      inputs,
      destination,
      amountSats,
      feeSats,
      feeRate,
      changeSats: 0,
    };
  }

  const amountSats = request.amountSats;
  const withChange = estimate(inputs.length, 2, feeRate);
  const changeSats = available - amountSats - withChange;
  if (changeSats >= DUST_SATS) {
    return {
      inputs,
      destination,
      amountSats,
      feeSats: withChange,
      feeRate,
      changeSats,
    };
  }

  const withoutChange = estimate(inputs.length, 1, feeRate);
  if (available - amountSats < withoutChange) return null;
  return {
    inputs,
    destination,
    amountSats,
    // Anything under the dust limit tops up the fee.
    feeSats: available - amountSats,
    feeRate,
    changeSats: 0,
  };
}

/**
 * Decide which coins to spend and how the value splits between the
 * destination, change and the fee. Picks confirmed coins first, largest
 * first, so a spend touches as few coins as it can.
 */
export function planSpend(
  estimate: FeeEstimator,
  request: SpendRequest,
): SpendPlan {
  const { coins, amountSats } = request;
  if (coins.length === 0) throw new SpendError("No coins to spend");
  if (!(request.feeRate > 0)) throw new SpendError("Pick a fee rate");
  if (amountSats !== "max" && !(amountSats >= DUST_SATS)) {
    throw new SpendError(`Send at least ${DUST_SATS} sats`);
  }

  if (request.useAll || amountSats === "max") {
    const plan = settle(estimate, coins, request);
    if (!plan) {
      throw new SpendError(
        amountSats === "max"
          ? "These coins don't cover the fee"
          : "These coins don't cover the amount plus the fee",
      );
    }
    return plan;
  }

  const ordered = [...coins].sort(
    (a, b) =>
      Number(b.confirmations > 0) - Number(a.confirmations > 0) ||
      b.valueSats - a.valueSats,
  );
  const picked: Utxo[] = [];
  for (const coin of ordered) {
    picked.push(coin);
    const plan = settle(estimate, picked, request);
    if (plan) return plan;
  }
  throw new SpendError("Not enough gold in the bank for this amount plus fee");
}

/**
 * Build the unsigned PSBT for a plan. Every input and the change output
 * carry their scripts and each cosigner's BIP32 derivation, so hardware
 * wallets can check what they sign and recognize the change as their own.
 */
export async function buildPsbt(
  config: MultisigWalletConfig,
  plan: SpendPlan,
  change: AddressState | undefined,
  addresses: AddressState[],
  source: Pick<ChainSource, "transactionHex">,
): Promise<string> {
  const byAddress = new Map(addresses.map((a) => [a.address, a]));
  const multisigFor = (address: string) => {
    const state = byAddress.get(address);
    if (!state) throw new SpendError(`${address} isn't one of this wallet's`);
    return deriveMultisig(config, state.branch, state.index);
  };

  const inputs = await Promise.all(
    plan.inputs.map(async (coin) =>
      convertLegacyInput({
        txid: coin.txid,
        index: coin.vout,
        transactionHex: await source.transactionHex(coin.txid),
        amountSats: coin.valueSats,
        multisig: multisigFor(coin.address),
      }),
    ),
  );

  const outputs = [
    convertLegacyOutput({
      address: plan.destination,
      amountSats: plan.amountSats,
    }),
  ];
  if (plan.changeSats > 0) {
    if (!change) throw new SpendError("No change address available");
    outputs.push(
      convertLegacyOutput({
        address: change.address,
        amountSats: plan.changeSats,
        multisig: multisigFor(change.address),
      }),
    );
  }

  return getUnsignedMultisigPsbtV0({
    network: config.network,
    inputs,
    outputs,
    includeGlobalXpubs: true,
  }).toBase64();
}

const loadPsbt = (encoded: string) =>
  /^[0-9a-f]+$/i.test(encoded.trim())
    ? Psbt.fromHex(encoded.trim())
    : Psbt.fromBase64(encoded.trim());

/** How many distinct cosigners have signed every input. */
export function countSignatures(psbts: string[]): number {
  if (psbts.length === 0) return 0;
  const psbt = loadPsbt(psbts[0]);
  psbts.slice(1).forEach((p) => psbt.combine(loadPsbt(p)));
  const perInput = psbt.data.inputs.map(
    (input) =>
      new Set((input.partialSig ?? []).map((s) => s.pubkey.toString("hex")))
        .size,
  );
  return perInput.length ? Math.min(...perInput) : 0;
}

/**
 * Merge each cosigner's partially signed copy of the PSBT and produce the
 * raw transaction, ready to broadcast.
 */
export function finalizeTransaction(
  unsignedPsbt: string,
  signedPsbts: string[],
): { hex: string; txid: string } {
  const psbt = loadPsbt(unsignedPsbt);
  signedPsbts.forEach((signed) => psbt.combine(loadPsbt(signed)));
  try {
    psbt.finalizeAllInputs();
  } catch (error: any) {
    throw new SpendError(
      `Not enough valid signatures to finalize (${error?.message ?? error})`,
    );
  }
  const tx = psbt.extractTransaction();
  return { hex: tx.toHex(), txid: tx.getId() };
}
