/**
 * Network, chain backend, node connection, confirmation target and wallet.
 */

import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { Network } from "@caravan/bitcoin";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "../components/ui/Button";
import { ConfirmDialog } from "../components/ui/Modal";
import {
  branchDescriptors,
  importWalletIntoNode,
  rpc,
  type NodeConfig,
} from "@/lib/chain";
import { walletDescriptors } from "@/lib/derivation";
import { isP2mrConfig, vaultAddress } from "@/lib/p2mr/wallet";
import { useExchange } from "@/stores/exchangeStore";
import {
  BACKEND_NAMES,
  CONFIRMATION_TARGETS,
  NETWORK_NAMES,
  backendProblem,
  isShrincsnet,
  useSettings,
  type Backend,
} from "@/stores/settingsStore";
import { useWallet } from "@/stores/walletStore";

const section: CSSProperties = {
  padding: "16px",
  backgroundColor: "var(--osrs-brown-dark)",
  border: "2px solid var(--inv-slot-border)",
  borderRadius: "4px",
  marginBottom: "16px",
};
const heading: CSSProperties = {
  color: "var(--osrs-text-yellow)",
  fontSize: "14px",
  marginBottom: "8px",
};
const hint: CSSProperties = {
  color: "var(--osrs-text-gray)",
  fontSize: "11px",
  lineHeight: 1.5,
  marginTop: "8px",
};
const input: CSSProperties = {
  width: "100%",
  padding: "6px 8px",
  fontSize: "12px",
  backgroundColor: "var(--osrs-brown-medium)",
  color: "var(--osrs-text-white)",
  border: "2px solid var(--inv-slot-border)",
  borderRadius: "4px",
  fontFamily: "inherit",
};

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label style={{ display: "block", marginBottom: "12px" }}>
      <span
        style={{
          display: "block",
          color: "var(--osrs-text-orange)",
          fontSize: "12px",
          marginBottom: "4px",
        }}
      >
        {label}
      </span>
      {children}
    </label>
  );
}

function Choices<T extends string | number>({
  options,
  value,
  onChange,
  name,
}: {
  options: readonly T[];
  value: T;
  onChange: (v: T) => void;
  name: (v: T) => string;
}) {
  return (
    <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
      {options.map((o) => (
        <Button
          key={o}
          variant={o === value ? "primary" : "secondary"}
          onClick={() => onChange(o)}
        >
          {name(o)}
        </Button>
      ))}
    </div>
  );
}

/** Bitcoin Core's names for each network, from getblockchaininfo. */
const CORE_CHAINS: Record<Network, string[]> = {
  [Network.MAINNET]: ["main"],
  [Network.TESTNET]: ["test", "testnet4"],
  [Network.SIGNET]: ["signet"],
  [Network.REGTEST]: ["regtest"],
};

type Status = { ok: boolean; text: string } | null;

function NodeSettings() {
  const network = useSettings((s) => s.network);
  const saved = useSettings((s) => s.node);
  const setNode = useSettings((s) => s.setNode);
  const config = useWallet((s) => s.config);
  const queryClient = useQueryClient();

  const [draft, setDraft] = useState<NodeConfig>(saved);
  const [status, setStatus] = useState<Status>(null);
  const [busy, setBusy] = useState(false);
  const [rescan, setRescan] = useState(network !== Network.MAINNET);

  useEffect(() => setDraft(saved), [saved]);
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const update = (patch: Partial<NodeConfig>) =>
    setDraft((d) => ({ ...d, ...patch }));

  const run = async (task: () => Promise<string>) => {
    setBusy(true);
    setStatus(null);
    try {
      setStatus({ ok: true, text: await task() });
    } catch (error) {
      setStatus({
        ok: false,
        text: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setBusy(false);
    }
  };

  const test = () =>
    run(async () => {
      const info = await rpc<{ chain: string; blocks: number }>(
        draft,
        "getblockchaininfo",
      );
      if (!CORE_CHAINS[network].includes(info.chain)) {
        throw new Error(
          `The node is on "${info.chain}", but Settings are on ${NETWORK_NAMES[network]}.`,
        );
      }
      const wallets = await rpc<string[]>(draft, "listwallets");
      const loaded = wallets.includes(draft.walletName)
        ? `Wallet "${draft.walletName}" is loaded.`
        : `Wallet "${draft.walletName}" isn't loaded yet; use Import below.`;
      return `Connected: ${info.chain} at block ${info.blocks.toLocaleString()}. ${loaded}`;
    });

  const importWallet = () =>
    run(async () => {
      if (!config) throw new Error("Import a wallet in the Bank first.");
      const descriptors = isP2mrConfig(config)
        ? [{ desc: `addr(${vaultAddress(config)})`, internal: false }]
        : branchDescriptors(walletDescriptors(config));
      await importWalletIntoNode(draft, descriptors, { rescan });
      setNode(draft);
      await queryClient.invalidateQueries({ queryKey: ["wallet-sync"] });
      return `Imported into "${draft.walletName}". ${
        rescan ? "The node rescanned for past transactions." : ""
      }`;
    });

  return (
    <div style={section}>
      <h4 style={heading}>Node connection</h4>
      <Field label="RPC URL">
        <input
          style={input}
          value={draft.url}
          onChange={(e) => update({ url: e.target.value.trim() })}
          placeholder="/bitcoind"
        />
      </Field>
      <Field label="RPC username">
        <input
          style={input}
          value={draft.username}
          onChange={(e) => update({ username: e.target.value })}
          autoComplete="username"
        />
      </Field>
      <Field label="RPC password">
        <input
          style={input}
          type="password"
          value={draft.password}
          onChange={(e) => update({ password: e.target.value })}
          autoComplete="current-password"
        />
      </Field>
      <Field label="Watch-only wallet name">
        <input
          style={input}
          value={draft.walletName}
          onChange={(e) => update({ walletName: e.target.value.trim() })}
        />
      </Field>

      <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
        <Button onClick={() => setNode(draft)} disabled={!dirty || busy}>
          Save
        </Button>
        <Button variant="secondary" onClick={test} disabled={busy}>
          Test connection
        </Button>
        <Button
          variant="secondary"
          onClick={importWallet}
          disabled={busy || !config}
        >
          Import wallet into node
        </Button>
      </div>
      <label
        style={{
          display: "flex",
          gap: "6px",
          alignItems: "center",
          color: "var(--osrs-text-white)",
          fontSize: "12px",
          marginTop: "10px",
        }}
      >
        <input
          type="checkbox"
          checked={rescan}
          onChange={(e) => setRescan(e.target.checked)}
        />
        Rescan the chain for past transactions (slow on mainnet)
      </label>

      {status && (
        <p
          role="status"
          style={{
            ...hint,
            color: status.ok
              ? "var(--osrs-text-green)"
              : "var(--osrs-text-red)",
            fontSize: "12px",
          }}
        >
          {status.text}
        </p>
      )}
      <p style={hint}>
        The app reads your wallet through a watch-only descriptor wallet on the
        node; &quot;Import wallet into node&quot; creates it. The default URL{" "}
        <code>/bitcoind</code> goes through the dev server, which forwards to{" "}
        <code>GSE_BITCOIND_URL</code> (default http://127.0.0.1:18443) and
        avoids CORS errors.
      </p>
    </div>
  );
}

export function Settings() {
  const network = useSettings((s) => s.network);
  const backend = useSettings((s) => s.backend);
  const target = useSettings((s) => s.confirmationTarget);
  const { setNetwork, setBackend, setConfirmationTarget } =
    useSettings.getState();
  const config = useWallet((s) => s.config);
  const [clearOpen, setClearOpen] = useState(false);

  const problem = backendProblem(network, backend);

  const exportConfig = () => {
    if (!config) return;
    const blob = new Blob([JSON.stringify(config, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${config.name || "wallet"}-config.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div style={{ padding: "20px" }}>
      <h3
        style={{
          color: "var(--osrs-text-yellow)",
          marginBottom: "16px",
          textAlign: "center",
        }}
      >
        Settings
      </h3>

      <div style={section}>
        <h4 style={heading}>Network</h4>
        <Choices
          options={[
            Network.MAINNET,
            Network.TESTNET,
            Network.SIGNET,
            Network.REGTEST,
          ]}
          value={network}
          onChange={(n) => {
            setNetwork(n);
            if (n === Network.REGTEST) setBackend("node");
            if (n !== Network.SIGNET && backend === "shrincsnet") {
              setBackend("mempool");
            }
          }}
          name={(n) => NETWORK_NAMES[n]}
        />
        <div style={{ marginTop: "10px" }}>
          <Button
            variant={isShrincsnet(network, backend) ? "primary" : "secondary"}
            onClick={() => {
              setNetwork(Network.SIGNET);
              setBackend("shrincsnet");
            }}
          >
            SHRINCSNET (post-quantum signet)
          </Button>
          <p style={hint}>
            A public signet running the P2MR + SHRINCS/P-521 prototype soft
            fork. Its coins are worthless; the rules may still change.
          </p>
        </div>
        {config && config.network !== network && (
          <p style={{ ...hint, color: "var(--osrs-text-orange)" }}>
            The loaded wallet is on {config.network}. Switch back, or clear the
            wallet below.
          </p>
        )}
      </div>

      <div style={section}>
        <h4 style={heading}>Chain data from</h4>
        <Choices<Backend>
          options={
            network === Network.SIGNET
              ? ["mempool", "shrincsnet", "node"]
              : ["mempool", "blockstream", "node"]
          }
          value={backend}
          onChange={setBackend}
          name={(b) => BACKEND_NAMES[b]}
        />
        {problem && (
          <p style={{ ...hint, color: "var(--osrs-text-orange)" }}>{problem}</p>
        )}
        {backend !== "node" && (
          <p style={hint}>
            Public explorers learn which addresses are yours. Use your own node
            for privacy.
          </p>
        )}
      </div>

      {backend === "node" && <NodeSettings />}

      <div style={section}>
        <h4 style={heading}>Offer completes after</h4>
        <Choices
          options={CONFIRMATION_TARGETS}
          value={target as (typeof CONFIRMATION_TARGETS)[number]}
          onChange={setConfirmationTarget}
          name={(n) => `${n} confirmation${n === 1 ? "" : "s"}`}
        />
        <p style={hint}>
          Slots stay orange until a transaction has this many confirmations,
          then turn green.
        </p>
      </div>

      <div style={section}>
        <h4 style={heading}>Wallet</h4>
        {config ? (
          <>
            <p
              style={{
                color: "var(--osrs-text-white)",
                fontSize: "12px",
                marginBottom: "12px",
              }}
            >
              Loaded: <strong>{config.name || "Unnamed Wallet"}</strong>
            </p>
            <div style={{ display: "flex", gap: "8px" }}>
              <Button onClick={exportConfig}>Export config</Button>
              <Button variant="danger" onClick={() => setClearOpen(true)}>
                Clear wallet
              </Button>
            </div>
          </>
        ) : (
          <p style={{ color: "var(--osrs-text-gray)", fontSize: "12px" }}>
            No wallet loaded. Import one from the Bank.
          </p>
        )}
      </div>

      <div style={{ ...section, textAlign: "center" }}>
        <p style={{ color: "var(--osrs-text-white)", fontSize: "12px" }}>
          Grand Satoshi Exchange
        </p>
        <p style={{ ...hint, marginTop: "4px" }}>
          A multisig wallet built on Caravan
        </p>
      </div>

      <ConfirmDialog
        isOpen={clearOpen}
        onClose={() => setClearOpen(false)}
        onConfirm={() => {
          useWallet.getState().clearWallet();
          useExchange.getState().reset();
          setClearOpen(false);
        }}
        title="Clear wallet"
        message="Clear this wallet and its open offers from the app? Your coins stay on-chain, and you can import the config again later."
        confirmVariant="danger"
      />
    </div>
  );
}
