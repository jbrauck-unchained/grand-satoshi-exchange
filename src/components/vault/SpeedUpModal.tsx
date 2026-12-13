/**
 * Speed up a stuck spend from the stronghold: the same payment with a bigger
 * fee (replace-by-fee), as a new offer to sign and broadcast. Through the
 * classical leaf the replacement is tiny, so it pays a high rate for little
 * more than the original's fee.
 */

import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { useQuery } from "@tanstack/react-query";
import { Modal } from "../ui/Modal";
import { Button } from "../ui/Button";
import { NumberInput } from "../ui/Input";
import { LeafIcons } from "./LeafIcons";
import { useTripwire } from "./Shrincsnet";
import { planReplacement, type Replacement } from "@/lib/p2mr/bump";
import { buildP2mrPsbt } from "@/lib/p2mr/psbt";
import {
  LEAF_VERSION_ECC,
  LEAF_VERSION_PQC,
  requiredSignatures,
} from "@/lib/p2mr/policy";
import { isP2mrConfig, policyOf, vaultAddress } from "@/lib/p2mr/wallet";
import { useChainSource } from "@/hooks/useChainSource";
import { useFeeRates } from "@/hooks/useFeeRates";
import { useExchange } from "@/stores/exchangeStore";
import { useSettings } from "@/stores/settingsStore";
import { useWalletConfig } from "@/stores/walletStore";

const prose: CSSProperties = {
  color: "var(--osrs-text-white)",
  fontSize: "13px",
  lineHeight: 1.5,
  margin: 0,
};
const caption: CSSProperties = {
  color: "var(--osrs-text-gray)",
  fontSize: "11px",
  lineHeight: 1.5,
};
const panel: CSSProperties = {
  padding: "10px 12px",
  backgroundColor: "var(--osrs-brown-dark)",
  borderRadius: "4px",
  fontSize: "12px",
  color: "var(--osrs-text-white)",
  display: "grid",
  gap: "2px",
};

const sats = (n: number) => `${n.toLocaleString()} sats`;

export function SpeedUpModal({
  txid,
  onClose,
  onCreated,
}: {
  /** The stuck transaction; null when closed. */
  txid: string | null;
  onClose: () => void;
  /** Called with the replacement offer's id, ready for signing. */
  onCreated: (offerId: string) => void;
}) {
  const config = useWalletConfig();
  const network = useSettings((s) => s.network);
  const { source } = useChainSource();
  const { rates } = useFeeRates();
  const tripwire = useTripwire();
  const vault = config && isP2mrConfig(config) ? config : null;
  const policy = useMemo(() => (vault ? policyOf(vault) : null), [vault]);

  const original = useQuery({
    queryKey: ["speed-up", txid],
    queryFn: () => source!.transaction!(txid!),
    enabled: !!txid && !!source?.transaction,
    staleTime: 0,
    gcTime: 0,
  });

  const [rateText, setRateText] = useState("");
  const [picked, setPicked] = useState<number | null>(null);
  useEffect(() => {
    setRateText("");
    setPicked(null);
  }, [txid]);

  const tx = original.data;
  const originalVsize = tx?.weight ? Math.ceil(tx.weight / 4) : 0;
  const originalRate =
    tx?.fee != null && originalVsize ? tx.fee / originalVsize : 0;
  // Beat the spam, which tops out around the explorer's fastest estimate.
  const suggested = Math.max(rates.fast + 1, Math.ceil(originalRate) + 1);
  const targetRate = Number(rateText) > 0 ? Number(rateText) : suggested;

  const dead = (i: number) =>
    !!tripwire.data?.tripped &&
    policy?.leaves[i]?.leafVersion === LEAF_VERSION_ECC;

  const plans = useMemo<(Replacement | string)[]>(() => {
    if (!policy || !vault || !tx) return [];
    return policy.leaves.map((_, leafIndex) => {
      try {
        return planReplacement({
          original: tx,
          policy,
          vaultAddress: vaultAddress(vault),
          leafIndex,
          targetRate,
          network,
        });
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    });
  }, [policy, vault, tx, targetRate, network]);

  // The cheapest leaf that can still spend.
  const cheapest = plans.reduce<number>((best, plan, i) => {
    if (typeof plan !== "object" || dead(i)) return best;
    const current = plans[best];
    return best < 0 ||
      typeof current !== "object" ||
      plan.feeSats < current.feeSats
      ? i
      : best;
  }, -1);
  const chosen = picked ?? cheapest;
  const plan = chosen >= 0 ? plans[chosen] : undefined;
  const problem =
    !tx || cheapest >= 0
      ? null
      : (plans.find((p) => typeof p === "string") as string | undefined) ??
        "No leaf of the stronghold can sign a replacement";

  const create = () => {
    if (!policy || !txid || typeof plan !== "object") return;
    const leaf = policy.leaves[plan.leafIndex];
    const id = crypto.randomUUID();
    useExchange.getState().addOffer({
      id,
      createdAt: Date.now(),
      unsignedPsbt: buildP2mrPsbt({
        policy,
        leafIndex: plan.leafIndex,
        network,
        inputs: plan.inputs,
        outputs: plan.outputs,
      }),
      signed: {},
      requiredSignatures: requiredSignatures(leaf.leaf),
      signatureCount: 0,
      p2mr: { leafIndex: plan.leafIndex },
      destination: plan.payment.address,
      amountSats: plan.payment.valueSats,
      feeSats: plan.feeSats,
      feeRate: plan.feeRate,
      changeSats: plan.changeSats,
      inputs: plan.inputs.map((i) => `${i.txid}:${i.vout}`),
      replaces: txid,
    });
    onCreated(id);
  };

  return (
    <Modal isOpen={!!txid} onClose={onClose} title="Speed up" size="md">
      <div style={{ display: "grid", gap: "12px" }}>
        <p style={prose}>
          Replace this payment with the same one paying a bigger fee. Miners
          take the higher fee, and the original drops out of the mempool.
        </p>

        {original.isLoading && <p style={caption}>Looking it up...</p>}
        {original.error && (
          <p style={{ ...caption, color: "var(--osrs-text-red)" }}>
            Couldn&apos;t load the transaction: {String(original.error)}
          </p>
        )}

        {tx && (
          <>
            <div style={panel}>
              <span style={{ color: "var(--osrs-text-yellow)" }}>Now</span>
              <span>
                {sats(tx.fee ?? 0)} fee · {originalVsize.toLocaleString()} vB ·{" "}
                {originalRate.toFixed(2)} sat/vB
              </span>
            </div>

            <NumberInput
              value={rateText}
              onChange={setRateText}
              label="Fee rate to aim for (sat/vB)"
              placeholder={String(suggested)}
              helpText={`The explorer's fastest estimate is ${rates.fast} sat/vB.`}
              allowDecimals
            />

            <div style={{ display: "grid", gap: "8px" }}>
              {policy?.leaves.map((leaf, i) => {
                const option = plans[i];
                const pqc = leaf.leafVersion === LEAF_VERSION_PQC;
                const disabled = dead(i) || typeof option !== "object";
                const active = i === chosen;
                return (
                  <button
                    type="button"
                    key={i}
                    disabled={disabled}
                    onClick={() => setPicked(i)}
                    style={{
                      display: "grid",
                      gap: "4px",
                      padding: "10px 12px",
                      font: "inherit",
                      textAlign: "left",
                      cursor: disabled ? "not-allowed" : "pointer",
                      opacity: disabled ? 0.5 : 1,
                      backgroundColor: active
                        ? "var(--osrs-brown-medium)"
                        : "var(--osrs-brown-dark)",
                      border: active
                        ? "2px solid var(--osrs-text-yellow)"
                        : "2px solid var(--inv-slot-border)",
                      borderRadius: "4px",
                    }}
                  >
                    <span
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "8px",
                        fontSize: "13px",
                        color: pqc
                          ? "var(--osrs-text-cyan)"
                          : "var(--osrs-text-orange)",
                      }}
                    >
                      <LeafIcons leaf={leaf} height={24} />
                      Leaf {i + 1}: {pqc ? "post-quantum" : "classical (P-521)"}
                    </span>
                    {typeof option === "object" ? (
                      <span
                        style={{
                          fontSize: "12px",
                          color: "var(--osrs-text-white)",
                        }}
                      >
                        {sats(option.feeSats)} fee ·{" "}
                        {option.vsize.toLocaleString()} vB ·{" "}
                        {option.feeRate.toFixed(2)} sat/vB ·{" "}
                        <span style={{ color: "var(--osrs-text-yellow)" }}>
                          +{sats(option.feeSats - option.originalFee)}
                        </span>
                      </span>
                    ) : (
                      <span style={caption}>{option}</span>
                    )}
                    {dead(i) && (
                      <span
                        style={{
                          ...caption,
                          color: "var(--osrs-text-red)",
                        }}
                      >
                        The Tripwire tripped: ECC leaves can no longer spend.
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {typeof plan === "object" && (
              <p style={caption}>
                The payment of {sats(plan.payment.valueSats)} stays the same;
                your change{" "}
                {plan.changeSats > 0
                  ? `drops by ${sats(plan.feeSats - plan.originalFee)}`
                  : "is too small to keep and goes to the fee"}
                . A replacement must pay the old fee plus 1 sat/vB of its own
                size, so a smaller leaf buys a much higher rate for little more.
              </p>
            )}
            {problem && (
              <p style={{ ...caption, color: "var(--osrs-text-red)" }}>
                Can&apos;t speed this up:{" "}
                {problem.charAt(0).toLowerCase() + problem.slice(1)}.
              </p>
            )}
          </>
        )}

        <div
          style={{ display: "flex", gap: "8px", justifyContent: "flex-end" }}
        >
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={typeof plan !== "object"}
            onClick={create}
          >
            Create replacement offer
          </Button>
        </div>
      </div>
    </Modal>
  );
}
