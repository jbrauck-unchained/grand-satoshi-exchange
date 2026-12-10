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
import { useIsShrincsnet } from "@/stores/settingsStore";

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
        <a
          href={shrincsnetTxUrl(state.txid)}
          target="_blank"
          rel="noopener noreferrer"
          style={{ color: "var(--osrs-text-cyan)", fontSize: "11px" }}
        >
          Coins on their way: {state.txid.slice(0, 16)}…
        </a>
      )}
      {state.stage === "error" && (
        <span style={{ color: "var(--osrs-text-red)", fontSize: "11px" }}>
          Faucet: {state.message}
        </span>
      )}
    </div>
  );
}
