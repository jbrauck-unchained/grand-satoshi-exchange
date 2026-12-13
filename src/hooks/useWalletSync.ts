import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { syncSingleAddress, syncWallet } from "@/lib/sync";
import {
  isP2mrConfig,
  vaultAddress,
  type WalletConfig,
} from "@/lib/p2mr/wallet";
import { useExchange } from "@/stores/exchangeStore";
import { useSettings } from "@/stores/settingsStore";
import { useWallet } from "@/stores/walletStore";
import { useChainSource } from "./useChainSource";
import { useScanBehind, useScanProgress } from "@/stores/scanStore";

const walletKey = (config: WalletConfig | null) =>
  isP2mrConfig(config)
    ? [config.descriptorTemplate, ...config.keysInfo].join("|")
    : config
      ? [
          config.addressType,
          config.quorum.requiredSigners,
          ...config.extendedPublicKeys.map((k) => k.xpub),
        ].join("|")
      : null;

/**
 * Keep the wallet in sync with the chain. Polls faster while anything is
 * waiting on the network so slots move soon after a block or broadcast.
 *
 * Exactly one component (App) passes `owner`; it records each sync in the
 * stores. Others use the hook for its status and `refresh`.
 */
export function useWalletSync({ owner = false } = {}) {
  const config = useWallet((s) => s.config);
  const { source, problem: sourceProblem, key } = useChainSource();
  const backend = useSettings((s) => s.backend);
  const network = useSettings((s) => s.network);
  const problem =
    sourceProblem ??
    (config && config.network !== network
      ? `This wallet is on ${config.network}, but Settings are on ${network}.`
      : null);
  const target = useSettings((s) => s.confirmationTarget);
  const busy = useExchange((s) => s.offers.some((o) => o.txid));
  const unconfirmed = useWallet(
    (s) =>
      s.snapshot?.transactions.some((t) => t.confirmations < target) ?? false,
  );

  const scanBehind = useScanBehind();
  const fast = backend === "node" ? 5_000 : 15_000;
  const slow = backend === "node" ? 15_000 : 60_000;

  const query = useQuery({
    queryKey: ["wallet-sync", key, walletKey(config)],
    queryFn: () =>
      isP2mrConfig(config)
        ? syncSingleAddress(vaultAddress(config), source!)
        : syncWallet(
            config!,
            source!,
            useWallet.getState().snapshot?.addresses,
          ),
    enabled: !!config && !!source && !problem,
    // A block scan that hasn't caught up continues right away.
    refetchInterval: scanBehind ? 1_000 : busy || unconfirmed ? fast : slow,
    refetchIntervalInBackground: true,
    retry: 1,
    staleTime: 0,
  });

  // A fresh source (a reload, a new setting) knows nothing of the mempool:
  // keep following the pending transactions the last sync and the offers
  // already knew, such as a broadcast waiting to be mined.
  useEffect(() => {
    if (!owner || !source?.watch) return;
    const pending = new Set<string>();
    useWallet
      .getState()
      .snapshot?.transactions.filter((t) => t.confirmations === 0)
      .forEach((t) => pending.add(t.txid));
    useExchange.getState().offers.forEach((o) => o.txid && pending.add(o.txid));
    // Not what the exchange has put away, such as a replaced payment.
    useExchange.getState().collected.forEach((txid) => pending.delete(txid));
    pending.forEach((txid) => source.watch!(txid));
  }, [owner, source]);

  // The explorer pushed something for the vault: sync now.
  const activity = useScanProgress((s) => s.activity);
  const { refetch } = query;
  useEffect(() => {
    if (owner && activity > 0) refetch();
  }, [owner, activity, refetch]);

  useEffect(() => {
    if (!owner || !query.data) return;
    useWallet.getState().setSnapshot(query.data);
    useExchange
      .getState()
      .observe(query.data, useSettings.getState().confirmationTarget);
  }, [owner, query.data]);

  return {
    isSyncing: query.isFetching,
    error:
      problem ?? (query.error instanceof Error ? query.error.message : null),
    refresh: () => query.refetch(),
  };
}
