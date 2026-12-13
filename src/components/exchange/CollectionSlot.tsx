import type { CSSProperties } from "react";
import { slotProgress, type Slot } from "@/lib/activity";
import { Button } from "../ui/Button";
import { GoldAmount } from "../ui/Display/GoldAmount";
import { ThickProgressBar } from "../ui/ProgressBar/ThickProgressBar";

export interface CollectionSlotProps {
  slotNumber: number;
  slot: Slot | null;
  confirmationTarget: number;
  onClickEmpty: () => void;
  onSign: (offerId: string) => void;
  onBroadcast: (offerId: string) => void;
  onAbort: (offerId: string) => void;
  onView: (txid: string) => void;
  onCollect: (txid: string) => void;
  /** Offer to replace a stuck payment with a higher-fee one. */
  onSpeedUp?: (txid: string) => void;
  broadcasting: boolean;
}

const frame: CSSProperties = {
  padding: "12px",
  backgroundColor: "var(--osrs-brown-dark)",
  border: "2px solid var(--inv-slot-border)",
  borderRadius: "4px",
  minHeight: "180px",
  display: "flex",
  flexDirection: "column",
};

const small: CSSProperties = { fontSize: "11px", padding: "4px 8px" };

const short = (s: string, chars = 6) =>
  s.length <= chars * 2 ? s : `${s.slice(0, chars)}...${s.slice(-chars)}`;

function heading(slot: Slot): { title: string; icon: string; status: string } {
  if (slot.kind === "offer") {
    return {
      title: "Sell offer",
      icon: "/assets/exchange/gse_out.svg",
      status: slot.state === "ready" ? "Signed" : "Signing",
    };
  }
  const status = {
    mempool: "Mempool",
    confirming: "Confirming",
    complete: "Complete",
    aborted: "Aborted",
  }[slot.state];
  switch (slot.tx.direction) {
    case "incoming":
      return {
        title: "Buy offer",
        icon: "/assets/exchange/gse_in.svg",
        status,
      };
    case "self":
      return {
        title: "Moving coins",
        icon: "/assets/exchange/gse_out.svg",
        status,
      };
    default:
      return {
        title: "Sell offer",
        icon: "/assets/exchange/gse_out.svg",
        status,
      };
  }
}

const STATUS_COLOR: Record<string, string> = {
  Signing: "var(--osrs-text-orange)",
  Signed: "var(--osrs-text-orange)",
  Mempool: "var(--osrs-text-yellow)",
  Confirming: "var(--osrs-text-yellow)",
  Complete: "var(--osrs-text-green)",
  Aborted: "var(--osrs-text-red)",
};

export function CollectionSlot({
  slotNumber,
  slot,
  confirmationTarget,
  onClickEmpty,
  onSign,
  onBroadcast,
  onAbort,
  onView,
  onCollect,
  onSpeedUp,
  broadcasting,
}: CollectionSlotProps) {
  if (!slot) {
    return (
      <button
        type="button"
        className="ge-empty-slot"
        onClick={onClickEmpty}
        style={{
          ...frame,
          alignItems: "center",
          justifyContent: "center",
          cursor: "pointer",
          font: "inherit",
          width: "100%",
        }}
      >
        <div
          style={{
            color: "var(--osrs-text-gray)",
            fontSize: "12px",
            marginBottom: "8px",
          }}
        >
          Slot {slotNumber}
        </div>
        <div style={{ color: "var(--osrs-text-yellow)", fontSize: "14px" }}>
          Empty
        </div>
      </button>
    );
  }

  const { title, icon, status } = heading(slot);
  const progress = slotProgress(slot, confirmationTarget);
  const amount =
    slot.kind === "offer" ? slot.offer.amountSats : slot.tx.amountSats;
  const detail =
    slot.kind === "offer"
      ? slot.offer.replaces
        ? `Speeds up ${short(slot.offer.replaces, 8)}`
        : `→ ${short(slot.offer.destination)}`
      : slot.tx.direction === "incoming"
        ? `← ${short(slot.tx.txid, 8)}`
        : `→ ${short(slot.tx.counterparty ?? slot.tx.txid)}`;

  return (
    <div style={frame} data-slot-state={slot.state}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: "8px",
          marginBottom: "8px",
        }}
      >
        <img src={icon} alt="" width="24" height="24" />
        <div style={{ flex: 1 }}>
          <div style={{ color: "var(--osrs-text-yellow)", fontSize: "12px" }}>
            {title}
          </div>
          <div style={{ color: "var(--osrs-text-gray)", fontSize: "10px" }}>
            Slot {slotNumber}
          </div>
        </div>
        <div
          style={{
            color: STATUS_COLOR[status],
            fontSize: "10px",
            textTransform: "uppercase",
          }}
        >
          {status}
        </div>
      </div>

      <div style={{ marginBottom: "6px" }}>
        <GoldAmount sats={amount} />
      </div>
      <div
        style={{
          color: "var(--osrs-text-white)",
          fontSize: "10px",
          fontFamily: "monospace",
          marginBottom: "10px",
        }}
      >
        {detail}
      </div>

      <div style={{ marginBottom: "12px" }}>
        <ThickProgressBar {...progress} />
      </div>

      <div
        style={{
          display: "flex",
          gap: "6px",
          marginTop: "auto",
          flexWrap: "wrap",
        }}
      >
        {slot.kind === "offer" ? (
          <>
            {slot.state === "signing" ? (
              <Button
                variant="primary"
                style={small}
                onClick={() => onSign(slot.offer.id)}
              >
                Sign
              </Button>
            ) : (
              <Button
                variant="primary"
                style={small}
                disabled={broadcasting}
                onClick={() => onBroadcast(slot.offer.id)}
              >
                {broadcasting ? "Broadcasting..." : "Broadcast"}
              </Button>
            )}
            <Button
              variant="danger"
              style={small}
              disabled={broadcasting}
              onClick={() => onAbort(slot.offer.id)}
            >
              Abort offer
            </Button>
          </>
        ) : (
          <>
            {(slot.state === "complete" || slot.state === "aborted") && (
              <Button
                variant="primary"
                style={small}
                onClick={() => onCollect(slot.tx.txid)}
              >
                Collect
              </Button>
            )}
            {onSpeedUp &&
              slot.state === "mempool" &&
              slot.tx.direction !== "incoming" && (
                <Button
                  variant="primary"
                  style={small}
                  onClick={() => onSpeedUp(slot.tx.txid)}
                >
                  Speed up
                </Button>
              )}
            <Button
              variant="secondary"
              style={small}
              onClick={() => onView(slot.tx.txid)}
            >
              View
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
