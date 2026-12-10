/**
 * SHRINCSNET pieces: the Tripwire's status and the faucet.
 */

import { useState, type CSSProperties } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "../ui/Button";
import { ThickProgressBar } from "../ui/ProgressBar/ThickProgressBar";
import {
  DEFAULT_FAUCET_SATS,
  SHRINCSNET,
  claimFromFaucet,
  fetchTripwire,
  shrincsnetTxUrl,
} from "@/lib/shrincsnet";
import { useIsShrincsnet, useSettings } from "@/stores/settingsStore";
import { txState } from "@/lib/activity";
import { useChainSource } from "@/hooks/useChainSource";
import { RECENT_BLOCKS } from "@/lib/blockScan";
import { isP2mrConfig } from "@/lib/p2mr/wallet";
import { useScanProgress } from "@/stores/scanStore";
import { useWallet } from "@/stores/walletStore";

const pill: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: "6px",
  padding: "4px 8px",
  borderRadius: "4px",
  fontSize: "11px",
  border: "2px solid var(--inv-slot-border)",
  backgroundColor: "var(--osrs-brown-dark)",
};

export function useTripwire() {
  const onShrincsnet = useIsShrincsnet();
  return useQuery({
    queryKey: ["tripwire"],
    queryFn: fetchTripwire,
    enabled: onShrincsnet,
    refetchInterval: 60_000,
    retry: 1,
  });
}

/**
 * Armed: P-521 (ECC) leaves work. Tripped: someone proved P-521 broken by
 * spending the Tripwire output, and ECC leaves are dead from the next block.
 */
export function TripwireBadge() {
  const onShrincsnet = useIsShrincsnet();
  const { data, error } = useTripwire();
  if (!onShrincsnet) return null;

  let color = "var(--osrs-text-gray)";
  let text = "Tripwire: checking...";
  if (error) text = "Tripwire: unknown (explorer unreachable)";
  else if (data?.tripped) {
    color = "var(--osrs-text-red)";
    text = `Tripwire TRIPPED at block ${data.height ?? "?"}: ECC leaves are dead`;
  } else if (data) {
    color = "var(--osrs-text-green)";
    text = "Tripwire armed: ECC leaves still spendable";
  }
  return (
    <a
      href={`${SHRINCSNET.explorer}/address/${SHRINCSNET.tripwireAddress}`}
      target="_blank"
      rel="noopener noreferrer"
      title="If P-521 is ever broken, spending this output disables every ECC leaf"
      style={{ ...pill, color, textDecoration: "none" }}
    >
      ⚠ {text}
    </a>
  );
}

type FaucetState =
  | { stage: "idle" }
  | { stage: "challenge" | "claim" }
  | { stage: "work"; tried: number; expected: number }
  | { stage: "done"; txid: string }
  | { stage: "error"; message: string };

/** Ask SHRINCSNET's faucet for test coins, solving its proof of work here. */
export function FaucetButton({
  address,
  onClaimed,
}: {
  address: string;
  onClaimed?: (txid: string) => void;
}) {
  const [state, setState] = useState<FaucetState>({ stage: "idle" });
  const busy = ["challenge", "work", "claim"].includes(state.stage);
  const snapshot = useWallet((s) => s.snapshot);
  const target = useSettings((s) => s.confirmationTarget);
  const { source } = useChainSource();
  const claimed =
    state.stage === "done"
      ? snapshot?.transactions.find((t) => t.txid === state.txid)
      : undefined;
  const claimedState = txState(claimed?.confirmations ?? 0, target);

  const claim = async () => {
    try {
      const txid = await claimFromFaucet(
        address,
        DEFAULT_FAUCET_SATS,
        (stage, tried) =>
          setState(
            stage === "work"
              ? { stage, tried: tried ?? 0, expected: 2 ** 18 }
              : { stage },
          ),
      );
      setState({ stage: "done", txid });
      source?.watch?.(txid);
      onClaimed?.(txid);
    } catch (error) {
      setState({
        stage: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };

  return (
    <div style={{ display: "grid", gap: "8px" }}>
      <Button onClick={claim} disabled={busy}>
        {busy ? "Visiting the faucet..." : "Faucet: get 0.1 sBTC"}
      </Button>
      {state.stage === "work" && (
        <ThickProgressBar
          value={Math.min(state.tried, state.expected)}
          max={state.expected}
          tone="pending"
          animated
          label={`Solving the faucet's puzzle: ${state.tried.toLocaleString()} hashes`}
        />
      )}
      {state.stage === "done" && (
        <>
          <ThickProgressBar
            value={Math.min(claimed?.confirmations ?? 0, target)}
            max={target}
            tone={claimedState === "complete" ? "complete" : "pending"}
            animated={claimedState !== "complete"}
            full
            label={
              claimedState === "complete"
                ? "Faucet coins confirmed: they're in the bank"
                : claimedState === "confirming"
                  ? `Faucet coins: ${claimed?.confirmations}/${target} confirmations`
                  : "Faucet coins waiting in the mempool"
            }
          />
          <a
            href={shrincsnetTxUrl(state.txid)}
            target="_blank"
            rel="noopener noreferrer"
            style={{ color: "var(--osrs-text-cyan)", fontSize: "10px" }}
          >
            {state.txid.slice(0, 16)}… on the explorer
          </a>
        </>
      )}
      {state.stage === "error" && (
        <span style={{ color: "var(--osrs-text-red)", fontSize: "11px" }}>
          Faucet: {state.message}
        </span>
      )}
    </div>
  );
}

/** How far the block scan has read, and a way to look further back. */
export function ScanStatus() {
  const progress = useScanProgress((s) => s.progress);
  const birthHeight = useWallet((s) =>
    isP2mrConfig(s.config) ? s.config.birthHeight : undefined,
  );
  const [from, setFrom] = useState("");

  const rescan = () => {
    const height = Number(from);
    if (!height) return;
    useWallet.setState(({ config }) =>
      isP2mrConfig(config)
        ? { config: { ...config, birthHeight: height }, snapshot: null }
        : {},
    );
    setFrom("");
  };

  return (
    <div style={{ display: "grid", gap: "6px", fontSize: "11px" }}>
      <span style={{ color: "var(--osrs-text-gray)" }}>
        {progress
          ? progress.scannedTo < progress.tip
            ? `Reading blocks: ${progress.scannedTo.toLocaleString()} of ${progress.tip.toLocaleString()}`
            : `Up to date at block ${progress.tip.toLocaleString()}`
          : "Reading blocks..."}
        {` · coins found from block ${birthHeight ?? `${RECENT_BLOCKS} back`}`}
      </span>
      <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
        <input
          value={from}
          inputMode="numeric"
          placeholder="block"
          aria-label="Rescan from block"
          onChange={(e) => setFrom(e.target.value.replace(/\D/g, ""))}
          style={{
            width: "80px",
            padding: "3px 6px",
            fontSize: "11px",
            backgroundColor: "var(--osrs-brown-medium)",
            color: "var(--osrs-text-white)",
            border: "2px solid var(--inv-slot-border)",
            borderRadius: "4px",
          }}
        />
        <Button
          variant="secondary"
          style={{ fontSize: "10px", padding: "2px 8px" }}
          disabled={!from}
          onClick={rescan}
        >
          Rescan from block
        </Button>
      </div>
    </div>
  );
}
