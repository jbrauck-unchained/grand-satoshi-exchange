import type { CSSProperties } from "react";
import type { Network } from "@caravan/bitcoin";
import { explorerTxUrl } from "@/lib/explorer";
import { useSettings } from "@/stores/settingsStore";
import type { WalletTx } from "@/lib/types";
import { Modal } from "../ui/Modal";
import { Button } from "../ui/Button";
import { GoldAmount } from "../ui/Display/GoldAmount";

const label: CSSProperties = {
  color: "var(--osrs-text-gray)",
  fontSize: "12px",
  marginBottom: "4px",
};
const mono: CSSProperties = {
  color: "var(--osrs-text-white)",
  fontSize: "11px",
  fontFamily: "monospace",
  wordBreak: "break-all",
};

const DIRECTION = {
  incoming: "Received",
  outgoing: "Sent",
  self: "Moved between your addresses",
};

export function TxDetailsModal({
  tx,
  network,
  onClose,
}: {
  tx: WalletTx | null;
  network: Network;
  onClose: () => void;
}) {
  const backend = useSettings((s) => s.backend);
  if (!tx) return null;
  const url = explorerTxUrl(network, tx.txid, backend);
  return (
    <Modal isOpen onClose={onClose} title="Offer details" size="md">
      <div style={{ display: "grid", gap: "12px" }}>
        <div>
          <div style={label}>{DIRECTION[tx.direction]}</div>
          <GoldAmount sats={tx.amountSats} showBtc size="large" />
        </div>
        {tx.counterparty && (
          <div>
            <div style={label}>To</div>
            <div style={mono}>{tx.counterparty}</div>
          </div>
        )}
        {tx.feeSats !== null && (
          <div>
            <div style={label}>Fee</div>
            <div style={mono}>{tx.feeSats.toLocaleString()} sats</div>
          </div>
        )}
        <div>
          <div style={label}>Confirmations</div>
          <div style={mono}>
            {tx.confirmations === 0
              ? "None yet (in the mempool)"
              : `${tx.confirmations} (block ${tx.blockHeight})`}
          </div>
        </div>
        <div>
          <div style={label}>Transaction ID</div>
          <div style={mono}>{tx.txid}</div>
        </div>
        <div
          style={{ display: "flex", gap: "8px", justifyContent: "flex-end" }}
        >
          {url && (
            <Button
              variant="secondary"
              onClick={() => window.open(url, "_blank", "noopener")}
            >
              Block explorer
            </Button>
          )}
          <Button variant="primary" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    </Modal>
  );
}
