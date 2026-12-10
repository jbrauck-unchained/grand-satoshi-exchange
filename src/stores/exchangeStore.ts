import { create } from "zustand";
import { persist } from "zustand/middleware";
import { txState, type Offer } from "@/lib/activity";
import type { WalletSnapshot } from "@/lib/types";

interface ExchangeState {
  offers: Offer[];
  /** Transactions the player has collected out of their slot. */
  collected: string[];
  /** When each transaction first appeared, so slots keep their order. */
  firstSeen: Record<string, number>;
  /**
   * False until the first sync of a freshly imported wallet. That sync
   * files away everything already confirmed, so old history doesn't
   * flood the slots.
   */
  baselined: boolean;

  addOffer: (offer: Offer) => void;
  addSignature: (offerId: string, xfp: string, signedPsbt: string) => void;
  /** Store a signed copy of a P2MR offer and the signature count it brings. */
  addP2mrSignatures: (
    offerId: string,
    signedPsbt: string,
    signatureCount: number,
  ) => void;
  markBroadcast: (offerId: string, txid: string) => void;
  removeOffer: (offerId: string) => void;
  collect: (txid: string) => void;
  /** Fold a fresh sync into the slot bookkeeping. */
  observe: (snapshot: WalletSnapshot, confirmationTarget: number) => void;
  reset: () => void;
}

const initial = {
  offers: [] as Offer[],
  collected: [] as string[],
  firstSeen: {} as Record<string, number>,
  baselined: false,
};

export const useExchange = create<ExchangeState>()(
  persist(
    (set) => ({
      ...initial,

      addOffer: (offer) => set((s) => ({ offers: [...s.offers, offer] })),

      addSignature: (offerId, xfp, signedPsbt) =>
        set((s) => ({
          offers: s.offers.map((o) =>
            o.id === offerId
              ? { ...o, signed: { ...o.signed, [xfp]: signedPsbt } }
              : o,
          ),
        })),

      addP2mrSignatures: (offerId, signedPsbt, signatureCount) =>
        set((s) => ({
          offers: s.offers.map((o) =>
            o.id === offerId
              ? {
                  ...o,
                  signed: {
                    ...o.signed,
                    [`psbt-${Object.keys(o.signed).length + 1}`]: signedPsbt,
                  },
                  signatureCount,
                }
              : o,
          ),
        })),

      markBroadcast: (offerId, txid) =>
        set((s) => ({
          offers: s.offers.map((o) =>
            o.id === offerId ? { ...o, txid, broadcastAt: Date.now() } : o,
          ),
          firstSeen: {
            ...s.firstSeen,
            [txid]:
              s.offers.find((o) => o.id === offerId)?.createdAt ?? Date.now(),
          },
        })),

      removeOffer: (offerId) =>
        set((s) => ({ offers: s.offers.filter((o) => o.id !== offerId) })),

      collect: (txid) =>
        set((s) => {
          const firstSeen = { ...s.firstSeen };
          delete firstSeen[txid];
          return {
            collected: s.collected.includes(txid)
              ? s.collected
              : [...s.collected, txid],
            firstSeen,
            // A collected aborted broadcast has nothing left to show.
            offers: s.offers.filter((o) => o.txid !== txid),
          };
        }),

      observe: (snapshot, confirmationTarget) =>
        set((s) => {
          const seen = new Set(snapshot.transactions.map((t) => t.txid));
          const collected = new Set(s.collected);
          if (!s.baselined) {
            snapshot.transactions
              .filter(
                (t) =>
                  txState(t.confirmations, confirmationTarget) === "complete",
              )
              .forEach((t) => collected.add(t.txid));
          }

          const firstSeen = { ...s.firstSeen };
          snapshot.transactions.forEach((t) => {
            if (!collected.has(t.txid) && !(t.txid in firstSeen)) {
              firstSeen[t.txid] = snapshot.syncedAt;
            }
          });

          return {
            baselined: true,
            collected: [...collected],
            firstSeen,
            // Once a sync sees a broadcast offer's transaction, the
            // transaction carries the slot.
            offers: s.offers.filter((o) => !o.txid || !seen.has(o.txid)),
          };
        }),

      reset: () => set(initial),
    }),
    { name: "gse-exchange", version: 1 },
  ),
);
