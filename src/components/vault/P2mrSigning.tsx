/**
 * Collect signatures for a P2MR offer by handing its PSBT to signers that
 * understand the `p2mr` PSBT fields (the Ledger prototype's client, BDK),
 * then reading back the signed copies.
 */

import { useState, type CSSProperties } from "react";
import { Button } from "../ui/Button";
import { GoldAmount } from "../ui/Display/GoldAmount";
import type { Offer } from "@/lib/activity";
import { LEAF_VERSION_PQC, requiredSignatures } from "@/lib/p2mr/policy";
import { collectSignatures, countLeafSignatures } from "@/lib/p2mr/psbt";
import {
  describeLeaf,
  leafKeyName,
  policyOf,
  type P2mrWalletConfig,
} from "@/lib/p2mr/wallet";
import { useExchange } from "@/stores/exchangeStore";
import { DeviceSignPanel } from "./Device";

const box: CSSProperties = {
  padding: "12px",
  backgroundColor: "var(--osrs-brown-dark)",
  borderRadius: "4px",
  marginBottom: "12px",
};
const caption: CSSProperties = {
  color: "var(--osrs-text-gray)",
  fontSize: "11px",
};

/** A file is either a binary PSBT (magic "psbt\xff") or base64/hex text. */
async function readPsbtFile(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const magic = [0x70, 0x73, 0x62, 0x74, 0xff];
  if (magic.every((b, i) => bytes[i] === b)) {
    return Buffer.from(bytes).toString("base64");
  }
  return new TextDecoder().decode(bytes).trim();
}

export function P2mrSigningPanel({
  offer,
  config,
  onClose,
}: {
  offer: Offer;
  config: P2mrWalletConfig;
  onClose: () => void;
}) {
  const policy = policyOf(config);
  const leafIndex = offer.p2mr?.leafIndex ?? 0;
  const leaf = policy.leaves[leafIndex];
  const needed = requiredSignatures(leaf.leaf);
  const [pasted, setPasted] = useState("");
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(
    null,
  );
  const [copied, setCopied] = useState(false);

  const signedCopies = Object.values(offer.signed);
  const perInput = collectSignatures(offer.unsignedPsbt, signedCopies);
  const signedKeys = new Set(
    leaf.scriptKeys
      .map((k, i) => ({ k, i }))
      .filter(({ k }) =>
        perInput.every((sigs) =>
          sigs.some(
            (s) => s.scriptKey.equals(k) && s.leafHash.equals(leaf.leafHash),
          ),
        ),
      )
      .map(({ i }) => i),
  );

  const addSigned = (text: string) => {
    try {
      const before = countLeafSignatures(leaf, perInput);
      const after = countLeafSignatures(
        leaf,
        collectSignatures(offer.unsignedPsbt, [...signedCopies, text]),
      );
      if (after <= before) {
        setMessage({
          ok: false,
          text: "That PSBT has no new signatures for this offer's leaf.",
        });
        return;
      }
      useExchange.getState().addP2mrSignatures(offer.id, text, after);
      setPasted("");
      setMessage({
        ok: true,
        text: `Added: ${after} of ${needed} signature${needed === 1 ? "" : "s"}.`,
      });
    } catch (error) {
      setMessage({
        ok: false,
        text: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const download = () => {
    const blob = new Blob([Buffer.from(offer.unsignedPsbt, "base64")], {
      type: "application/octet-stream",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `gse-offer-${offer.id.slice(0, 8)}.psbt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div>
      <div style={box}>
        <div style={{ marginBottom: "8px" }}>
          <div style={caption}>Sending</div>
          <GoldAmount sats={offer.amountSats} showBtc />
        </div>
        <div style={caption}>
          Through leaf {leafIndex + 1}:{" "}
          {leaf.leafVersion === LEAF_VERSION_PQC ? "post-quantum" : "classical"}{" "}
          · {describeLeaf(leaf)}
        </div>
      </div>

      <div style={box}>
        <div
          style={{
            color: "var(--osrs-text-yellow)",
            fontSize: "13px",
            marginBottom: "8px",
          }}
        >
          Signatures: {Math.min(signedKeys.size, needed)} of {needed}
        </div>
        {leaf.leaf.keys.map((key, i) => (
          <div
            key={i}
            style={{
              display: "flex",
              justifyContent: "space-between",
              fontSize: "12px",
              color: "var(--osrs-text-white)",
              marginBottom: "2px",
            }}
          >
            <span>{leafKeyName(config, key)}</span>
            <span
              style={{
                color: signedKeys.has(i)
                  ? "var(--osrs-text-green)"
                  : "var(--osrs-text-gray)",
              }}
            >
              {signedKeys.has(i) ? "signed" : "waiting"}
            </span>
          </div>
        ))}
      </div>

      <div style={box}>
        <div
          style={{
            color: "var(--osrs-text-yellow)",
            fontSize: "13px",
            marginBottom: "6px",
          }}
        >
          Sign with a device
        </div>
        <p style={{ ...caption, marginBottom: "8px", lineHeight: 1.5 }}>
          SHRINCSNET&apos;s P2MR Ledger app, in the emulator. The first time, it
          asks you to approve the stronghold; then it shows the spend for you to
          sign. A stateless SHRINCS signature takes the device a while.
        </p>
        <DeviceSignPanel offer={offer} config={config} />
      </div>

      <div style={box}>
        <div
          style={{
            color: "var(--osrs-text-yellow)",
            fontSize: "13px",
            marginBottom: "6px",
          }}
        >
          1. Hand the PSBT to a signer
        </div>
        <p style={{ ...caption, marginBottom: "8px", lineHeight: 1.5 }}>
          It carries only this leaf&apos;s script, so a signer signs just this
          spend path. The fields follow the Ledger P2MR prototype and
          shrincsnet&apos;s BDK.
        </p>
        <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
          <Button
            variant="secondary"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(offer.unsignedPsbt);
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              } catch {
                // Clipboard refused; downloading still works.
              }
            }}
          >
            {copied ? "Copied" : "Copy PSBT (base64)"}
          </Button>
          <Button variant="secondary" onClick={download}>
            Download .psbt
          </Button>
        </div>
      </div>

      <div style={box}>
        <div
          style={{
            color: "var(--osrs-text-yellow)",
            fontSize: "13px",
            marginBottom: "6px",
          }}
        >
          2. Bring back the signed PSBT
        </div>
        <textarea
          spellCheck={false}
          value={pasted}
          onChange={(e) => setPasted(e.target.value)}
          placeholder="Paste a signed PSBT (base64 or hex)"
          style={{
            width: "100%",
            minHeight: "70px",
            padding: "6px 8px",
            fontSize: "11px",
            fontFamily: "monospace",
            backgroundColor: "var(--osrs-brown-medium)",
            color: "var(--osrs-text-white)",
            border: "2px solid var(--inv-slot-border)",
            borderRadius: "4px",
          }}
        />
        <div
          style={{
            display: "flex",
            gap: "8px",
            marginTop: "6px",
            flexWrap: "wrap",
          }}
        >
          <Button
            variant="primary"
            disabled={!pasted.trim()}
            onClick={() => addSigned(pasted.trim())}
          >
            Add signatures
          </Button>
          <label
            style={{
              display: "inline-flex",
              alignItems: "center",
              fontSize: "11px",
              color: "var(--osrs-text-cyan)",
              cursor: "pointer",
            }}
          >
            <input
              type="file"
              accept=".psbt,.txt,application/octet-stream,text/plain"
              style={{ display: "none" }}
              onChange={async (e) => {
                const file = e.target.files?.[0];
                if (file) addSigned(await readPsbtFile(file));
                e.target.value = "";
              }}
            />
            or upload a .psbt file
          </label>
        </div>
        {message && (
          <p
            role="status"
            style={{
              marginTop: "6px",
              fontSize: "11px",
              color: message.ok
                ? "var(--osrs-text-green)"
                : "var(--osrs-text-red)",
            }}
          >
            {message.text}
          </p>
        )}
      </div>

      <div style={{ display: "flex", justifyContent: "flex-end" }}>
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      </div>
    </div>
  );
}
