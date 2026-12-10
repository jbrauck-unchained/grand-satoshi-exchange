// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  BROADCAST_GRACE_MS,
  buildSlots,
  slotProgress,
  type Offer,
  type SlotInputs,
} from "./activity";
import type { WalletTx } from "./types";

const tx = (
  txid: string,
  confirmations: number,
  extra: Partial<WalletTx> = {},
): WalletTx => ({
  txid,
  direction: "incoming",
  amountSats: 50_000,
  netSats: 50_000,
  feeSats: null,
  confirmations,
  blockHeight: confirmations ? 100 - confirmations + 1 : undefined,
  ...extra,
});

const offer = (id: string, extra: Partial<Offer> = {}): Offer => ({
  id,
  createdAt: 1_000,
  unsignedPsbt: "psbt",
  signed: {},
  requiredSignatures: 2,
  destination: "bcrt1qdest",
  amountSats: 20_000,
  feeSats: 300,
  feeRate: 2,
  changeSats: 0,
  inputs: ["aa:0"],
  ...extra,
});

const inputs = (over: Partial<SlotInputs>): SlotInputs => ({
  offers: [],
  transactions: [],
  collected: new Set(),
  firstSeen: {},
  confirmationTarget: 3,
  syncedAt: 10_000,
  ...over,
});

describe("Grand Exchange slots", () => {
  it("shows a mempool payment as an animated orange bar", () => {
    const [slot] = buildSlots(inputs({ transactions: [tx("a", 0)] }));
    expect(slot.state).toBe("mempool");
    expect(slotProgress(slot, 3)).toMatchObject({
      tone: "pending",
      animated: true,
      value: 0,
    });
  });

  it("fills toward the confirmation target, then turns green", () => {
    const [confirming] = buildSlots(inputs({ transactions: [tx("a", 2)] }));
    expect(slotProgress(confirming, 3)).toMatchObject({
      tone: "pending",
      value: 2,
      max: 3,
      label: "Confirmations 2/3",
    });

    const [done] = buildSlots(inputs({ transactions: [tx("a", 3)] }));
    expect(done.state).toBe("complete");
    expect(slotProgress(done, 3)).toMatchObject({
      tone: "complete",
      animated: false,
      value: 3,
    });
  });

  it("keeps a green slot until it's collected", () => {
    const transactions = [tx("a", 50)];
    expect(buildSlots(inputs({ transactions }))).toHaveLength(1);
    expect(
      buildSlots(inputs({ transactions, collected: new Set(["a"]) })),
    ).toHaveLength(0);
  });

  it("tracks signatures on an offer and marks it ready at quorum", () => {
    const [signing] = buildSlots(
      inputs({ offers: [offer("o", { signed: { aaaaaaaa: "p1" } })] }),
    );
    expect(signing).toMatchObject({
      kind: "offer",
      state: "signing",
      signatures: 1,
    });
    expect(slotProgress(signing, 3).label).toBe("Signatures 1/2");

    const [ready] = buildSlots(
      inputs({
        offers: [offer("o", { signed: { aaaaaaaa: "p1", bbbbbbbb: "p2" } })],
      }),
    );
    expect(ready.state).toBe("ready");
  });

  it("shows a broadcast offer in the mempool until a sync sees it", () => {
    const sent = offer("o", { txid: "t", broadcastAt: 9_000 });
    const [pending] = buildSlots(inputs({ offers: [sent] }));
    expect(pending).toMatchObject({ kind: "tx", state: "mempool" });
    expect(pending.kind === "tx" && pending.tx.direction).toBe("outgoing");

    const seen = buildSlots(
      inputs({
        offers: [sent],
        transactions: [tx("t", 0, { direction: "outgoing" })],
      }),
    );
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ kind: "tx", key: "t", since: 1_000 });
  });

  it("aborts a broadcast that never shows up", () => {
    const sent = offer("o", { txid: "t", broadcastAt: 0 });
    const [slot] = buildSlots(
      inputs({ offers: [sent], syncedAt: BROADCAST_GRACE_MS + 1 }),
    );
    expect(slot.state).toBe("aborted");
    expect(slotProgress(slot, 3).tone).toBe("aborted");
  });

  it("keeps slots in the order they appeared", () => {
    const slots = buildSlots(
      inputs({
        offers: [offer("o", { createdAt: 5_000 })],
        transactions: [tx("new", 0), tx("old", 1)],
        firstSeen: { new: 9_000, old: 2_000 },
      }),
    );
    expect(slots.map((s) => s.key)).toEqual(["old", "o", "new"]);
  });
});
