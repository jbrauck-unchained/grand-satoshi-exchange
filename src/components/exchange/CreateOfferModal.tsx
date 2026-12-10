/**
 * Sell offer wizard: pick coins (or let the exchange pick), destination,
 * amount, fee, then review. Creating the offer builds the unsigned PSBT;
 * signing happens from its slot.
 */

import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { validateAddress } from "@caravan/bitcoin";
import { Modal } from "../ui/Modal";
import { Button } from "../ui/Button";
import { AddressInput, NumberInput } from "../ui/Input";
import { GoldAmount } from "../ui/Display/GoldAmount";
import { CoinInventory, outpoint } from "../ui/Grid";
import { reservedOutpoints } from "@/lib/activity";
import { firstUnused } from "@/lib/sync";
import { CHANGE } from "@/lib/derivation";
import { buildPsbt, planSpend, SpendError, type SpendPlan } from "@/lib/spend";
import type { Utxo } from "@/lib/types";
import { useChainSource } from "@/hooks/useChainSource";
import { FEE_PRESETS, useFeeRates } from "@/hooks/useFeeRates";
import { useExchange } from "@/stores/exchangeStore";
import { useSettings } from "@/stores/settingsStore";
import { useSnapshot, useWalletConfig } from "@/stores/walletStore";

export interface CreateOfferModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Coins picked in the Bank, as `txid:vout`. */
  preSelected?: ReadonlySet<string>;
}

const STEPS = ["coins", "destination", "amount", "fee", "review"] as const;
type Step = (typeof STEPS)[number];
const STEP_TITLES: Record<Step, string> = {
  coins: "Pick coins",
  destination: "Destination",
  amount: "Amount",
  fee: "Fee",
  review: "Review & confirm",
};

const panel: CSSProperties = {
  padding: "12px",
  backgroundColor: "var(--osrs-brown-dark)",
  borderRadius: "4px",
  marginTop: "12px",
};
const caption: CSSProperties = {
  color: "var(--osrs-text-gray)",
  fontSize: "12px",
  marginBottom: "4px",
};
const prose: CSSProperties = {
  color: "var(--osrs-text-white)",
  fontSize: "14px",
  marginBottom: "12px",
};
const errorText: CSSProperties = {
  marginTop: "8px",
  color: "var(--osrs-text-red)",
  fontSize: "12px",
};

export function CreateOfferModal({
  isOpen,
  onClose,
  preSelected,
}: CreateOfferModalProps) {
  const config = useWalletConfig();
  const snapshot = useSnapshot();
  const network = useSettings((s) => s.network);
  const offers = useExchange((s) => s.offers);
  const { source } = useChainSource();
  const { rates, isEstimate } = useFeeRates();

  const [step, setStep] = useState<Step>("coins");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [destination, setDestination] = useState("");
  const [amount, setAmount] = useState("");
  const [sendMax, setSendMax] = useState(false);
  const [feeRate, setFeeRate] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const hasPicks = !!preSelected && preSelected.size > 0;
    setPicked(new Set(hasPicks ? preSelected : []));
    setStep(hasPicks ? "destination" : "coins");
    setDestination("");
    setAmount("");
    setSendMax(false);
    setFeeRate("");
    setError(null);
  }, [isOpen, preSelected]);

  // Default to the standard rate once estimates arrive.
  useEffect(() => {
    if (isOpen && !feeRate && !isEstimate) setFeeRate(String(rates.standard));
  }, [isOpen, feeRate, isEstimate, rates.standard]);

  const reserved = useMemo(() => reservedOutpoints(offers), [offers]);
  const coins = useMemo(
    () => (snapshot?.utxos ?? []).filter((u) => !reserved.has(outpoint(u))),
    [snapshot, reserved],
  );
  const chosen = useMemo(
    () => coins.filter((u) => picked.has(outpoint(u))),
    [coins, picked],
  );
  const pool = chosen.length > 0 ? chosen : coins;
  const poolSats = pool.reduce((s, u) => s + u.valueSats, 0);

  const addressError = useMemo(() => {
    if (!destination) return null;
    try {
      return validateAddress(destination, network) || null;
    } catch {
      return "Invalid address";
    }
  }, [destination, network]);

  const amountSats = Number(amount || 0);
  const rate = Number(feeRate || 0);

  const plan = useMemo((): SpendPlan | string | null => {
    if (!config || step !== "review") return null;
    try {
      return planSpend(config, {
        coins: pool,
        useAll: chosen.length > 0,
        destination,
        amountSats: sendMax ? "max" : amountSats,
        feeRate: rate,
      });
    } catch (e) {
      return e instanceof SpendError ? e.message : String(e);
    }
  }, [config, step, pool, chosen, destination, sendMax, amountSats, rate]);

  const canProceed = (): boolean => {
    switch (step) {
      case "coins":
        return coins.length > 0;
      case "destination":
        return !!destination && !addressError;
      case "amount":
        return sendMax || (amountSats > 0 && amountSats <= poolSats);
      case "fee":
        return rate >= 1;
      case "review":
        return typeof plan === "object" && plan !== null;
    }
  };

  const move = (by: number) => setStep(STEPS[STEPS.indexOf(step) + by] ?? step);

  const toggle = (coin: Utxo) => {
    const next = new Set(picked);
    const id = outpoint(coin);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setPicked(next);
  };

  const handleCreate = async () => {
    if (!config || !snapshot || !source || typeof plan !== "object" || !plan) {
      return;
    }
    setCreating(true);
    setError(null);
    try {
      const promised = new Set(offers.map((o) => o.changeAddress));
      const change =
        snapshot.addresses.find(
          (a) => a.branch === CHANGE && !a.used && !promised.has(a.address),
        ) ?? firstUnused(snapshot.addresses, CHANGE);
      const unsignedPsbt = await buildPsbt(
        config,
        plan,
        change,
        snapshot.addresses,
        source,
      );
      useExchange.getState().addOffer({
        id: crypto.randomUUID(),
        createdAt: Date.now(),
        unsignedPsbt,
        signed: {},
        requiredSignatures: config.quorum.requiredSigners,
        destination: plan.destination,
        amountSats: plan.amountSats,
        feeSats: plan.feeSats,
        feeRate: plan.feeRate,
        changeSats: plan.changeSats,
        changeAddress: plan.changeSats > 0 ? change?.address : undefined,
        inputs: plan.inputs.map(outpoint),
      });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setCreating(false);
    }
  };

  const renderCoins = () => (
    <>
      <p style={prose}>
        Pick the coins to spend, or pick none and the exchange will choose for
        you.
      </p>
      <CoinInventory
        title="Bank"
        coins={coins}
        selected={picked}
        onToggle={toggle}
      />
      <div style={panel}>
        <div style={caption}>
          {chosen.length > 0
            ? `${chosen.length} coin${chosen.length === 1 ? "" : "s"} picked`
            : "Automatic (all coins available)"}
        </div>
        <GoldAmount sats={poolSats} showBtc />
      </div>
      {reserved.size > 0 && (
        <p style={{ ...caption, marginTop: "8px" }}>
          Coins held by other open offers are left out.
        </p>
      )}
    </>
  );

  const renderDestination = () => (
    <>
      <p style={prose}>Where should the coins go?</p>
      <AddressInput
        value={destination}
        onChange={(v) => setDestination(v.trim())}
        network={network}
        label="Destination address"
        placeholder={network === "mainnet" ? "bc1q..." : "tb1q... / bcrt1q..."}
      />
      {addressError && <div style={errorText}>{addressError}</div>}
    </>
  );

  const renderAmount = () => (
    <>
      <p style={prose}>How much do you want to send?</p>
      <div style={{ marginBottom: "12px" }}>
        <div style={caption}>Available</div>
        <GoldAmount sats={poolSats} showBtc />
      </div>
      <NumberInput
        value={sendMax ? "" : amount}
        onChange={(v) => {
          setSendMax(false);
          setAmount(v);
        }}
        label="Amount (sats)"
        placeholder={sendMax ? "Everything, minus the fee" : "0"}
      />
      <div style={{ marginTop: "12px", display: "flex", gap: "8px" }}>
        <Button
          variant="secondary"
          onClick={() => {
            setSendMax(false);
            setAmount(String(Math.floor(poolSats / 2)));
          }}
        >
          50%
        </Button>
        <Button
          variant={sendMax ? "primary" : "secondary"}
          onClick={() => setSendMax(true)}
        >
          MAX
        </Button>
      </div>
      {!sendMax && amountSats > poolSats && (
        <div style={errorText}>More than the coins hold</div>
      )}
    </>
  );

  const renderFee = () => (
    <>
      <p style={prose}>How fast should it confirm?</p>
      <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
        {FEE_PRESETS.map((preset) => {
          const presetRate = rates[preset.key];
          const active = rate === presetRate;
          return (
            <button
              type="button"
              key={preset.key}
              onClick={() => setFeeRate(String(presetRate))}
              style={{
                display: "flex",
                justifyContent: "space-between",
                padding: "12px",
                font: "inherit",
                cursor: "pointer",
                textAlign: "left",
                backgroundColor: active
                  ? "var(--osrs-brown-medium)"
                  : "var(--osrs-brown-dark)",
                border: active
                  ? "2px solid var(--osrs-text-yellow)"
                  : "2px solid var(--inv-slot-border)",
                borderRadius: "4px",
              }}
            >
              <span>
                <span
                  style={{
                    display: "block",
                    color: "var(--osrs-text-yellow)",
                    fontSize: "14px",
                  }}
                >
                  {preset.label}
                </span>
                <span
                  style={{ color: "var(--osrs-text-gray)", fontSize: "12px" }}
                >
                  {preset.eta}
                </span>
              </span>
              <span
                style={{ color: "var(--osrs-text-white)", fontSize: "14px" }}
              >
                {presetRate} sat/vB
              </span>
            </button>
          );
        })}
      </div>
      <div style={{ marginTop: "12px" }}>
        <NumberInput
          value={feeRate}
          onChange={setFeeRate}
          label="Custom rate (sat/vB)"
          allowDecimals
        />
      </div>
      {isEstimate && (
        <p style={{ ...caption, marginTop: "8px" }}>
          Couldn&apos;t load fee estimates; showing the 1 sat/vB minimum.
        </p>
      )}
    </>
  );

  const renderReview = () => {
    if (typeof plan === "string") return <div style={errorText}>{plan}</div>;
    if (!plan) return null;
    return (
      <>
        <div style={{ ...panel, marginTop: 0 }}>
          <div style={{ marginBottom: "10px" }}>
            <div style={caption}>Sending</div>
            <GoldAmount sats={plan.amountSats} showBtc />
          </div>
          <div style={{ marginBottom: "10px" }}>
            <div style={caption}>To</div>
            <div
              style={{
                color: "var(--osrs-text-white)",
                fontSize: "11px",
                fontFamily: "monospace",
                wordBreak: "break-all",
              }}
            >
              {plan.destination}
            </div>
          </div>
          <div style={{ marginBottom: "10px" }}>
            <div style={caption}>Fee</div>
            <div style={{ color: "var(--osrs-text-white)", fontSize: "14px" }}>
              {plan.feeSats.toLocaleString()} sats ({plan.feeRate} sat/vB)
            </div>
          </div>
          <div style={{ marginBottom: "10px" }}>
            <div style={caption}>Change back to the bank</div>
            <div style={{ color: "var(--osrs-text-white)", fontSize: "14px" }}>
              {plan.changeSats > 0
                ? `${plan.changeSats.toLocaleString()} sats`
                : "None"}
            </div>
          </div>
          <div
            style={{
              paddingTop: "10px",
              borderTop: "1px solid var(--inv-slot-border)",
            }}
          >
            <div style={caption}>
              Spending {plan.inputs.length} coin
              {plan.inputs.length === 1 ? "" : "s"}
            </div>
            <GoldAmount
              sats={plan.inputs.reduce((s, u) => s + u.valueSats, 0)}
              showBtc
            />
          </div>
        </div>
        {error && <div style={errorText}>{error}</div>}
      </>
    );
  };

  const content = {
    coins: renderCoins,
    destination: renderDestination,
    amount: renderAmount,
    fee: renderFee,
    review: renderReview,
  }[step];

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Sell offer">
      <div style={{ minHeight: "400px" }}>
        <div
          style={{
            marginBottom: "16px",
            padding: "8px",
            backgroundColor: "var(--osrs-brown-medium)",
            borderRadius: "4px",
            textAlign: "center",
          }}
        >
          <div style={{ color: "var(--osrs-text-yellow)", fontSize: "14px" }}>
            Step {STEPS.indexOf(step) + 1} of {STEPS.length}
          </div>
          <div style={{ color: "var(--osrs-text-white)", fontSize: "12px" }}>
            {STEP_TITLES[step]}
          </div>
        </div>

        {content()}

        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            marginTop: "24px",
          }}
        >
          <Button
            variant="secondary"
            onClick={() => move(-1)}
            disabled={step === "coins"}
          >
            Back
          </Button>
          {step === "review" ? (
            <Button
              variant="primary"
              onClick={handleCreate}
              disabled={!canProceed() || creating}
            >
              {creating ? "Creating..." : "Place offer"}
            </Button>
          ) : (
            <Button
              variant="primary"
              onClick={() => move(1)}
              disabled={!canProceed()}
            >
              Next
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
}
