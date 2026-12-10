import { useMemo } from "react";
import { PublicBitcoinProvider } from "@caravan/clients";
import {
  esploraChainSource,
  fetchEsploraTransport,
  nodeChainSource,
  publicChainSource,
  type ChainSource,
} from "@/lib/chain";
import { SHRINCSNET } from "@/lib/shrincsnet";
import { backendProblem, useSettings } from "@/stores/settingsStore";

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

  return useMemo(() => {
    const key = [network, backend, node.url, node.walletName].join("|");
    const problem = backendProblem(network, backend);
    if (problem) return { source: null, problem, key };
    if (backend === "node") {
      return { source: nodeChainSource(node), problem: null, key };
    }
    if (backend === "shrincsnet") {
      return {
        source: esploraChainSource(fetchEsploraTransport(SHRINCSNET.api)),
        problem: null,
        key,
      };
    }
    const provider =
      backend === "blockstream"
        ? PublicBitcoinProvider.BLOCKSTREAM
        : PublicBitcoinProvider.MEMPOOL;
    return {
      source: publicChainSource(network, provider),
      problem: null,
      key,
    };
  }, [network, backend, node]);
}
