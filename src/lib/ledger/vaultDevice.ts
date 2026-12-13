/**
 * What GSE asks of a device running SHRINCSNET's P2MR Ledger app: a
 * cosigner's keys for a vault, and signatures for a vault's offers.
 */

import { addSignatures } from "../p2mr/psbt";
import { policyOf, vaultAddress, type P2mrWalletConfig } from "../p2mr/wallet";
import { LedgerP2mrClient, MR_KEY_INDEX, MR_SCHEME, mrKeyPath } from "./client";
import { WalletPolicy } from "./policy";

/** SLIP-44 coin type of test networks, used by the testnet build of the app. */
export const TEST_COIN_TYPE = 1;

export interface DeviceKeys {
  fingerprint: string;
  account: number;
  /** Key information strings, `[fingerprint/path]hex`. */
  shrincs: string;
  p521: string;
  secp: string;
}

const keyInfo = (fingerprint: string, path: string, key: Buffer) =>
  `[${fingerprint}/${path.replace(/^m\//, "")}]${key.toString("hex")}`;

/** One cosigner's three P2MR keys from the device, for an account. */
export async function readDeviceKeys(
  client: LedgerP2mrClient,
  account: number,
  onStep?: (step: string) => void,
): Promise<DeviceKeys> {
  const app = await client.getAppAndVersion();
  if (!/bitcoin test/i.test(app.name)) {
    throw new Error(
      `The device runs "${app.name}"; open SHRINCSNET's Bitcoin Test app (P2MR prototype)`,
    );
  }
  const fingerprint = await client.getMasterFingerprint();
  const read = async (scheme: number, index: number, label: string) => {
    onStep?.(label);
    const path = mrKeyPath(TEST_COIN_TYPE, account, index);
    return keyInfo(fingerprint, path, await client.getMrPubkey(scheme, path));
  };
  return {
    fingerprint,
    account,
    // The first SHRINCS key takes the device a while to generate.
    shrincs: await read(MR_SCHEME.SHRINCS, MR_KEY_INDEX.SHRINCS, "SHRINCS key"),
    p521: await read(MR_SCHEME.P521, MR_KEY_INDEX.P521, "P-521 key"),
    secp: await read(
      MR_SCHEME.SECP256K1,
      MR_KEY_INDEX.SECP256K1,
      "secp256k1 key",
    ),
  };
}

/** The vault as a Ledger wallet policy. Names are printable ASCII, at most 64. */
export function walletPolicyOf(config: P2mrWalletConfig): WalletPolicy {
  const policy = policyOf(config);
  const name =
    config.name
      .replace(/[^\x20-\x7e]/g, "")
      .trim()
      .slice(0, 64) || "Stronghold of Security";
  return new WalletPolicy(name, policy.template, policy.keysInfo);
}

export interface DeviceSignResult {
  /** The PSBT with the device's signatures added. */
  psbt: string;
  signatures: number;
  fingerprint: string;
  /** Set when the device registered the vault during this call. */
  newHmac?: string;
}

/**
 * Sign an offer's PSBT with the device: register the vault if this device
 * hasn't yet (the user approves it on screen), check the device derives
 * the vault's address, then sign through the leaf the PSBT carries.
 */
export async function signWithDevice(
  client: LedgerP2mrClient,
  config: P2mrWalletConfig,
  psbtBase64: string,
  onStep?: (step: string) => void,
): Promise<DeviceSignResult> {
  onStep?.("Connecting");
  const fingerprint = await client.getMasterFingerprint();
  const mine = policyOf(config).keysInfo.filter((k) =>
    k.toLowerCase().startsWith(`[${fingerprint}/`),
  );
  if (mine.length === 0) {
    throw new Error(
      `This device (${fingerprint}) holds none of the stronghold's keys`,
    );
  }

  const policy = walletPolicyOf(config);
  let hmacHex = config.deviceHmacs?.[fingerprint];
  let newHmac: string | undefined;
  if (!hmacHex) {
    onStep?.("Approve the stronghold on the device");
    const { hmac } = await client.registerWallet(policy);
    hmacHex = newHmac = hmac.toString("hex");
  }
  const hmac = Buffer.from(hmacHex, "hex");

  onStep?.("Checking the address");
  const deviceAddress = await client.getWalletAddress(policy, hmac);
  if (deviceAddress !== vaultAddress(config)) {
    throw new Error(
      `The device computes ${deviceAddress}, not this stronghold's address: not signing`,
    );
  }

  onStep?.("Review and sign on the device");
  const signatures = await client.signPsbt(psbtBase64, policy, hmac);
  let psbt = psbtBase64;
  const byInput = new Map<number, typeof signatures>();
  signatures.forEach((s) =>
    byInput.set(s.inputIndex, [...(byInput.get(s.inputIndex) ?? []), s]),
  );
  byInput.forEach((sigs, inputIndex) => {
    psbt = addSignatures(psbt, inputIndex, sigs);
  });
  return { psbt, signatures: signatures.length, fingerprint, newHmac };
}
