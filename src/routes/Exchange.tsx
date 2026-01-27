/**
 * Grand Satoshi Exchange - Exchange View (Refactored)
 *
 * Unified collection slot system showing both incoming and outgoing transactions
 */

import { useState, useMemo } from "react";
import { CollectionSlot } from "../components/exchange/CollectionSlot";
import { TransactionTypeModal } from "../components/exchange/TransactionTypeModal";
import { CreateOfferModal } from "../components/exchange/CreateOfferModal";
import { SigningModal } from "../components/hardware/SigningModal";
import { OfferCompleteModal } from "../components/exchange/OfferCompleteModal";
import { ConfirmDialog } from "../components/ui/Modal";
import {
  usePendingOffers,
  useMonitoredTransactions,
  useTransactionStore,
} from "@/stores/transactionStore";
import { useHasWallet } from "@/stores/walletStore";
import { useClient, useClientStore } from "@/stores/clientStore";
import { broadcastTransaction } from "@/utils/broadcast";
import { useTransactionMonitoring } from "@/hooks/useTransactionMonitoring";
import { useIncomingTransactions } from "@/hooks/useIncomingTransactions";
import type { SignatureSet, CompletedTransaction } from "@/types/transaction";
import type { ExchangeSlotData } from "@/types/exchangeSlot";

export function Exchange() {
  // Modals
  const [showTypeModal, setShowTypeModal] = useState(false);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showSigningModal, setShowSigningModal] = useState(false);
  const [showCompleteModal, setShowCompleteModal] = useState(false);
  const [selectedOfferId, setSelectedOfferId] = useState<string | null>(null);
  const [cancelDialogOpen, setCancelDialogOpen] = useState(false);
  const [offerToCancel, setOfferToCancel] = useState<string | null>(null);
  const [completedTx, setCompletedTx] = useState<CompletedTransaction | null>(
    null,
  );

  // Get data from stores
  const pendingOffers = usePendingOffers();
  const monitoredTransactions = useMonitoredTransactions();
  const hasWallet = useHasWallet();
  const client = useClient();
  const network = useClientStore((state) => state.network);

  const selectedOffer = useTransactionStore((state) =>
    selectedOfferId
      ? state.pendingOffers.find((o) => o.id === selectedOfferId)
      : null,
  );

  const {
    removeOffer,
    updateOfferStatus,
    addSignature,
    addToHistory,
    startMonitoring,
  } = useTransactionStore();

  // Initialize transaction monitoring
  useTransactionMonitoring({
    pollInterval: 30000, // 30 seconds
    confirmationsForArchive: 10, // Auto-archive after 10 confirmations
  });

  // Initialize incoming transaction detection
  useIncomingTransactions();

  // Merge pending offers and monitored transactions into 8 slots
  const slots: ExchangeSlotData[] = useMemo(() => {
    const result: ExchangeSlotData[] = [];

    // Add pending offers (outgoing)
    for (const offer of pendingOffers) {
      result.push({ type: "outgoing", data: offer });
    }

    // Add monitored transactions that are < 10 confirmations (incoming)
    for (const tx of monitoredTransactions) {
      if (tx.confirmations < 10) {
        result.push({ type: "incoming", data: tx });
      }
    }

    // Fill remaining slots with empty
    while (result.length < 8) {
      result.push({ type: "empty", data: null });
    }

    // Take only first 8 slots
    return result.slice(0, 8);
  }, [pendingOffers, monitoredTransactions]);

  // Handlers
  const handleSlotClick = () => {
    setShowTypeModal(true);
  };

  const handleSelectSend = () => {
    setShowCreateModal(true);
  };

  const handleSelectReceive = () => {
    // TODO: Show receive address modal
    alert(
      "Receive functionality coming soon! Go to Bank view to generate addresses.",
    );
  };

  const handleSign = (offerId: string) => {
    console.log("[Exchange] Sign offer:", offerId);
    setSelectedOfferId(offerId);
    setShowSigningModal(true);
  };

  const handleSignatureCollected = (signature: SignatureSet) => {
    if (selectedOfferId) {
      console.log("[Exchange] Signature collected for:", selectedOfferId);
      addSignature(selectedOfferId, signature);
    }
  };

  const handleBroadcast = async (offerId: string) => {
    console.log("[Exchange] Broadcast offer:", offerId);

    if (!client) {
      console.error("[Exchange] No client available");
      return;
    }

    const offer = pendingOffers.find((o) => o.id === offerId);
    if (!offer) {
      console.error("[Exchange] Offer not found");
      return;
    }

    updateOfferStatus(offerId, "broadcasting");

    try {
      // Broadcast the transaction
      const txid = await broadcastTransaction(
        offer.unsignedPsbt,
        offer.signatures,
        client,
      );

      console.log("[Exchange] ✓ Broadcast successful:", txid);

      // Start monitoring the transaction
      startMonitoring({
        txid,
        direction: "outgoing",
        confirmations: 0,
        status: "mempool",
        firstSeen: new Date(),
        lastChecked: new Date(),
        amount: offer.amount,
        addresses: offer.inputs.map((utxo) => utxo.address),
        destination: offer.destination,
        fee: offer.fee,
      });
      console.log("[Exchange] Started monitoring transaction:", txid);

      // Create completed transaction record
      const completedTx: CompletedTransaction = {
        txid,
        completedAt: new Date(),
        amount: offer.amount,
        destination: offer.destination,
        fee: offer.fee,
        feeRate: offer.feeRate,
      };

      // Add to history
      addToHistory(completedTx);

      // Remove from pending offers
      removeOffer(offerId);

      // Show completion modal
      setCompletedTx(completedTx);
      setShowCompleteModal(true);
    } catch (error) {
      console.error("[Exchange] Broadcast failed:", error);
      updateOfferStatus(offerId, "pending");

      alert(
        `Broadcast failed: ${error instanceof Error ? error.message : "Unknown error"}`,
      );
    }
  };

  const handleCancel = (offerId: string) => {
    console.log("[Exchange] Cancel offer:", offerId);
    setOfferToCancel(offerId);
    setCancelDialogOpen(true);
  };

  const confirmCancel = () => {
    if (offerToCancel) {
      console.log("[Exchange] Confirming cancel:", offerToCancel);
      removeOffer(offerToCancel);
      setOfferToCancel(null);
    }
    setCancelDialogOpen(false);
  };

  const handleViewIncoming = (txid: string) => {
    const tx = monitoredTransactions.find((t) => t.txid === txid);
    if (!tx) return;

    // TODO: Show transaction details modal
    const explorerUrl =
      network === "mainnet"
        ? `https://mempool.space/tx/${txid}`
        : network === "testnet"
          ? `https://mempool.space/testnet/tx/${txid}`
          : null;

    if (explorerUrl) {
      window.open(explorerUrl, "_blank");
    } else {
      alert(`Transaction: ${txid}\nConfirmations: ${tx.confirmations}`);
    }
  };

  // No wallet loaded state
  if (!hasWallet) {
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
          <p
            style={{
              color: "var(--osrs-text-white)",
              marginBottom: "24px",
              fontSize: "14px",
            }}
          >
            Please import a wallet from the Bank view to use the Exchange.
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
        Grand Exchange (Collection Box)
      </h3>

      {/* 8 Collection Slots in 2x4 grid */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(2, 1fr)",
          gap: "16px",
          marginBottom: "24px",
        }}
      >
        {slots.map((slot, index) => (
          <CollectionSlot
            key={index}
            slotNumber={index + 1}
            slot={slot}
            onClickEmpty={handleSlotClick}
            onSign={handleSign}
            onBroadcast={handleBroadcast}
            onCancelOffer={handleCancel}
            onViewIncoming={handleViewIncoming}
          />
        ))}
      </div>

      {/* Instructions */}
      <div
        style={{
          padding: "16px",
          backgroundColor: "var(--osrs-brown-medium)",
          border: "2px solid var(--inv-slot-border)",
          borderRadius: "4px",
          marginBottom: "24px",
        }}
      >
        <h4
          style={{
            color: "var(--osrs-text-yellow)",
            marginBottom: "8px",
            fontSize: "14px",
          }}
        >
          How to use the Collection Box
        </h4>
        <ul
          style={{
            color: "var(--osrs-text-white)",
            fontSize: "12px",
            lineHeight: "1.6",
            paddingLeft: "20px",
          }}
        >
          <li>Click an empty slot to choose Send or Receive</li>
          <li>
            Outgoing transactions show signature progress and confirmations
          </li>
          <li>
            Incoming transactions appear automatically and show confirmations
          </li>
          <li>Transactions auto-remove after 10 confirmations</li>
          <li>Gold progress bar = 0-5 confirmations or partial signatures</li>
          <li>Green progress bar = 6-10 confirmations or ready to broadcast</li>
        </ul>
      </div>

      {/* Modals */}
      <TransactionTypeModal
        isOpen={showTypeModal}
        onClose={() => setShowTypeModal(false)}
        onSelectSend={handleSelectSend}
        onSelectReceive={handleSelectReceive}
      />

      <CreateOfferModal
        isOpen={showCreateModal}
        onClose={() => setShowCreateModal(false)}
      />

      <SigningModal
        isOpen={showSigningModal}
        onClose={() => {
          setShowSigningModal(false);
          setSelectedOfferId(null);
        }}
        offer={selectedOffer || null}
        onSignatureCollected={handleSignatureCollected}
      />

      {completedTx && (
        <OfferCompleteModal
          isOpen={showCompleteModal}
          onClose={() => {
            setShowCompleteModal(false);
            setCompletedTx(null);
          }}
          txid={completedTx.txid}
          amount={completedTx.amount}
          destination={completedTx.destination}
          fee={completedTx.fee}
          network={network}
        />
      )}

      <ConfirmDialog
        isOpen={cancelDialogOpen}
        onClose={() => setCancelDialogOpen(false)}
        onConfirm={confirmCancel}
        title="Cancel Offer"
        message="Are you sure you want to cancel this offer? This action cannot be undone."
      />
    </div>
  );
}
