import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { WalletSnapshot } from "@/lib/types";
import { isP2mrConfig, type WalletConfig } from "@/lib/p2mr/wallet";

interface WalletState {
  config: WalletConfig | null;
  /** The latest sync. Kept across reloads so the bank opens instantly. */
  snapshot: WalletSnapshot | null;
  importWallet: (config: WalletConfig) => void;
  clearWallet: () => void;
  setSnapshot: (snapshot: WalletSnapshot) => void;
  /**
   * Remember a Ledger's wallet-policy registration so later signatures
   * skip the on-device registration step.
   */
  rememberLedgerHmac: (xfp: string, policyHmac: string) => void;
}

export const useWallet = create<WalletState>()(
  persist(
    (set) => ({
      config: null,
      snapshot: null,
      importWallet: (config) => set({ config, snapshot: null }),
      clearWallet: () => set({ config: null, snapshot: null }),
      setSnapshot: (snapshot) => set({ snapshot }),
      rememberLedgerHmac: (xfp, policyHmac) =>
        set(({ config }) =>
          config && !isP2mrConfig(config)
            ? {
                config: {
                  ...config,
                  ledgerPolicyHmacs: [
                    ...(config.ledgerPolicyHmacs ?? []).filter(
                      (h) => h.xfp !== xfp,
                    ),
                    { xfp, policyHmac },
                  ],
                },
              }
            : {},
        ),
    }),
    {
      name: "gse-wallet-storage",
      version: 2,
      // Earlier versions stored the whole wallet under `wallet`; keep its
      // config and let the next sync rebuild the rest.
      migrate: (persisted: any) => ({
        config: persisted?.config ?? persisted?.wallet?.config ?? null,
        snapshot: null,
      }),
    },
  ),
);

export const useWalletConfig = () => useWallet((s) => s.config);
export const useSnapshot = () => useWallet((s) => s.snapshot);

export const balanceOf = (snapshot: WalletSnapshot | null) =>
  snapshot?.utxos.reduce((sum, u) => sum + u.valueSats, 0) ?? 0;
