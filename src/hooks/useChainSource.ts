import { useMemo } from "react";
import { PublicBitcoinProvider } from "@caravan/clients";
import type { Network } from "@caravan/bitcoin";
import {
  esploraChainSource,
  fetchEsploraTransport,
  nodeChainSource,
  publicChainSource,
  type ChainSource,
  type NodeConfig,
} from "@/lib/chain";
import { SHRINCSNET } from "@/lib/shrincsnet";
import { blockScanChainSource } from "@/lib/blockScan";
import { trackAddress } from "@/lib/addressSocket";
import { isP2mrConfig, vaultAddress } from "@/lib/p2mr/wallet";
import { useScanProgress } from "@/stores/scanStore";
import { useWallet } from "@/stores/walletStore";
import {
  backendProblem,
  useSettings,
  type Backend,
} from "@/stores/settingsStore";

function createSource(
  network: Network,
  backend: Backend,
  node: NodeConfig,
  vault: string | null,
): ChainSource {
  if (backend === "node") return nodeChainSource(node);
  if (backend === "shrincsnet") {
    const transport = fetchEsploraTransport(SHRINCSNET.api);
    if (vault) {
      const [address, birth] = vault.split("@");
      const scan = useScanProgress.getState();
      const socketUrl =
        typeof window === "undefined"
          ? null
          : `${window.location.protocol === "https:" ? "wss:" : "ws:"}//${window.location.host}${SHRINCSNET.socket}`;
      return blockScanChainSource(transport, address, Number(birth), {
        onProgress: scan.set,
        onActivity: scan.bump,
        onLive: scan.setLive,
        track: socketUrl
          ? (handlers) => trackAddress(socketUrl, address, handlers)
          : undefined,
        fetchFeed: async () => {
          const response = await fetch(SHRINCSNET.feed);
          if (!response.ok) throw new Error(`feed: HTTP ${response.status}`);
          return (await response.json()).txs;
        },
      });
    }
    return esploraChainSource(transport);
  }
  return publicChainSource(
    network,
    backend === "blockstream"
      ? PublicBitcoinProvider.BLOCKSTREAM
      : PublicBitcoinProvider.MEMPOOL,
  );
}

/**
 * One source per configuration, shared by every component: sources keep
 * state (caches, a block scan's progress, transactions to watch) that must
 * not split between the sync and, say, the faucet button.
 */
let shared: { key: string; source: ChainSource } | null = null;

/**
 * The chain source for the current settings, or null with the reason when
 * the network and backend don't go together. `key` changes whenever the
 * source does, for use in query keys.
 */
export function useChainSource(): {
  source: ChainSource | null;
  problem: string | null;
  key: string;
} {
  const network = useSettings((s) => s.network);
  const backend = useSettings((s) => s.backend);
  const node = useSettings((s) => s.node);
  // SHRINCSNET's address index times out, so a vault there scans blocks.
  const vault = useWallet((s) =>
    isP2mrConfig(s.config)
      ? `${vaultAddress(s.config)}@${s.config.birthHeight ?? 0}`
      : null,
  );

  return useMemo(() => {
    const key = [
      network,
      backend,
      node.url,
      node.username,
      node.password,
      node.walletName,
      vault,
    ].join("|");
    const problem = backendProblem(network, backend);
    if (problem) return { source: null, problem, key };
    if (shared?.key !== key) {
      shared?.source.close?.();
      shared = { key, source: createSource(network, backend, node, vault) };
    }
    return { source: shared.source, problem: null, key };
  }, [network, backend, node, vault]);
}
