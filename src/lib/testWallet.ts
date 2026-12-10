/**
 * A deterministic 2-of-3 P2WSH wallet with software keys, for tests that
 * need to sign. Never use these keys for real funds.
 */

import { HDKey } from "@scure/bip32";
import { Network, networkData } from "@caravan/bitcoin";
import type { MultisigWalletConfig } from "@caravan/multisig";
import { Psbt } from "bitcoinjs-lib-v6";

const TPUB = { private: 0x04358394, public: 0x043587cf };
export const TEST_ACCOUNT = "m/48'/1'/0'/2'";

export const fingerprintOf = (root: HDKey) =>
  root.fingerprint.toString(16).padStart(8, "0");

/** A 2-of-3 wallet whose keys come from the given seeds. */
export function makeTestWallet(
  seeds: Uint8Array[],
  network: Network = Network.REGTEST,
): { roots: HDKey[]; config: MultisigWalletConfig } {
  const roots = seeds.map((seed) => HDKey.fromMasterSeed(seed, TPUB));
  return {
    roots,
    config: {
      name: "GSE test wallet",
      addressType: "P2WSH",
      network,
      quorum: { requiredSigners: 2, totalSigners: 3 },
      extendedPublicKeys: roots.map((root) => ({
        xfp: fingerprintOf(root),
        bip32Path: TEST_ACCOUNT,
        xpub: root.derive(TEST_ACCOUNT).publicExtendedKey,
      })),
    },
  };
}

const fixed = makeTestWallet([1, 2, 3].map((n) => new Uint8Array(32).fill(n)));
export const TEST_ROOTS = fixed.roots;
export const testWalletConfig = () => fixed.config;

/** Sign every input as one cosigner, the way a hardware wallet would. */
export function signAs(
  root: HDKey,
  psbtBase64: string,
  network: Network = Network.REGTEST,
): string {
  const psbt = Psbt.fromBase64(psbtBase64, { network: networkData(network) });
  const xfp = fingerprintOf(root);
  psbt.data.inputs.forEach((input, i) => {
    const mine = input.bip32Derivation?.find(
      (d) => d.masterFingerprint.toString("hex") === xfp,
    );
    if (!mine) throw new Error(`Input ${i} has no key for ${xfp}`);
    const child = root.derive(mine.path);
    psbt.signInput(i, {
      publicKey: Buffer.from(child.publicKey!),
      sign: (hash: Buffer) => Buffer.from(child.sign(hash)),
    });
  });
  return psbt.toBase64();
}
