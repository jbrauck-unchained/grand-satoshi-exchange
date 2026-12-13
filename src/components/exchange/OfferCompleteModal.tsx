/**
 * Shown when a sell offer is broadcast. Its slot then tracks the
 * transaction until it confirms.
 */

import { Modal } from "../ui/Modal";
import { Button } from "../ui/Button";
import { GoldAmount } from "../ui/Display/GoldAmount";
import type { Network } from "@caravan/bitcoin";
import { explorerTxUrl } from "@/lib/explorer";
import { useSettings } from "@/stores/settingsStore";

export interface OfferCompleteModalProps {
  isOpen: boolean;
  onClose: () => void;
  txid: string;
  amountSats: number;
  destination: string;
  feeSats: number;
  network: Network;
}

export function OfferCompleteModal({
  isOpen,
  onClose,
  txid,
  amountSats,
  destination,
  feeSats,
  network,
}: OfferCompleteModalProps) {
  const backend = useSettings((s) => s.backend);
  const explorerUrl = explorerTxUrl(network, txid, backend);

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="" size="sm">
      <div style={{ textAlign: "center", padding: "20px 0" }}>
        {/* Celebration Banner */}
        <div
          style={{
            fontSize: "24px",
            color: "var(--osrs-text-yellow)",
            fontWeight: "bold",
            marginBottom: "24px",
            animation: "celebrate 0.5s ease-in-out",
          }}
        >
          ✨ OFFER PLACED! ✨
        </div>

        {/* Transaction Summary */}
        <div
          style={{
            padding: "16px",
            backgroundColor: "var(--osrs-brown-dark)",
            borderRadius: "4px",
            marginBottom: "20px",
          }}
        >
          <div style={{ marginBottom: "12px" }}>
            <div
              style={{
                color: "var(--osrs-text-gray)",
                fontSize: "12px",
                marginBottom: "4px",
              }}
            >
              Sent
            </div>
            <GoldAmount sats={amountSats} showBtc size="large" />
          </div>

          <div style={{ marginBottom: "12px" }}>
            <div
              style={{
                color: "var(--osrs-text-gray)",
                fontSize: "12px",
                marginBottom: "4px",
              }}
            >
              To
            </div>
            <div
              style={{
                color: "var(--osrs-text-white)",
                fontSize: "11px",
                fontFamily: "monospace",
                wordBreak: "break-all",
              }}
            >
              {destination}
            </div>
          </div>

          <div style={{ marginBottom: "12px" }}>
            <div
              style={{
                color: "var(--osrs-text-gray)",
                fontSize: "12px",
                marginBottom: "4px",
              }}
            >
              Fee
            </div>
            <div style={{ color: "var(--osrs-text-white)", fontSize: "12px" }}>
              {feeSats.toLocaleString()} sats
            </div>
          </div>

          <div>
            <div
              style={{
                color: "var(--osrs-text-gray)",
                fontSize: "12px",
                marginBottom: "4px",
              }}
            >
              Transaction ID
            </div>
            <div
              style={{
                color: "var(--osrs-text-cyan)",
                fontSize: "10px",
                fontFamily: "monospace",
                wordBreak: "break-all",
              }}
            >
              {txid}
            </div>
          </div>
        </div>

        {explorerUrl && (
          <div style={{ marginBottom: "20px" }}>
            <a
              href={explorerUrl}
              target="_blank"
              rel="noopener noreferrer"
              style={{
                color: "var(--osrs-text-cyan)",
                fontSize: "14px",
                textDecoration: "underline",
              }}
            >
              View on Block Explorer →
            </a>
          </div>
        )}

        {/* Success Message */}
        <div
          style={{
            padding: "12px",
            backgroundColor: "var(--osrs-brown-medium)",
            borderRadius: "4px",
            marginBottom: "20px",
          }}
        >
          <p
            style={{
              color: "var(--osrs-text-white)",
              fontSize: "12px",
              lineHeight: "1.6",
            }}
          >
            Your transaction is in the mempool. Its slot glows yellow while it
            waits for a block and turns green once it confirms.
          </p>
        </div>

        {/* Close Button */}
        <Button variant="primary" onClick={onClose}>
          Back to the Exchange
        </Button>
      </div>
    </Modal>
  );
}
