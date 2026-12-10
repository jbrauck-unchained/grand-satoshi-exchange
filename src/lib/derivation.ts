import {
  ExtendedPublicKey,
  deriveMultisigByIndex,
  generateBraid,
} from "@caravan/bitcoin";
import type { MultisigWalletConfig } from "@caravan/multisig";

/** BIP32 branch: 0 for receiving addresses, 1 for change. */
export type Branch = 0 | 1;
export const RECEIVE: Branch = 0;
export const CHANGE: Branch = 1;

export interface DerivedAddress {
  address: string;
  branch: Branch;
  index: number;
}

const UNKNOWN = /unknown/i;

/**
 * Turn the config's xpubs into braid-ready keys. Missing fingerprints and
 * paths (common for watch-only exports) get the same placeholders Caravan's
 * coordinator uses, so derived addresses still match.
 */
function braidKeys(config: MultisigWalletConfig): ExtendedPublicKey[] {
  return config.extendedPublicKeys.map(({ xpub, xfp, bip32Path }) => {
    const key = ExtendedPublicKey.fromBase58(xpub);
    key.setRootFingerprint(xfp && !UNKNOWN.test(xfp) ? xfp : "00000000");
    key.setBip32Path(
      bip32Path && !UNKNOWN.test(bip32Path)
        ? bip32Path
        : `m${"/0".repeat(key.depth ?? 0)}`,
    );
    key.addBase58String();
    return key;
  });
}

// Building a braid parses every xpub, so keep one per config and branch.
const braidCache = new WeakMap<MultisigWalletConfig, Record<Branch, any>>();

function braid(config: MultisigWalletConfig, branch: Branch) {
  let braids = braidCache.get(config);
  if (!braids) {
    const keys = braidKeys(config);
    const make = (b: Branch) =>
      generateBraid(
        config.network,
        config.addressType,
        keys,
        config.quorum.requiredSigners,
        String(b),
      );
    braids = { 0: make(RECEIVE), 1: make(CHANGE) };
    braidCache.set(config, braids);
  }
  return braids[branch];
}

/**
 * The multisig object for one address, carrying its scripts and the BIP32
 * derivation of every cosigner key. Used to build PSBT inputs and change
 * outputs that hardware wallets can verify.
 */
export function deriveMultisig(
  config: MultisigWalletConfig,
  branch: Branch,
  index: number,
) {
  return deriveMultisigByIndex(braid(config, branch), index);
}

export function deriveAddresses(
  config: MultisigWalletConfig,
  branch: Branch,
  start: number,
  count: number,
): DerivedAddress[] {
  return Array.from({ length: count }, (_, i) => {
    const index = start + i;
    const { address } = deriveMultisig(config, branch, index);
    if (!address) {
      throw new Error(`Could not derive address ${branch}/${index}`);
    }
    return { address, branch, index };
  });
}

/**
 * Output descriptors for the receive and change branches, without
 * checksums. Used to import the wallet into a Bitcoin Core node.
 */
export function walletDescriptors(config: MultisigWalletConfig): {
  receive: string;
  change: string;
} {
  const keys = (branch: Branch) =>
    config.extendedPublicKeys
      .map(({ xpub, xfp, bip32Path }) => {
        const hasOrigin =
          xfp && !UNKNOWN.test(xfp) && bip32Path && !UNKNOWN.test(bip32Path);
        const origin = hasOrigin
          ? `[${xfp.toLowerCase()}${bip32Path.replace(/^m/, "")}]`
          : "";
        return `${origin}${xpub}/${branch}/*`;
      })
      .join(",");

  const wrap = (branch: Branch) => {
    const multi = `sortedmulti(${config.quorum.requiredSigners},${keys(branch)})`;
    switch (config.addressType) {
      case "P2WSH":
        return `wsh(${multi})`;
      case "P2SH-P2WSH":
        return `sh(wsh(${multi}))`;
      case "P2SH":
        return `sh(${multi})`;
      default:
        throw new Error(`Unsupported address type: ${config.addressType}`);
    }
  };

  return { receive: wrap(RECEIVE), change: wrap(CHANGE) };
}
