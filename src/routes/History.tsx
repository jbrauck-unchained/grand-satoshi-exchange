/**
 * Every transaction that touched the wallet, newest first.
 */

import type { CSSProperties } from "react";
import { GoldAmount } from "../components/ui/Display/GoldAmount";
import { explorerTxUrl } from "@/lib/explorer";
import type { WalletTx } from "@/lib/types";
import { useSettings } from "@/stores/settingsStore";
import { useSnapshot } from "@/stores/walletStore";

const card: CSSProperties = {
  padding: "14px 16px",
  backgroundColor: "var(--osrs-brown-dark)",
  border: "2px solid var(--inv-slot-border)",
  borderRadius: "4px",
};

const LABEL: Record<WalletTx["direction"], { text: string; color: string }> = {
  incoming: { text: "Bought", color: "var(--osrs-text-green)" },
  outgoing: { text: "Sold", color: "var(--osrs-text-orange)" },
  self: { text: "Moved", color: "var(--osrs-text-cyan)" },
};

function when(tx: WalletTx) {
  if (tx.confirmations === 0) return "In the mempool";
  const date = tx.blockTime
    ? new Date(tx.blockTime * 1000).toLocaleString()
    : `Block ${tx.blockHeight}`;
  return `${date} · ${tx.confirmations.toLocaleString()} conf`;
}

export function History() {
  const snapshot = useSnapshot();
  const network = useSettings((s) => s.network);
  const backend = useSettings((s) => s.backend);
  const transactions = snapshot?.transactions ?? [];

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
        Trade History
      </h3>

      {transactions.length === 0 ? (
        <div style={{ ...card, padding: "40px 24px", textAlign: "center" }}>
          <p style={{ color: "var(--osrs-text-gray)", fontSize: "14px" }}>
            {snapshot ? "No trades yet" : "Waiting for the first sync..."}
          </p>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
          {transactions.map((tx) => {
            const url = explorerTxUrl(network, tx.txid, backend);
            const { text, color } = LABEL[tx.direction];
            return (
              <div key={tx.txid} style={card}>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "baseline",
                    gap: "12px",
                    flexWrap: "wrap",
                    marginBottom: "6px",
                  }}
                >
                  <span style={{ color, fontSize: "13px" }}>{text}</span>
                  <span
                    style={{
                      color:
                        tx.confirmations === 0
                          ? "var(--osrs-text-orange)"
                          : "var(--osrs-text-gray)",
                      fontSize: "11px",
                    }}
                  >
                    {when(tx)}
                  </span>
                </div>
                <GoldAmount sats={tx.amountSats} showBtc />
                {tx.counterparty && (
                  <div
                    style={{
                      color: "var(--osrs-text-white)",
                      fontSize: "11px",
                      fontFamily: "monospace",
                      wordBreak: "break-all",
                      marginTop: "6px",
                    }}
                  >
                    → {tx.counterparty}
                  </div>
                )}
                {tx.feeSats !== null && (
                  <div
                    style={{
                      color: "var(--osrs-text-gray)",
                      fontSize: "11px",
                      marginTop: "4px",
                    }}
                  >
                    Fee {tx.feeSats.toLocaleString()} sats
                  </div>
                )}
                <div style={{ marginTop: "6px" }}>
                  {url ? (
                    <a
                      href={url}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{
                        color: "var(--osrs-text-cyan)",
                        fontSize: "10px",
                        fontFamily: "monospace",
                        wordBreak: "break-all",
                      }}
                    >
                      {tx.txid}
                    </a>
                  ) : (
                    <span
                      style={{
                        color: "var(--osrs-text-gray)",
                        fontSize: "10px",
                        fontFamily: "monospace",
                        wordBreak: "break-all",
                      }}
                    >
                      {tx.txid}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
