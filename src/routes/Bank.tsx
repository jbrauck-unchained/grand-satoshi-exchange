/**
 * The bank: the wallet's coins as an OSRS inventory.
 */

import { useMemo, useState, type CSSProperties } from "react";
import { Button } from "../components/ui/Button";
import { GoldAmount, Tooltip } from "../components/ui/Display";
import { CoinInventory, outpoint } from "../components/ui/Grid";
import { ImportWalletModal } from "../components/modals/ImportWalletModal";
import { ReceiveModal } from "../components/modals/ReceiveModal";
import { CreateOfferModal } from "../components/exchange/CreateOfferModal";
import {
  FaucetButton,
  ScanStatus,
  TripwireBadge,
  useTripwire,
} from "../components/vault/Shrincsnet";
import { VaultDetails } from "../components/vault/VaultDetails";
import { VaultForgeModal } from "../components/vault/VaultForgeModal";
import { isP2mrConfig, vaultAddress, walletSummary } from "@/lib/p2mr/wallet";
import { reservedOutpoints } from "@/lib/activity";
import type { Utxo } from "@/lib/types";
import { useWalletSync } from "@/hooks/useWalletSync";
import { useExchange } from "@/stores/exchangeStore";
import { useSettings } from "@/stores/settingsStore";
import { balanceOf, useWallet } from "@/stores/walletStore";

const panel: CSSProperties = {
  marginBottom: "16px",
  padding: "16px",
  backgroundColor: "var(--osrs-brown-dark)",
  borderRadius: "4px",
  border: "2px solid var(--inv-slot-border)",
};

function timeAgo(ms: number) {
  const seconds = Math.round((Date.now() - ms) / 1000);
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes}m ago` : `${Math.round(minutes / 60)}h ago`;
}

export function Bank() {
  const config = useWallet((s) => s.config);
  const snapshot = useWallet((s) => s.snapshot);
  const offers = useExchange((s) => s.offers);
  const { isSyncing, error, refresh } = useWalletSync();

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [importOpen, setImportOpen] = useState(false);
  const [vaultOpen, setVaultOpen] = useState(false);
  const tripwire = useTripwire();
  const backend = useSettings((s) => s.backend);
  const [receiveOpen, setReceiveOpen] = useState(false);
  const [sendOpen, setSendOpen] = useState(false);

  const coins = snapshot?.utxos ?? [];
  const reserved = useMemo(() => reservedOutpoints(offers), [offers]);
  const balance = balanceOf(snapshot);
  const pending = coins
    .filter((u) => u.confirmations === 0)
    .reduce((s, u) => s + u.valueSats, 0);
  const selectedSats = coins
    .filter((u) => selected.has(outpoint(u)))
    .reduce((s, u) => s + u.valueSats, 0);

  const toggle = (coin: Utxo) => {
    const next = new Set(selected);
    const id = outpoint(coin);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  };

  if (!config) {
    return (
      <div style={{ padding: "20px" }}>
        <div style={{ ...panel, padding: "40px", textAlign: "center" }}>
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
            Import a Caravan wallet config (JSON), or forge a Stronghold of
            Security: a post-quantum vault on SHRINCSNET.
          </p>
          <div
            style={{ display: "flex", gap: "8px", justifyContent: "center" }}
          >
            <Button variant="primary" onClick={() => setImportOpen(true)}>
              Import Wallet
            </Button>
            <Button variant="secondary" onClick={() => setVaultOpen(true)}>
              Stronghold of Security
            </Button>
          </div>
        </div>
        <ImportWalletModal
          isOpen={importOpen}
          onClose={() => setImportOpen(false)}
        />
        <VaultForgeModal
          isOpen={vaultOpen}
          onClose={() => setVaultOpen(false)}
        />
      </div>
    );
  }

  return (
    <div style={{ padding: "20px" }}>
      <div
        style={{
          ...panel,
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: "12px",
          flexWrap: "wrap",
        }}
      >
        <div>
          <h3
            style={{
              color: "var(--osrs-text-yellow)",
              marginBottom: "4px",
              fontSize: "16px",
            }}
          >
            {config.name || "Unnamed Wallet"}
          </h3>
          <div style={{ color: "var(--osrs-text-orange)", fontSize: "12px" }}>
            {walletSummary(config)}
          </div>
        </div>
        <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
          <span style={{ color: "var(--osrs-text-gray)", fontSize: "11px" }}>
            {isSyncing
              ? "Syncing..."
              : snapshot
                ? `Synced ${timeAgo(snapshot.syncedAt)} · block ${snapshot.tipHeight.toLocaleString()}`
                : ""}
          </span>
          <Button onClick={refresh} disabled={isSyncing}>
            Refresh
          </Button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          style={{
            ...panel,
            border: "2px solid var(--osrs-text-red)",
            color: "var(--osrs-text-red)",
            fontSize: "12px",
          }}
        >
          Sync failed: {error}
        </div>
      )}

      <div style={panel}>
        <h3
          style={{
            color: "var(--osrs-text-yellow)",
            marginBottom: "8px",
            fontSize: "18px",
          }}
        >
          Total Balance
        </h3>
        <GoldAmount sats={balance} showBtc size="large" />
        {pending > 0 && (
          <div
            style={{
              color: "var(--osrs-text-orange)",
              fontSize: "12px",
              marginTop: "6px",
            }}
          >
            {pending.toLocaleString()} sats still unconfirmed
          </div>
        )}
        {selected.size > 0 && (
          <div
            style={{
              marginTop: "12px",
              paddingTop: "12px",
              borderTop: "1px solid var(--inv-slot-border)",
            }}
          >
            <div
              style={{
                color: "var(--osrs-text-orange)",
                fontSize: "14px",
                marginBottom: "4px",
              }}
            >
              Selected: {selected.size} coin{selected.size === 1 ? "" : "s"}
            </div>
            <GoldAmount sats={selectedSats} showBtc />
          </div>
        )}
      </div>

      {isP2mrConfig(config) && (
        <div style={panel}>
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: "8px",
              flexWrap: "wrap",
              marginBottom: "10px",
            }}
          >
            <h3 style={{ color: "var(--osrs-text-yellow)", fontSize: "14px" }}>
              Stronghold of Security · SHRINCSNET
            </h3>
            <TripwireBadge />
          </div>
          {backend === "shrincsnet" && (
            <div style={{ marginBottom: "10px" }}>
              <ScanStatus />
            </div>
          )}
          <div style={{ marginBottom: "10px" }}>
            <Button variant="secondary" onClick={() => setVaultOpen(true)}>
              Forge a new stronghold
            </Button>
          </div>
          <div style={{ marginBottom: "10px", maxWidth: "260px" }}>
            <FaucetButton
              address={vaultAddress(config)}
              onClaimed={() => refresh()}
            />
          </div>
          <details>
            <summary
              style={{
                color: "var(--osrs-text-yellow)",
                fontSize: "12px",
                cursor: "pointer",
              }}
            >
              Script tree
            </summary>
            <div style={{ marginTop: "8px" }}>
              <VaultDetails config={config} tripped={tripwire.data?.tripped} />
            </div>
          </details>
        </div>
      )}

      <CoinInventory
        title="Bank"
        coins={coins}
        selected={selected}
        reserved={reserved}
        onToggle={toggle}
      />

      <div
        style={{
          display: "flex",
          gap: "12px",
          marginTop: "16px",
          justifyContent: "center",
          flexWrap: "wrap",
        }}
      >
        <Tooltip content="Send the selected coins, or pick none to let the exchange choose">
          <Button
            variant="primary"
            disabled={coins.length === 0}
            onClick={() => setSendOpen(true)}
          >
            {selected.size > 0 ? `Send (${selected.size} selected)` : "Send"}
          </Button>
        </Tooltip>
        <Tooltip content="Show your next receiving address">
          <Button variant="secondary" onClick={() => setReceiveOpen(true)}>
            Receive
          </Button>
        </Tooltip>
      </div>

      {coins.length === 0 && snapshot && !isSyncing && (
        <div style={{ ...panel, marginTop: "24px", textAlign: "center" }}>
          <p style={{ color: "var(--osrs-text-white)", fontSize: "14px" }}>
            Your bank is empty. Use Receive to get an address and send some
            coins in.
          </p>
        </div>
      )}

      <VaultForgeModal isOpen={vaultOpen} onClose={() => setVaultOpen(false)} />
      <ReceiveModal
        isOpen={receiveOpen}
        onClose={() => setReceiveOpen(false)}
      />
      <CreateOfferModal
        isOpen={sendOpen}
        onClose={() => {
          setSendOpen(false);
          setSelected(new Set());
        }}
        preSelected={selected}
      />
    </div>
  );
}
