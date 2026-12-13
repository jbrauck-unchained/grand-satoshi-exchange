import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CollectionSlot } from "../components/exchange/CollectionSlot";
import { TransactionTypeModal } from "../components/exchange/TransactionTypeModal";
import { CreateOfferModal } from "../components/exchange/CreateOfferModal";
import { OfferCompleteModal } from "../components/exchange/OfferCompleteModal";
import { TxDetailsModal } from "../components/exchange/TxDetailsModal";
import { SigningModal } from "../components/hardware/SigningModal";
import { SpeedUpModal } from "../components/vault/SpeedUpModal";
import { ReceiveModal } from "../components/modals/ReceiveModal";
import { ConfirmDialog } from "../components/ui/Modal";
import { buildSlots, SLOT_COUNT, type Slot } from "@/lib/activity";
import { finalizeTransaction } from "@/lib/spend";
import { finalizeP2mr } from "@/lib/p2mr/psbt";
import { isP2mrConfig, policyOf } from "@/lib/p2mr/wallet";
import { TripwireBadge } from "../components/vault/Shrincsnet";
import type { WalletTx } from "@/lib/types";
import { useChainSource } from "@/hooks/useChainSource";
import { useWalletSync } from "@/hooks/useWalletSync";
import { useExchange } from "@/stores/exchangeStore";
import { useSettings } from "@/stores/settingsStore";
import { useSnapshot, useWalletConfig } from "@/stores/walletStore";

interface Placed {
  txid: string;
  amountSats: number;
  feeSats: number;
  destination: string;
}

/** Grand Exchange chat lines, like "Finished selling 50,000 sats". */
function useChatLog(slots: Slot[]) {
  const previous = useRef<Map<string, Slot["state"]> | null>(null);
  const [lines, setLines] = useState<string[]>([]);

  useEffect(() => {
    const before = previous.current;
    previous.current = new Map(slots.map((s) => [s.key, s.state]));
    if (!before) return;

    const fresh: string[] = [];
    slots.forEach((slot) => {
      if (slot.kind !== "tx" || before.get(slot.key) === slot.state) return;
      const sats = `${slot.tx.amountSats.toLocaleString()} sats`;
      const verb = slot.tx.direction === "incoming" ? "buying" : "selling";
      if (slot.state === "complete") fresh.push(`Finished ${verb} ${sats}.`);
      if (slot.state === "aborted") {
        fresh.push(`Your offer for ${sats} was aborted.`);
      }
      if (slot.state === "mempool" && !before.has(slot.key)) {
        fresh.push(
          slot.tx.direction === "incoming"
            ? `Incoming offer: ${sats}.`
            : `Offer placed: ${sats}.`,
        );
      }
    });
    if (fresh.length) setLines((l) => [...l, ...fresh].slice(-4));
  }, [slots]);

  return lines;
}

export function Exchange() {
  const config = useWalletConfig();
  const snapshot = useSnapshot();
  const network = useSettings((s) => s.network);
  const target = useSettings((s) => s.confirmationTarget);
  const { source } = useChainSource();
  const { refresh } = useWalletSync();
  const queryClient = useQueryClient();

  const offers = useExchange((s) => s.offers);
  const collectedList = useExchange((s) => s.collected);
  const firstSeen = useExchange((s) => s.firstSeen);
  const { markBroadcast, removeOffer, collect } = useExchange.getState();

  const [typeOpen, setTypeOpen] = useState(false);
  const [sendOpen, setSendOpen] = useState(false);
  const [receiveOpen, setReceiveOpen] = useState(false);
  const [signingId, setSigningId] = useState<string | null>(null);
  const [abortId, setAbortId] = useState<string | null>(null);
  const [broadcastingId, setBroadcastingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [placed, setPlaced] = useState<Placed | null>(null);
  const [viewing, setViewing] = useState<WalletTx | null>(null);
  const [speedingUp, setSpeedingUp] = useState<string | null>(null);
  // Stuck payments that already have a replacement waiting to be signed.
  const replacing = new Set(
    offers.filter((o) => o.replaces && !o.txid).map((o) => o.replaces),
  );
  const canSpeedUp = isP2mrConfig(config) && !!source?.transaction;

  const slots = useMemo(
    () =>
      buildSlots({
        offers,
        transactions: snapshot?.transactions ?? [],
        collected: new Set(collectedList),
        firstSeen,
        confirmationTarget: target,
        syncedAt: snapshot?.syncedAt,
      }),
    [offers, snapshot, collectedList, firstSeen, target],
  );
  const chat = useChatLog(slots);
  const visible = slots.slice(0, SLOT_COUNT);
  const waiting = slots.length - visible.length;

  const handleBroadcast = async (offerId: string) => {
    const offer = offers.find((o) => o.id === offerId);
    if (!offer || !source) return;
    setBroadcastingId(offerId);
    setNotice(null);
    try {
      const signed = Object.values(offer.signed);
      const { hex, txid } =
        offer.p2mr && isP2mrConfig(config)
          ? finalizeP2mr(
              policyOf(config),
              offer.p2mr.leafIndex,
              offer.unsignedPsbt,
              signed,
            )
          : finalizeTransaction(offer.unsignedPsbt, signed);
      await source.broadcast(hex);
      source.watch?.(txid);
      markBroadcast(offerId, txid);
      if (offer.replaces) {
        // The node took the replacement, so the original is gone.
        source.forget?.(offer.replaces);
        collect(offer.replaces);
      }
      setPlaced({
        txid,
        amountSats: offer.amountSats,
        feeSats: offer.feeSats,
        destination: offer.destination,
      });
      queryClient.invalidateQueries({ queryKey: ["fee-rates"] });
      refresh();
    } catch (error) {
      setNotice(
        `Broadcast failed: ${error instanceof Error ? error.message : error}`,
      );
    } finally {
      setBroadcastingId(null);
    }
  };

  const handleView = (txid: string) => {
    const slot = slots.find((s) => s.kind === "tx" && s.tx.txid === txid);
    if (slot?.kind === "tx") setViewing(slot.tx);
  };

  const handleSell = () => {
    if (slots.length >= SLOT_COUNT) {
      setNotice("All eight slots are in use. Collect a finished offer first.");
      return;
    }
    setSendOpen(true);
  };

  if (!config) {
    return (
      <div style={{ padding: "40px" }}>
        <div
          style={{
            maxWidth: "600px",
            margin: "0 auto",
            padding: "40px",
            textAlign: "center",
            backgroundColor: "var(--osrs-brown-dark)",
            borderRadius: "4px",
            border: "2px solid var(--inv-slot-border)",
          }}
        >
          <h2
            style={{
              color: "var(--osrs-text-yellow)",
              marginBottom: "16px",
              fontSize: "24px",
            }}
          >
            No Wallet Loaded
          </h2>
          <p style={{ color: "var(--osrs-text-white)", fontSize: "14px" }}>
            Import a wallet from the Bank to use the Exchange.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div style={{ padding: "20px" }}>
      <h3
        style={{
          color: "var(--osrs-text-yellow)",
          marginBottom: "16px",
          textAlign: "center",
          fontSize: "20px",
        }}
      >
        Grand Exchange
      </h3>
      <div
        style={{
          display: "flex",
          justifyContent: "center",
          marginBottom: "12px",
        }}
      >
        <TripwireBadge />
      </div>

      {notice && (
        <div
          role="alert"
          style={{
            padding: "12px",
            marginBottom: "16px",
            backgroundColor: "var(--osrs-brown-dark)",
            border: "2px solid var(--osrs-text-red)",
            borderRadius: "4px",
            color: "var(--osrs-text-red)",
            fontSize: "12px",
          }}
        >
          {notice}
        </div>
      )}

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(2, 1fr)",
          gap: "16px",
          marginBottom: "16px",
        }}
      >
        {Array.from({ length: SLOT_COUNT }, (_, i) => {
          const slot = visible[i] ?? null;
          return (
            <CollectionSlot
              key={slot?.key ?? `empty-${i}`}
              slotNumber={i + 1}
              slot={slot}
              confirmationTarget={target}
              broadcasting={
                slot?.kind === "offer" && slot.key === broadcastingId
              }
              onClickEmpty={() => setTypeOpen(true)}
              onSign={setSigningId}
              onBroadcast={handleBroadcast}
              onAbort={setAbortId}
              onView={handleView}
              onCollect={collect}
              onSpeedUp={
                canSpeedUp && slot?.kind === "tx" && !replacing.has(slot.key)
                  ? setSpeedingUp
                  : undefined
              }
            />
          );
        })}
      </div>

      {waiting > 0 && (
        <p
          style={{
            color: "var(--osrs-text-orange)",
            fontSize: "12px",
            textAlign: "center",
            marginBottom: "16px",
          }}
        >
          {waiting} more offer{waiting === 1 ? "" : "s"} waiting for a free
          slot. Collect a finished one to make room.
        </p>
      )}

      <div
        aria-live="polite"
        style={{
          padding: "10px 12px",
          minHeight: "72px",
          backgroundColor: "var(--osrs-brown-medium)",
          border: "2px solid var(--inv-slot-border)",
          borderRadius: "4px",
          fontSize: "12px",
          lineHeight: 1.6,
        }}
      >
        {chat.length === 0 ? (
          <span style={{ color: "var(--osrs-text-gray)" }}>
            Click an empty slot to buy (receive) or sell (send). A slot glows
            yellow while it waits on the network and turns green after {target}{" "}
            confirmation{target === 1 ? "" : "s"}.
          </span>
        ) : (
          chat.map((line, i) => (
            <div key={i}>
              <span style={{ color: "var(--osrs-text-white)" }}>
                Grand Exchange:{" "}
              </span>
              <span style={{ color: "var(--osrs-text-cyan)" }}>{line}</span>
            </div>
          ))
        )}
      </div>

      <TransactionTypeModal
        isOpen={typeOpen}
        onClose={() => setTypeOpen(false)}
        onSelectSend={handleSell}
        onSelectReceive={() => setReceiveOpen(true)}
      />
      <CreateOfferModal isOpen={sendOpen} onClose={() => setSendOpen(false)} />
      <ReceiveModal
        isOpen={receiveOpen}
        onClose={() => setReceiveOpen(false)}
      />
      <SigningModal
        offer={offers.find((o) => o.id === signingId) ?? null}
        onClose={() => setSigningId(null)}
      />
      {placed && (
        <OfferCompleteModal
          isOpen
          onClose={() => setPlaced(null)}
          network={network}
          {...placed}
        />
      )}
      <SpeedUpModal
        txid={speedingUp}
        onClose={() => setSpeedingUp(null)}
        onCreated={(offerId) => {
          setSpeedingUp(null);
          setSigningId(offerId);
        }}
      />
      <TxDetailsModal
        tx={viewing}
        network={network}
        onClose={() => setViewing(null)}
      />
      <ConfirmDialog
        isOpen={abortId !== null}
        onClose={() => setAbortId(null)}
        onConfirm={() => {
          if (abortId) removeOffer(abortId);
          setAbortId(null);
        }}
        title="Abort offer"
        message="Abort this offer? Its signatures are discarded and its coins go back to the bank."
        confirmVariant="danger"
      />
    </div>
  );
}
