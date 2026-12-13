/**
 * Show the next unused receiving address with a scannable QR code.
 */

import { useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { Modal } from "../ui/Modal";
import { Button } from "../ui/Button";
import { RECEIVE } from "@/lib/derivation";
import { isP2mrConfig, vaultAddress } from "@/lib/p2mr/wallet";
import { useSnapshot, useWalletConfig } from "@/stores/walletStore";
import styles from "./ReceiveModal.module.css";

interface ReceiveModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function ReceiveModal({ isOpen, onClose }: ReceiveModalProps) {
  const snapshot = useSnapshot();
  const config = useWalletConfig();
  // A P2MR vault has a single address, used or not.
  const vault = isP2mrConfig(config) ? vaultAddress(config) : null;
  const [copied, setCopied] = useState(false);
  // Which unused address to show; "Next address" steps through them.
  const [skip, setSkip] = useState(0);

  useEffect(() => {
    if (isOpen) setSkip(0);
  }, [isOpen]);

  const receiving = (snapshot?.addresses ?? []).filter(
    (a) => a.branch === RECEIVE,
  );
  const unused = receiving.filter((a) => !a.used);
  const shown = vault
    ? { address: vault, index: 0 }
    : unused[Math.min(skip, unused.length - 1)];

  const handleCopy = async () => {
    if (!shown) return;
    try {
      await navigator.clipboard.writeText(shown.address);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard access can be refused; the address is still selectable.
    }
  };

  if (!shown) {
    return (
      <Modal
        isOpen={isOpen}
        onClose={onClose}
        title="Buy offer (receive)"
        size="md"
      >
        <div className={styles.content}>
          <div className={styles.error}>
            {snapshot
              ? "No unused addresses found."
              : "Waiting for the first sync to find your next address..."}
          </div>
          <div className={styles.actions}>
            <Button onClick={onClose} variant="primary">
              Close
            </Button>
          </div>
        </div>
      </Modal>
    );
  }

  const usedCount = receiving.length - unused.length;

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Buy offer (receive)"
      size="md"
    >
      <div className={styles.content}>
        <div className={styles.qrSection}>
          <div className={styles.qrContainer}>
            <QRCodeSVG
              value={`bitcoin:${shown.address}`}
              size={200}
              marginSize={2}
              className={styles.qrCanvas}
            />
          </div>
          <div className={styles.qrLabel}>Scan with a Bitcoin wallet</div>
        </div>

        <div className={styles.addressSection}>
          <label className={styles.label}>Receiving address:</label>
          <div className={styles.addressBox}>
            <code className={styles.address}>{shown.address}</code>
            <Button
              onClick={handleCopy}
              variant="secondary"
              className={styles.copyButton}
            >
              {copied ? "✓ Copied!" : "Copy"}
            </Button>
          </div>
        </div>

        {vault ? (
          <div className={styles.info}>
            A Stronghold of Security has one address: its SHRINCS and P-521 keys
            can&apos;t be derived from an xpub, so every payment lands here.
          </div>
        ) : (
          <>
            <div className={styles.details}>
              <div className={styles.detailRow}>
                <span className={styles.detailLabel}>Address:</span>
                <span className={styles.detailValue}>
                  Receive #{shown.index}
                </span>
              </div>
            </div>

            <div className={styles.stats}>
              <div className={styles.statItem}>
                <span className={styles.statValue}>{usedCount}</span>
                <span className={styles.statLabel}>Used</span>
              </div>
              <div className={styles.statItem}>
                <span className={styles.statValue}>{unused.length}</span>
                <span className={styles.statLabel}>Unused (gap window)</span>
              </div>
            </div>
          </>
        )}

        <div className={styles.info}>
          💡 Payments to this address show up on the Exchange as a buy offer:
          yellow while in the mempool, green once confirmed.
        </div>

        <div className={styles.actions}>
          {!vault && (
            <Button
              onClick={() => setSkip((s) => s + 1)}
              variant="secondary"
              disabled={skip >= unused.length - 1}
            >
              Next address
            </Button>
          )}
          <Button onClick={onClose} variant="primary">
            Done
          </Button>
        </div>
      </div>
    </Modal>
  );
}
