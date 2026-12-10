import { useCallback, useState } from "react";
import { LEDGER, SignMultisigTransaction, TREZOR } from "@caravan/wallets";
import type { MultisigWalletConfig } from "@caravan/multisig";

export type Device = "ledger" | "trezor";
export type SignerStatus = "idle" | "signing" | "success" | "error";

const DEVICE_NAMES: Record<Device, string> = {
  ledger: "Ledger",
  trezor: "Trezor",
};

/** Turn device library errors into something a player can act on. */
function friendlyError(device: Device, error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const name = DEVICE_NAMES[device];
  if (/no device selected|device not found|not detected/i.test(message)) {
    return `${name} not detected. Connect and unlock it, then try again.`;
  }
  if (/denied|rejected|cancel/i.test(message)) {
    return `The transaction was rejected on the ${name}.`;
  }
  if (device === "ledger" && /app|CLA_NOT_SUPPORTED|0x6e00/i.test(message)) {
    return "Open the Bitcoin app on the Ledger and try again.";
  }
  if (device === "ledger" && /policy|hmac|register/i.test(message)) {
    return `The Ledger didn't accept this wallet's registration (${message}).`;
  }
  return message;
}

export interface SignResult {
  /** The PSBT with this cosigner's signatures added. */
  psbt: string;
  /**
   * Set when a Ledger registered the wallet policy while signing; save it
   * so the next signature skips registration.
   */
  policyHmac?: string;
}

/**
 * Sign a PSBT with one cosigner's hardware wallet. A Ledger registers the
 * wallet on the device first if it hasn't seen it before.
 */
export function useSigner() {
  const [status, setStatus] = useState<SignerStatus>("idle");
  const [error, setError] = useState<string | null>(null);

  const reset = useCallback(() => {
    setStatus("idle");
    setError(null);
  }, []);

  const sign = useCallback(
    async (
      device: Device,
      psbt: string,
      config: MultisigWalletConfig,
      xfp: string,
    ): Promise<SignResult> => {
      const key = config.extendedPublicKeys.find((k) => k.xfp === xfp);
      if (!key) throw new Error(`Signer ${xfp} isn't in this wallet`);

      setStatus("signing");
      setError(null);
      try {
        const known = config.ledgerPolicyHmacs?.find(
          (h) => h.xfp === xfp,
        )?.policyHmac;
        const interaction = SignMultisigTransaction({
          keystore: device === "ledger" ? LEDGER : TREZOR,
          network: config.network,
          psbt,
          keyDetails: { xfp: key.xfp, path: key.bip32Path },
          walletConfig: config,
          policyHmac: known,
          returnSignatureArray: false,
        });
        const signed = await interaction.run();
        if (typeof signed !== "string") {
          throw new Error("The device didn't return a signed PSBT");
        }
        const registered =
          "POLICY_HMAC" in interaction
            ? (interaction.POLICY_HMAC as string)
            : undefined;
        setStatus("success");
        return {
          psbt: signed,
          policyHmac:
            registered && registered !== known ? registered : undefined,
        };
      } catch (err) {
        const message = friendlyError(device, err);
        setStatus("error");
        setError(message);
        throw new Error(message);
      }
    },
    [],
  );

  return { status, error, sign, reset };
}
