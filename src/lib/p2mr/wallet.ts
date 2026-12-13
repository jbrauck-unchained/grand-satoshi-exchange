import type { MultisigWalletConfig } from "@caravan/multisig";
import { Network } from "@caravan/bitcoin";
import type { FeeEstimator } from "../spend";
import { HRP, MrPolicy, type LeafInfo, type MrKey } from "./policy";
import { SHRINCS_STATELESS_SIGNATURE_SIZE, p2mrTxVsize } from "./size";

/**
 * A P2MR vault: a policy with one address. SHRINCS and P-521 keys can't be
 * derived from an xpub, so unlike an xpub wallet there is no address chain.
 */
export interface P2mrWalletConfig {
  kind: "p2mr";
  name: string;
  network: Network;
  /** Ledger wallet-policy template, like mr({pk_mr(shrincs(@0)),pk_mr(p521(@1))}). */
  descriptorTemplate: string;
  /** One key per `@i`: optional origin, then the public key in hex. */
  keysInfo: string[];
  /** A name for each key, by index. */
  keyLabels?: string[];
  /**
   * The first block that can hold the vault's coins, where a block scan
   * starts. Unset: the most recent blocks only.
   */
  birthHeight?: number;
  /**
   * Ledger wallet-policy registrations, by device fingerprint: the HMAC a
   * device returned when its user approved the vault.
   */
  deviceHmacs?: Record<string, string>;
}

export type WalletConfig = MultisigWalletConfig | P2mrWalletConfig;

export const isP2mrConfig = (
  config: WalletConfig | null | undefined,
): config is P2mrWalletConfig =>
  (config as P2mrWalletConfig | null)?.kind === "p2mr";

// Building a policy hashes every leaf, so keep one per config.
const policies = new WeakMap<P2mrWalletConfig, MrPolicy>();

export function policyOf(config: P2mrWalletConfig): MrPolicy {
  let policy = policies.get(config);
  if (!policy) {
    policy = new MrPolicy(config.descriptorTemplate, config.keysInfo);
    policies.set(config, policy);
  }
  return policy;
}

export const hrpOf = (network: Network) =>
  HRP[network as keyof typeof HRP] ?? HRP.signet;

export const vaultAddress = (config: P2mrWalletConfig) =>
  policyOf(config).address(hrpOf(config.network));

/** A one-line summary of a leaf, like "2-of-3 SHRINCS" or "P-521 + secp256k1". */
export function describeLeaf(leaf: LeafInfo): string {
  const kinds = leaf.leaf.keys.map((k) => {
    switch (k.schemes) {
      case 0x01:
        return "SHRINCS";
      case 0x03:
        return "SHRINCS+P-521";
      case 0x07:
        return "SHRINCS+P-521+secp256k1";
      case 0x02:
        return "P-521";
      default:
        return "P-521+secp256k1";
    }
  });
  const kind = [...new Set(kinds)].join(" / ");
  return leaf.leaf.threshold === null
    ? kind
    : `${leaf.leaf.threshold}-of-${leaf.leaf.keys.length} ${kind}`;
}

/** P2MR outputs and most others are at most 34 bytes of script. */
const OUTPUT_SCRIPT_SIZE = 34;

/**
 * Fees for spends through one leaf. Assumes stateless SHRINCS signatures
 * (5,777 bytes) unless told otherwise: the largest, so never underpaid.
 */
export const p2mrFeeEstimator =
  (
    leaf: LeafInfo,
    shrincsSize = SHRINCS_STATELESS_SIGNATURE_SIZE,
  ): FeeEstimator =>
  (numInputs, numOutputs, feeRate) =>
    Math.ceil(
      feeRate *
        p2mrTxVsize(
          leaf,
          numInputs,
          Array(numOutputs).fill(OUTPUT_SCRIPT_SIZE),
          shrincsSize,
        ),
    );

/** Names for keys: the label if set, else the fingerprint, else "Key n". */
export function keyName(config: P2mrWalletConfig, index: number): string {
  const label = config.keyLabels?.[index];
  if (label) return label;
  const origin = /^\[([0-9a-f]{8})/i.exec(config.keysInfo[index] ?? "");
  return origin ? origin[1] : `Key ${index + 1}`;
}

export const SHRINCSNET_NETWORK = Network.SIGNET;

/** One line about a wallet, for headers. */
export function walletSummary(config: WalletConfig): string {
  if (isP2mrConfig(config)) {
    const leaves = policyOf(config).leaves.map(describeLeaf).join(" | ");
    return `Stronghold of Security · ${leaves}`;
  }
  const n = config.quorum.totalSigners ?? config.extendedPublicKeys.length;
  return `${config.addressType} · ${config.quorum.requiredSigners}-of-${n} · ${config.network}`;
}

/** A hybrid key belongs to one cosigner: name it after its strongest part. */
export const leafKeyName = (config: P2mrWalletConfig, key: MrKey) =>
  keyName(config, key.keyIndexes[0]);
