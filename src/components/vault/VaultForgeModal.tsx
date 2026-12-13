/**
 * Import or forge a P2MR vault for SHRINCSNET.
 *
 * A vault is a tree of leaves; each leaf is a way to spend: k of n
 * cosigners' keys, either post-quantum (SHRINCS, optionally hybrid with
 * P-521 and secp256k1) or classical (P-521, optionally with secp256k1).
 */

import { useMemo, useState, type CSSProperties } from "react";
import { Network } from "@caravan/bitcoin";
import { Modal } from "../ui/Modal";
import { Button } from "../ui/Button";
import { VaultDetails } from "./VaultDetails";
import { DeviceKeysButton } from "./Device";
import {
  MrPolicy,
  PUBKEY_SIZES,
  SCHEME_P521,
  SCHEME_SECP256K1,
  SCHEME_SHRINCS,
  parseDescriptor,
  parseKeyInfo,
} from "@/lib/p2mr/policy";
import {
  isP2mrConfig,
  policyOf,
  type P2mrWalletConfig,
} from "@/lib/p2mr/wallet";
import { useExchange } from "@/stores/exchangeStore";
import { useSettings } from "@/stores/settingsStore";
import { useWallet } from "@/stores/walletStore";
import { SHRINCSNET } from "@/lib/shrincsnet";
import { RECENT_BLOCKS } from "@/lib/blockScan";

const input: CSSProperties = {
  width: "100%",
  padding: "6px 8px",
  fontSize: "11px",
  backgroundColor: "var(--osrs-brown-medium)",
  color: "var(--osrs-text-white)",
  border: "2px solid var(--inv-slot-border)",
  borderRadius: "4px",
  fontFamily: "monospace",
};
const label: CSSProperties = {
  display: "block",
  color: "var(--osrs-text-orange)",
  fontSize: "11px",
  marginBottom: "3px",
};
const section: CSSProperties = {
  padding: "10px",
  backgroundColor: "var(--osrs-brown-dark)",
  border: "2px solid var(--inv-slot-border)",
  borderRadius: "4px",
  marginBottom: "10px",
};

type KeyField = "shrincs" | "p521" | "secp";
const FIELD_SCHEME: Record<KeyField, number> = {
  shrincs: SCHEME_SHRINCS,
  p521: SCHEME_P521,
  secp: SCHEME_SECP256K1,
};
const FIELD_NAMES: Record<KeyField, string> = {
  shrincs: "SHRINCS key (96 hex)",
  p521: "P-521 key (132 hex)",
  secp: "secp256k1 key (64 hex, optional)",
};

interface Cosigner {
  label: string;
  shrincs: string;
  p521: string;
  secp: string;
}

type LeafKind = "pqc" | "pqc+p521" | "pqc+p521+secp" | "ecc" | "ecc+secp";
const LEAF_KINDS: Record<LeafKind, { name: string; fields: KeyField[] }> = {
  pqc: { name: "PQC: SHRINCS", fields: ["shrincs"] },
  "pqc+p521": { name: "PQC: SHRINCS + P-521", fields: ["shrincs", "p521"] },
  "pqc+p521+secp": {
    name: "PQC: SHRINCS + P-521 + secp256k1",
    fields: ["shrincs", "p521", "secp"],
  },
  ecc: { name: "ECC: P-521", fields: ["p521"] },
  "ecc+secp": { name: "ECC: P-521 + secp256k1", fields: ["p521", "secp"] },
};

interface LeafDraft {
  kind: LeafKind;
  threshold: number;
  members: number[];
}

const keyExpression = (kind: LeafKind, parts: string[]) => {
  if (kind === "pqc") return `shrincs(${parts[0]})`;
  if (kind.startsWith("pqc")) return `hybrid(${parts.join(",")})`;
  return `p521(${parts.join(",")})`;
};

/** {a,{b,c}}-style nesting that keeps the tree as shallow as possible. */
function balance(items: string[]): string {
  if (items.length === 1) return items[0];
  const half = Math.ceil(items.length / 2);
  return `{${balance(items.slice(0, half))},${balance(items.slice(half))}}`;
}

function forgeDescriptor(cosigners: Cosigner[], leaves: LeafDraft[]) {
  const keysInfo: string[] = [];
  const keyLabels: string[] = [];
  const indexOf = (text: string, who: string) => {
    const hex = parseKeyInfo(text).pubkey.toString("hex");
    let i = keysInfo.findIndex(
      (k) => parseKeyInfo(k).pubkey.toString("hex") === hex,
    );
    if (i < 0) {
      i = keysInfo.push(text.trim()) - 1;
      keyLabels.push(who);
    }
    return `@${i}`;
  };
  const leafTexts = leaves.map((leaf, n) => {
    if (leaf.members.length === 0)
      throw new Error(`Leaf ${n + 1} has no cosigners`);
    const keys = leaf.members.map((m) => {
      const c = cosigners[m];
      const parts = LEAF_KINDS[leaf.kind].fields.map((field) => {
        if (!c[field].trim()) {
          throw new Error(
            `${c.label || `Cosigner ${m + 1}`} has no ${FIELD_NAMES[field]}`,
          );
        }
        return indexOf(c[field], c.label || `Cosigner ${m + 1}`);
      });
      return keyExpression(leaf.kind, parts);
    });
    if (keys.length === 1 && leaf.threshold === 1) return `pk_mr(${keys[0]})`;
    return `multi_mr(${leaf.threshold},${keys.join(",")})`;
  });
  return { descriptor: `mr(${balance(leafTexts)})`, keysInfo, keyLabels };
}

/** The first key of each kind in a descriptor, to use as a cosigner. */
function cosignerFromDescriptor(text: string, label: string): Cosigner {
  const { keysInfo } = parseDescriptor(text);
  const pick = (scheme: number) =>
    keysInfo.find((k) => parseKeyInfo(k).scheme === scheme) ?? "";
  return {
    label,
    shrincs: pick(SCHEME_SHRINCS),
    p521: pick(SCHEME_P521),
    secp: pick(SCHEME_SECP256K1),
  };
}

const emptyCosigner = (n: number): Cosigner => ({
  label: `Cosigner ${n}`,
  shrincs: "",
  p521: "",
  secp: "",
});

function fieldError(field: KeyField, text: string): string | null {
  if (!text.trim()) return null;
  try {
    const info = parseKeyInfo(text);
    return info.scheme === FIELD_SCHEME[field]
      ? null
      : `This is a ${info.pubkey.length}-byte key; expected ${PUBKEY_SIZES[FIELD_SCHEME[field]]}`;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

export function VaultForgeModal({
  isOpen,
  onClose,
}: {
  isOpen: boolean;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<"import" | "forge">("import");
  const [name, setName] = useState("Stronghold of Security");
  const [descriptor, setDescriptor] = useState("");
  const [keysText, setKeysText] = useState("");
  const [cosigners, setCosigners] = useState<Cosigner[]>(
    [1, 2, 3].map(emptyCosigner),
  );
  const [leaves, setLeaves] = useState<LeafDraft[]>([
    { kind: "pqc", threshold: 2, members: [0, 1, 2] },
    { kind: "ecc", threshold: 2, members: [0, 1, 2] },
  ]);
  const [fromDescriptor, setFromDescriptor] = useState("");
  const [fromError, setFromError] = useState<string | null>(null);
  const [scanFrom, setScanFrom] = useState("");
  const [saving, setSaving] = useState(false);

  const preview = useMemo(():
    | { config: P2mrWalletConfig; error?: undefined }
    | { error: string; config?: undefined }
    | null => {
    try {
      let text: string;
      let keysInfo: string[] = [];
      let keyLabels: string[] | undefined;
      if (mode === "import") {
        if (!descriptor.trim()) return null;
        text = descriptor;
        keysInfo = keysText.split(/\s+/).filter(Boolean);
      } else {
        ({
          descriptor: text,
          keysInfo,
          keyLabels,
        } = forgeDescriptor(cosigners, leaves));
      }
      const policy = new MrPolicy(text, keysInfo);
      return {
        config: {
          kind: "p2mr",
          name: name.trim() || "Stronghold of Security",
          network: Network.SIGNET,
          descriptorTemplate: policy.template,
          keysInfo: policy.keysInfo,
          keyLabels,
        },
      };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }, [mode, descriptor, keysText, cosigners, leaves, name]);

  const current = useWallet((s) => s.config);
  const currentDescriptor = isP2mrConfig(current)
    ? policyOf(current).inlineDescriptor({ origins: true })
    : current
      ? "(an xpub wallet: export its config from Settings)"
      : "";

  const save = async () => {
    if (!preview?.config) return;
    setSaving(true);
    let birthHeight = scanFrom.trim() ? Number(scanFrom) : undefined;
    // A vault forged now can't hold older coins: scan from the tip.
    if (birthHeight === undefined && mode === "forge") {
      try {
        const response = await fetch(`${SHRINCSNET.api}/blocks/tip/height`);
        if (response.ok)
          birthHeight = Math.max(1, Number(await response.text()) - 1);
      } catch {
        // Unknown tip: scan recent blocks instead.
      }
    }
    setSaving(false);
    useExchange.getState().reset();
    useWallet.getState().importWallet({ ...preview.config, birthHeight });
    const settings = useSettings.getState();
    settings.setNetwork(Network.SIGNET);
    if (settings.backend !== "node") settings.setBackend("shrincsnet");
    onClose();
  };

  const updateCosigner = (i: number, patch: Partial<Cosigner>) =>
    setCosigners((cs) => cs.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  const updateLeaf = (i: number, patch: Partial<LeafDraft>) =>
    setLeaves((ls) =>
      ls.map((l, j) => {
        if (j !== i) return l;
        const next = { ...l, ...patch };
        next.threshold = Math.max(
          1,
          Math.min(next.threshold, next.members.length || 1),
        );
        return next;
      }),
    );

  const importTab = (
    <>
      <label style={label}>
        Descriptor: BDK / SHRINCSNET wallet form, or a Ledger policy with @i
        keys
      </label>
      <textarea
        spellCheck={false}
        style={{ ...input, minHeight: "90px" }}
        value={descriptor}
        onChange={(e) => setDescriptor(e.target.value)}
        placeholder="mr({pk_mr(shrincs(<96 hex>)),pk_mr(p521(<132 hex>))})"
      />
      {/@\d/.test(descriptor) && (
        <>
          <label style={{ ...label, marginTop: "8px" }}>
            Keys, one per line, in @0, @1, ... order (with or without
            [fingerprint/path])
          </label>
          <textarea
            spellCheck={false}
            style={{ ...input, minHeight: "70px" }}
            value={keysText}
            onChange={(e) => setKeysText(e.target.value)}
          />
        </>
      )}
    </>
  );

  const forgeTab = (
    <>
      <div style={section}>
        <div
          style={{
            ...label,
            color: "var(--osrs-text-yellow)",
            fontSize: "12px",
          }}
        >
          Cosigners
        </div>
        {cosigners.map((c, i) => (
          <div
            key={i}
            style={{ ...section, backgroundColor: "var(--osrs-brown-medium)" }}
          >
            <div style={{ display: "flex", gap: "6px", marginBottom: "6px" }}>
              <input
                style={{ ...input, fontFamily: "inherit" }}
                value={c.label}
                onChange={(e) => updateCosigner(i, { label: e.target.value })}
                aria-label={`Cosigner ${i + 1} name`}
              />
              <Button
                variant="danger"
                style={{ fontSize: "10px", padding: "2px 8px" }}
                disabled={cosigners.length <= 1}
                onClick={() => {
                  setCosigners((cs) => cs.filter((_, j) => j !== i));
                  setLeaves((ls) =>
                    ls.map((l) => ({
                      ...l,
                      members: l.members
                        .filter((m) => m !== i)
                        .map((m) => (m > i ? m - 1 : m)),
                    })),
                  );
                }}
              >
                Remove
              </Button>
            </div>
            <DeviceKeysButton
              defaultAccount={i}
              onKeys={(k) =>
                updateCosigner(i, {
                  shrincs: k.shrincs,
                  p521: k.p521,
                  secp: k.secp,
                  label: /^Cosigner \d+$/.test(c.label)
                    ? `Ledger ${k.fingerprint} #${k.account}`
                    : c.label,
                })
              }
            />
            {(Object.keys(FIELD_NAMES) as KeyField[]).map((field) => {
              const error = fieldError(field, c[field]);
              return (
                <div key={field} style={{ marginBottom: "4px" }}>
                  <label style={label}>{FIELD_NAMES[field]}</label>
                  <input
                    style={{
                      ...input,
                      borderColor: error ? "var(--osrs-text-red)" : undefined,
                    }}
                    value={c[field]}
                    onChange={(e) =>
                      updateCosigner(i, { [field]: e.target.value.trim() })
                    }
                    placeholder="[fingerprint/360'/1'/0'/0']hex"
                    spellCheck={false}
                  />
                  {error && (
                    <span
                      style={{
                        color: "var(--osrs-text-red)",
                        fontSize: "10px",
                      }}
                    >
                      {error}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        ))}
        <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
          <Button
            variant="secondary"
            onClick={() =>
              setCosigners((cs) => [...cs, emptyCosigner(cs.length + 1)])
            }
          >
            Add cosigner
          </Button>
        </div>
        <label style={{ ...label, marginTop: "8px" }}>
          Or add a cosigner from a single-key descriptor (e.g. a SHRINCSNET web
          wallet)
        </label>
        <div style={{ display: "flex", gap: "6px" }}>
          <input
            style={input}
            value={fromDescriptor}
            onChange={(e) => setFromDescriptor(e.target.value)}
            placeholder="mr({pk_mr(shrincs(...)),pk_mr(p521(...))})"
            spellCheck={false}
          />
          <Button
            variant="secondary"
            disabled={!fromDescriptor.trim()}
            onClick={() => {
              try {
                const c = cosignerFromDescriptor(
                  fromDescriptor,
                  `Cosigner ${cosigners.length + 1}`,
                );
                setCosigners((cs) => [...cs, c]);
                setFromDescriptor("");
                setFromError(null);
              } catch (e) {
                setFromError(e instanceof Error ? e.message : String(e));
              }
            }}
          >
            Add
          </Button>
        </div>
        {fromError && (
          <span style={{ color: "var(--osrs-text-red)", fontSize: "10px" }}>
            {fromError}
          </span>
        )}
      </div>

      <div style={section}>
        <div
          style={{
            ...label,
            color: "var(--osrs-text-yellow)",
            fontSize: "12px",
          }}
        >
          Leaves (ways to spend)
        </div>
        {leaves.map((leaf, i) => (
          <div
            key={i}
            style={{ ...section, backgroundColor: "var(--osrs-brown-medium)" }}
          >
            <div
              style={{
                display: "flex",
                gap: "6px",
                alignItems: "center",
                flexWrap: "wrap",
              }}
            >
              <select
                style={{ ...input, width: "auto", fontFamily: "inherit" }}
                value={leaf.kind}
                onChange={(e) =>
                  updateLeaf(i, { kind: e.target.value as LeafKind })
                }
                aria-label={`Leaf ${i + 1} kind`}
              >
                {(Object.keys(LEAF_KINDS) as LeafKind[]).map((k) => (
                  <option key={k} value={k}>
                    {LEAF_KINDS[k].name}
                  </option>
                ))}
              </select>
              <input
                type="number"
                min={1}
                max={leaf.members.length || 1}
                value={leaf.threshold}
                onChange={(e) =>
                  updateLeaf(i, { threshold: Number(e.target.value) })
                }
                style={{ ...input, width: "56px" }}
                aria-label={`Leaf ${i + 1} threshold`}
              />
              <span
                style={{ fontSize: "11px", color: "var(--osrs-text-white)" }}
              >
                of {leaf.members.length}
              </span>
              <Button
                variant="danger"
                style={{
                  fontSize: "10px",
                  padding: "2px 8px",
                  marginLeft: "auto",
                }}
                disabled={leaves.length <= 1}
                onClick={() => setLeaves((ls) => ls.filter((_, j) => j !== i))}
              >
                Remove
              </Button>
            </div>
            <div
              style={{
                display: "flex",
                gap: "10px",
                flexWrap: "wrap",
                marginTop: "6px",
              }}
            >
              {cosigners.map((c, m) => (
                <label
                  key={m}
                  style={{ fontSize: "11px", color: "var(--osrs-text-white)" }}
                >
                  <input
                    type="checkbox"
                    checked={leaf.members.includes(m)}
                    onChange={(e) =>
                      updateLeaf(i, {
                        members: e.target.checked
                          ? [...leaf.members, m].sort((a, b) => a - b)
                          : leaf.members.filter((x) => x !== m),
                      })
                    }
                  />{" "}
                  {c.label || `Cosigner ${m + 1}`}
                </label>
              ))}
            </div>
          </div>
        ))}
        <Button
          variant="secondary"
          onClick={() =>
            setLeaves((ls) => [
              ...ls,
              {
                kind: "pqc",
                threshold: 1,
                members: cosigners.map((_, i) => i).slice(0, 1),
              },
            ])
          }
        >
          Add leaf
        </Button>
      </div>
    </>
  );

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Stronghold of Security (SHRINCSNET)"
      size="lg"
    >
      <div style={{ display: "flex", gap: "6px", marginBottom: "10px" }}>
        <Button
          variant={mode === "import" ? "primary" : "secondary"}
          onClick={() => setMode("import")}
        >
          Import descriptor
        </Button>
        <Button
          variant={mode === "forge" ? "primary" : "secondary"}
          onClick={() => setMode("forge")}
        >
          Forge a Stronghold of Security
        </Button>
      </div>

      <label style={label}>Stronghold name</label>
      <input
        style={{ ...input, fontFamily: "inherit", marginBottom: "10px" }}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />

      {mode === "import" ? importTab : forgeTab}

      <label style={{ ...label, marginTop: "10px" }}>
        Look for coins from block{" "}
        {mode === "import"
          ? `(blank: the last ${RECENT_BLOCKS} blocks; 1 for the whole chain, which is slow)`
          : "(blank: the current block, as a new stronghold has no coins yet)"}
      </label>
      <input
        style={{ ...input, width: "140px", marginBottom: "10px" }}
        value={scanFrom}
        inputMode="numeric"
        onChange={(e) => setScanFrom(e.target.value.replace(/\D/g, ""))}
      />

      <div style={{ ...section, marginTop: "10px" }}>
        <div
          style={{
            ...label,
            color: "var(--osrs-text-yellow)",
            fontSize: "12px",
          }}
        >
          Preview
        </div>
        {!preview && (
          <span style={{ color: "var(--osrs-text-gray)", fontSize: "11px" }}>
            Paste a descriptor to see its tree and address.
          </span>
        )}
        {preview?.error && (
          <span style={{ color: "var(--osrs-text-red)", fontSize: "11px" }}>
            {preview.error}
          </span>
        )}
        {preview?.config && <VaultDetails config={preview.config} />}
      </div>

      {current && (
        <div
          role="note"
          style={{
            ...section,
            border: "2px solid var(--osrs-text-orange)",
            fontSize: "11px",
            color: "var(--osrs-text-white)",
            lineHeight: 1.5,
          }}
        >
          Opening a stronghold replaces <strong>{current.name}</strong> in GSE
          (its coins stay on-chain). To come back to it later, keep its
          descriptor and import it again:
          <div
            style={{
              fontFamily: "monospace",
              fontSize: "10px",
              wordBreak: "break-all",
              marginTop: "4px",
              color: "var(--osrs-text-cyan)",
            }}
          >
            {currentDescriptor}
          </div>
        </div>
      )}

      <p
        style={{
          color: "var(--osrs-text-gray)",
          fontSize: "10px",
          lineHeight: 1.5,
        }}
      >
        SHRINCSNET is a test network running an unreviewed prototype soft fork.
        Its coins are worthless; never use keys or seeds that hold real bitcoin.
      </p>
      <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="primary"
          onClick={save}
          disabled={!preview?.config || saving}
        >
          {saving ? "Opening..." : "Open the stronghold"}
        </Button>
      </div>
    </Modal>
  );
}
