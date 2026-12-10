/**
 * A P2MR vault's script tree: each leaf is a way to spend, with what it
 * takes and what it costs.
 */

import { useState, type CSSProperties } from "react";
import {
  LEAF_VERSION_PQC,
  isLeaf,
  type LeafInfo,
  type MrPolicy,
  type MrTree,
} from "@/lib/p2mr/policy";
import {
  describeLeaf,
  leafKeyName,
  policyOf,
  vaultAddress,
  type P2mrWalletConfig,
} from "@/lib/p2mr/wallet";
import { p2mrTxVsize, ledgerStatefulSignatureSize } from "@/lib/p2mr/size";
import { Button } from "../ui/Button";

const box: CSSProperties = {
  padding: "8px",
  border: "2px solid var(--inv-slot-border)",
  borderRadius: "4px",
  backgroundColor: "var(--osrs-brown-dark)",
  fontSize: "11px",
  color: "var(--osrs-text-white)",
};
const mono: CSSProperties = {
  fontFamily: "monospace",
  fontSize: "10px",
  wordBreak: "break-all",
  color: "var(--osrs-text-white)",
};

/** vB of a 1-input, 2-output spend through the leaf. */
const spendVsize = (leaf: LeafInfo, shrincsSize?: number) =>
  p2mrTxVsize(leaf, 1, [34, 34], shrincsSize);

function LeafCard({
  leaf,
  index,
  config,
  tripped,
}: {
  leaf: LeafInfo;
  index: number;
  config: P2mrWalletConfig;
  tripped?: boolean;
}) {
  const pqc = leaf.leafVersion === LEAF_VERSION_PQC;
  const dead = !pqc && tripped;
  const keyNames = leaf.leaf.keys.map((k) => leafKeyName(config, k));
  return (
    <div
      style={{
        ...box,
        borderColor: dead
          ? "var(--osrs-text-red)"
          : pqc
            ? "var(--osrs-text-cyan)"
            : "var(--inv-slot-border)",
        opacity: dead ? 0.6 : 1,
      }}
    >
      <div
        style={{
          color: pqc ? "var(--osrs-text-cyan)" : "var(--osrs-text-orange)",
          marginBottom: "4px",
        }}
      >
        Leaf {index + 1}: {pqc ? "post-quantum (0xc2)" : "classical ECC (0xc4)"}
        {dead && " — disabled by the Tripwire"}
      </div>
      <div style={{ marginBottom: "4px" }}>{describeLeaf(leaf)}</div>
      <div style={{ color: "var(--osrs-text-gray)", marginBottom: "4px" }}>
        Keys: {keyNames.join(", ")}
      </div>
      <div style={{ color: "var(--osrs-text-gray)" }}>
        {pqc
          ? `Spend ≈ ${spendVsize(leaf).toLocaleString()} vB stateless, ≈ ${spendVsize(leaf, ledgerStatefulSignatureSize(0)).toLocaleString()} vB stateful`
          : `Spend ≈ ${spendVsize(leaf).toLocaleString()} vB`}
        {" · "}depth {leaf.depth}
      </div>
    </div>
  );
}

function TreeView({
  tree,
  policy,
  config,
  tripped,
}: {
  tree: MrTree;
  policy: MrPolicy;
  config: P2mrWalletConfig;
  tripped?: boolean;
}) {
  if (isLeaf(tree)) {
    const index = policy.leaves.findIndex((l) => l.leaf === tree);
    return (
      <LeafCard
        leaf={policy.leaves[index]}
        index={index}
        config={config}
        tripped={tripped}
      />
    );
  }
  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "1fr 1fr",
        gap: "6px",
        padding: "6px",
        border: "1px dashed var(--inv-slot-border)",
        borderRadius: "4px",
      }}
    >
      <TreeView
        tree={tree[0]}
        policy={policy}
        config={config}
        tripped={tripped}
      />
      <TreeView
        tree={tree[1]}
        policy={policy}
        config={config}
        tripped={tripped}
      />
    </div>
  );
}

function CopyLine({ label, text }: { label: string; text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div style={{ marginBottom: "8px" }}>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: "2px",
        }}
      >
        <span style={{ color: "var(--osrs-text-yellow)", fontSize: "11px" }}>
          {label}
        </span>
        <Button
          variant="secondary"
          style={{ fontSize: "10px", padding: "2px 6px" }}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(text);
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            } catch {
              // Clipboard can be refused; the text is selectable.
            }
          }}
        >
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
      <div style={mono}>{text}</div>
    </div>
  );
}

export function VaultDetails({
  config,
  tripped,
}: {
  config: P2mrWalletConfig;
  tripped?: boolean;
}) {
  const policy = policyOf(config);
  const warnings = policy.warnings();
  return (
    <div style={{ display: "grid", gap: "10px" }}>
      <TreeView
        tree={policy.tree}
        policy={policy}
        config={config}
        tripped={tripped}
      />
      {warnings.map((w) => (
        <div
          key={w}
          style={{ color: "var(--osrs-text-red)", fontSize: "11px" }}
        >
          ⚠ {w}
        </div>
      ))}
      <details>
        <summary
          style={{
            color: "var(--osrs-text-yellow)",
            fontSize: "12px",
            cursor: "pointer",
          }}
        >
          Descriptors
        </summary>
        <div style={{ marginTop: "8px" }}>
          <CopyLine label="Address" text={vaultAddress(config)} />
          <CopyLine
            label="Descriptor (BDK, SHRINCSNET wallet)"
            text={policy.inlineDescriptor()}
          />
          <CopyLine label="Ledger wallet policy" text={policy.template} />
          <CopyLine label="Ledger keys" text={policy.keysInfo.join("\n")} />
        </div>
      </details>
    </div>
  );
}
