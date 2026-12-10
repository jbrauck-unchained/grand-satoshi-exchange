import { create } from "zustand";
import { persist } from "zustand/middleware";
import { Network } from "@caravan/bitcoin";
import type { NodeConfig } from "@/lib/chain";

/** Where the app reads the chain from. */
export type Backend = "mempool" | "blockstream" | "node" | "shrincsnet";

export const BACKEND_NAMES: Record<Backend, string> = {
  mempool: "Mempool.space",
  blockstream: "Blockstream",
  node: "My Bitcoin node",
  shrincsnet: "SHRINCSNET explorer",
};

export const NETWORK_NAMES: Record<Network, string> = {
  [Network.MAINNET]: "Mainnet",
  [Network.TESTNET]: "Testnet",
  [Network.SIGNET]: "Signet",
  [Network.REGTEST]: "Regtest",
};

/** Confirmations before a slot turns green, as offered in Settings. */
export const CONFIRMATION_TARGETS = [1, 3, 6] as const;

/**
 * Public explorers can't see regtest, and Blockstream has no signet API.
 * Returns why a combination won't work, or null if it will.
 */
export function backendProblem(network: Network, backend: Backend) {
  if (backend === "shrincsnet" && network !== Network.SIGNET) {
    return "SHRINCSNET is a signet: choose Signet, or the SHRINCSNET button.";
  }
  if (backend !== "node" && network === Network.REGTEST) {
    return "Regtest needs your own node: public explorers can't see it.";
  }
  if (backend === "blockstream" && network === Network.SIGNET) {
    return "Blockstream has no signet explorer. Use Mempool.space.";
  }
  return null;
}

/**
 * The dev server forwards /bitcoind to a local node (see vite.config.ts),
 * which gets around Bitcoin Core's lack of CORS headers.
 */
export const DEFAULT_NODE: NodeConfig = {
  url: "/bitcoind",
  username: "",
  password: "",
  walletName: "gse",
};

interface SettingsState {
  network: Network;
  backend: Backend;
  node: NodeConfig;
  confirmationTarget: number;
  setNetwork: (network: Network) => void;
  setBackend: (backend: Backend) => void;
  setNode: (node: NodeConfig) => void;
  setConfirmationTarget: (target: number) => void;
}

export const useSettings = create<SettingsState>()(
  persist(
    (set) => ({
      network: Network.MAINNET,
      backend: "mempool",
      node: DEFAULT_NODE,
      confirmationTarget: 1,
      setNetwork: (network) => set({ network }),
      setBackend: (backend) => set({ backend }),
      setNode: (node) => set({ node }),
      setConfirmationTarget: (confirmationTarget) =>
        set({ confirmationTarget }),
    }),
    { name: "gse-settings", version: 1 },
  ),
);

/** On SHRINCSNET, the post-quantum signet, through its explorer. */
export const isShrincsnet = (network: Network, backend: Backend) =>
  network === Network.SIGNET && backend === "shrincsnet";

export const useIsShrincsnet = () =>
  useSettings((s) => isShrincsnet(s.network, s.backend));
