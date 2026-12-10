import { useQuery } from "@tanstack/react-query";
import type { FeeRates } from "@/lib/chain";
import { useChainSource } from "./useChainSource";

export const FEE_PRESETS = [
  { key: "slow", label: "Slow", eta: "~1 day" },
  { key: "standard", label: "Standard", eta: "~1 hour" },
  { key: "fast", label: "Fast", eta: "~10 minutes" },
] as const;

const FALLBACK: FeeRates = { fast: 1, standard: 1, slow: 1 };

/** sat/vB estimates from the current backend, refreshed every minute. */
export function useFeeRates() {
  const { source, key } = useChainSource();
  const query = useQuery({
    queryKey: ["fee-rates", key],
    queryFn: () => source!.feeRates(),
    enabled: !!source,
    staleTime: 60_000,
    refetchInterval: 60_000,
  });
  return {
    rates: query.data ?? FALLBACK,
    isLoading: query.isLoading,
    isEstimate: !query.data,
  };
}
