import type { WalletTx } from "./types";

/** The Grand Exchange has eight offer slots. */
export const SLOT_COUNT = 8;

/**
 * A broadcast transaction that no sync has seen this long after broadcast
 * was dropped or replaced, so its slot shows as aborted.
 */
export const BROADCAST_GRACE_MS = 5 * 60_000;

/** An outgoing payment being put together and signed. */
export interface Offer {
  id: string;
  /** Unix milliseconds. */
  createdAt: number;
  unsignedPsbt: string;
  /** Each cosigner's partially signed copy, keyed by fingerprint. */
  signed: Record<string, string>;
  requiredSignatures: number;
  destination: string;
  amountSats: number;
  feeSats: number;
  feeRate: number;
  changeSats: number;
  changeAddress?: string;
  /** Outpoints this offer spends, as `txid:vout`. */
  inputs: string[];
  /** For a P2MR vault: the leaf the offer spends through. */
  p2mr?: { leafIndex: number };
  /** A speed-up: the stuck transaction this offer replaces (RBF). */
  replaces?: string;
  /**
   * Keys of the spend path that have signed. Set when signatures don't come
   * one per entry of `signed`, as with pasted P2MR PSBTs.
   */
  signatureCount?: number;
  /** Set once broadcast; from then on the slot follows the transaction. */
  txid?: string;
  broadcastAt?: number;
}

export type SlotState =
  | "signing"
  | "ready"
  | "mempool"
  | "confirming"
  | "complete"
  | "aborted";

export type Slot =
  | {
      kind: "offer";
      key: string;
      since: number;
      state: "signing" | "ready";
      offer: Offer;
      signatures: number;
    }
  | {
      kind: "tx";
      key: string;
      since: number;
      state: "mempool" | "confirming" | "complete" | "aborted";
      tx: WalletTx;
      /** The offer this payment came from, until a sync picks it up. */
      offer?: Offer;
    };

export interface SlotProgress {
  value: number;
  max: number;
  /** Yellow while in progress, green when done, red when aborted. */
  tone: "pending" | "complete" | "aborted";
  /** Sweep a highlight across the bar: the offer is waiting on the network. */
  animated: boolean;
  /**
   * The bar is full yellow from the moment the transaction is in the
   * mempool; `value` of `max` then fills it in green, one confirmation at a
   * time, so the bar never shrinks.
   */
  full?: boolean;
  label: string;
}

export function txState(
  confirmations: number,
  target: number,
): "mempool" | "confirming" | "complete" {
  if (confirmations <= 0) return "mempool";
  return confirmations >= target ? "complete" : "confirming";
}

/** How a slot's progress bar should look. */
export function slotProgress(slot: Slot, target: number): SlotProgress {
  if (slot.kind === "offer") {
    const { requiredSignatures: required } = slot.offer;
    return slot.state === "ready"
      ? {
          value: required,
          max: required,
          tone: "pending",
          animated: false,
          label: "Signed - ready to broadcast",
        }
      : {
          value: slot.signatures,
          max: required,
          tone: "pending",
          animated: false,
          label: `Signatures ${slot.signatures}/${required}`,
        };
  }

  const confirmations = Math.min(slot.tx.confirmations, target);
  switch (slot.state) {
    case "mempool":
      return {
        value: 0,
        max: target,
        tone: "pending",
        animated: true,
        full: true,
        label: "Waiting in the mempool",
      };
    case "confirming":
      return {
        value: confirmations,
        max: target,
        tone: "pending",
        animated: true,
        full: true,
        label: `Confirmations ${confirmations}/${target}`,
      };
    case "complete":
      return {
        value: target,
        max: target,
        tone: "complete",
        animated: false,
        label:
          slot.tx.confirmations === 1
            ? "Confirmed"
            : `Confirmed (${slot.tx.confirmations})`,
      };
    case "aborted":
      return {
        value: target,
        max: target,
        tone: "aborted",
        animated: false,
        label: "Aborted - dropped from the mempool",
      };
  }
}

export interface SlotInputs {
  offers: Offer[];
  transactions: WalletTx[];
  /** Transactions the player has collected out of their slot. */
  collected: ReadonlySet<string>;
  /** When each transaction first showed up, so slots keep their place. */
  firstSeen: Readonly<Record<string, number>>;
  confirmationTarget: number;
  /** When the transactions were fetched; undefined before the first sync. */
  syncedAt?: number;
}

/**
 * Lay out the Grand Exchange: offers being signed, then every wallet
 * transaction the player hasn't collected yet, oldest first so slots keep
 * their place as their bars fill. Returns every active slot; the screen
 * shows the first SLOT_COUNT.
 */
export function buildSlots({
  offers,
  transactions,
  collected,
  firstSeen,
  confirmationTarget,
  syncedAt,
}: SlotInputs): Slot[] {
  const slots: Slot[] = [];
  const byTxid = new Map(transactions.map((tx) => [tx.txid, tx]));
  const offerByTxid = new Map(
    offers.filter((o) => o.txid).map((o) => [o.txid as string, o]),
  );

  offers.forEach((offer) => {
    if (offer.txid) {
      if (byTxid.has(offer.txid) || collected.has(offer.txid)) return;
      // Broadcast, but no sync has picked it up yet.
      const stale =
        syncedAt !== undefined &&
        offer.broadcastAt !== undefined &&
        syncedAt - offer.broadcastAt > BROADCAST_GRACE_MS;
      slots.push({
        kind: "tx",
        key: offer.txid,
        since: offer.createdAt,
        state: stale ? "aborted" : "mempool",
        offer,
        tx: {
          txid: offer.txid,
          direction: "outgoing",
          amountSats: offer.amountSats,
          netSats: -(offer.amountSats + offer.feeSats),
          feeSats: offer.feeSats,
          confirmations: 0,
          counterparty: offer.destination,
        },
      });
      return;
    }
    const signatures = offer.signatureCount ?? Object.keys(offer.signed).length;
    slots.push({
      kind: "offer",
      key: offer.id,
      since: offer.createdAt,
      state: signatures >= offer.requiredSignatures ? "ready" : "signing",
      offer,
      signatures,
    });
  });

  transactions.forEach((tx) => {
    if (collected.has(tx.txid)) return;
    const offer = offerByTxid.get(tx.txid);
    slots.push({
      kind: "tx",
      key: tx.txid,
      since:
        offer?.createdAt ??
        firstSeen[tx.txid] ??
        (tx.blockTime ? tx.blockTime * 1000 : Number.MAX_SAFE_INTEGER),
      state: txState(tx.confirmations, confirmationTarget),
      tx,
    });
  });

  return slots.sort((a, b) => a.since - b.since || a.key.localeCompare(b.key));
}

/** Outpoints already promised to an offer that hasn't confirmed yet. */
export function reservedOutpoints(offers: Offer[]): Set<string> {
  return new Set(offers.flatMap((o) => o.inputs));
}
