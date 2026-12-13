/**
 * A chain source for a single-address wallet that doesn't need the
 * explorer's address index: it reads blocks from the wallet's birth height
 * onward and keeps the transactions that touch the address.
 *
 * SHRINCSNET's explorer answers block and transaction queries quickly but
 * its address lookups can time out, so P2MR vaults there sync this way.
 */

import {
  classifyEsploraTx,
  esploraChainSource,
  mapLimit,
  type ChainSource,
  type EsploraTransport,
  type EsploraTx,
} from "./chain";
import type { AddressSocketHandlers } from "./addressSocket";
import type { Utxo } from "./types";

const PAGE = 25;
const CONCURRENCY = 6;
/** Pages of block transactions to read per sync, so each sync ends soon. */
const PAGES_PER_SYNC = 240;
/** New mempool transactions to inspect per sync. */
const MEMPOOL_PER_SYNC = 200;
/** Blocks to step back when a reorg is detected. */
const REORG_DEPTH = 6;
/** Without a birth height, look this many blocks back (about 75 minutes). */
export const RECENT_BLOCKS = 30;

interface ScanState {
  /** The first height scanned. */
  from: number;
  /** The next height to read; 0 before the first scan. */
  next: number;
  /** Hash of block `next - 1`, to notice reorgs. */
  lastHash?: string;
  /** Confirmed transactions that touch the address, by txid. */
  confirmed: Record<string, EsploraTx>;
}

export interface ScanProgress {
  scannedTo: number;
  tip: number;
}

const storageKey = (address: string, birth: number) =>
  `gse-scan:${address}:${birth > 0 ? birth : "recent"}`;

function load(address: string, birth: number): ScanState {
  try {
    const raw = localStorage.getItem(storageKey(address, birth));
    if (raw) return JSON.parse(raw);
  } catch {
    // No storage, or damaged: scan again.
  }
  return { from: birth, next: birth, confirmed: {} };
}

function save(address: string, birth: number, state: ScanState) {
  try {
    localStorage.setItem(storageKey(address, birth), JSON.stringify(state));
  } catch {
    // Storage full or blocked: the next session rescans.
  }
}

export const touches = (tx: EsploraTx, address: string) =>
  tx.vout.some((o) => o.scriptpubkey_address === address) ||
  tx.vin.some((i) => i.prevout?.scriptpubkey_address === address);

/** Unspent outputs to `address` among `txs`. */
export function unspentOutputs(
  txs: EsploraTx[],
  address: string,
  tipHeight: number,
): Utxo[] {
  const spent = new Set(
    txs.flatMap((tx) => tx.vin.map((i) => `${i.txid}:${i.vout}`)),
  );
  return txs.flatMap((tx) =>
    tx.vout.flatMap((o, vout) =>
      o.scriptpubkey_address === address && !spent.has(`${tx.txid}:${vout}`)
        ? [
            {
              txid: tx.txid,
              vout,
              valueSats: o.value,
              address,
              confirmations:
                tx.status.confirmed && tx.status.block_height
                  ? Math.max(tipHeight - tx.status.block_height + 1, 1)
                  : 0,
            },
          ]
        : [],
    ),
  );
}

/** An entry of SHRINCSNET's feed of recent P2MR transactions. */
export interface FeedEntry {
  txid: string;
  /** P2MR outputs it creates. */
  outputs: number;
  /** Leaf kinds of the P2MR inputs it spends; empty if it spends none. */
  spends: string[];
  /** null while in the mempool. */
  height: number | null;
}

export interface BlockScanOptions {
  onProgress?: (progress: ScanProgress) => void;
  /** Called when activity arrives between syncs: sync again. */
  onActivity?: () => void;
  /** Called when the live connection opens or drops. */
  onLive?: (live: boolean) => void;
  /** Starts live tracking of the address; returns a stop function. */
  track?: (handlers: AddressSocketHandlers) => () => void;
  /** Pending P2MR transactions, to find deposits made before the app opened. */
  fetchFeed?: () => Promise<FeedEntry[]>;
}

/**
 * `birthHeight` is the first block that can hold the wallet's coins; 0
 * means unknown, and the scan covers the last RECENT_BLOCKS blocks.
 *
 * Mempool transactions come from three places: live pushes for the
 * address (`track`), a look at pending P2MR transactions when the app
 * opens (`fetchFeed`), and, while the live connection is down, the new
 * arrivals in the mempool, a batch per sync.
 */
export function blockScanChainSource(
  transport: EsploraTransport,
  address: string,
  birthHeight: number,
  options: BlockScanOptions = {},
): ChainSource {
  const { onProgress, onActivity, onLive, track, fetchFeed } = options;
  const base = esploraChainSource(transport);
  const get = <T>(path: string) => transport.get<T>(path);
  const birth = Math.max(0, Math.floor(birthHeight));
  let state = load(address, birth);

  // Mempool bookkeeping lives for this session only.
  const mempool = new Map<string, EsploraTx>();
  const watched = new Set<string>();
  /** Mempool transactions already looked at. */
  const inspected = new Set<string>();
  /** Our transactions the explorer's mempool list has shown. */
  const listed = new Set<string>();
  let backlogMarked = false;
  let feedChecked = false;
  let live = false;
  let stopTracking: (() => void) | null = null;
  let tip = 0;
  let scanned: Promise<void> | null = null;

  /** File a transaction that touches the address, wherever it came from. */
  const file = (tx: EsploraTx) => {
    if (!touches(tx, address)) return false;
    if (tx.status.confirmed) {
      if (tx.status.block_height && tx.status.block_height < state.next) {
        state.confirmed[tx.txid] = tx;
        mempool.delete(tx.txid);
      } else {
        // In a block the scan hasn't reached: show it until the scan does.
        mempool.set(tx.txid, tx);
      }
    } else if (!state.confirmed[tx.txid]) {
      mempool.set(tx.txid, tx);
    }
    return true;
  };

  const startTracking = () => {
    if (stopTracking || !track) return;
    stopTracking = track({
      onTransactions: (txs) => {
        if (txs.map(file).some(Boolean)) onActivity?.();
      },
      onRemoved: (txs) => {
        txs.forEach((tx) => mempool.delete(tx.txid));
        onActivity?.();
      },
      onStatus: (connected) => {
        live = connected;
        onLive?.(connected);
      },
    });
  };

  const fetchTxs = (ids: string[]) =>
    mapLimit(ids, CONCURRENCY, async (id) => {
      inspected.add(id);
      try {
        return await get<EsploraTx>(`/tx/${id}`);
      } catch {
        return null;
      }
    });

  async function readBlock(
    height: number,
  ): Promise<{ hash: string; txs: EsploraTx[] } | null> {
    const hash = await get<string>(`/block-height/${height}`);
    const { tx_count: count } = await get<{ tx_count: number }>(
      `/block/${hash}`,
    );
    const starts = Array.from(
      { length: Math.ceil(count / PAGE) },
      (_, i) => i * PAGE,
    );
    const pages = await mapLimit(starts, CONCURRENCY, (start) =>
      get<EsploraTx[]>(`/block/${hash}/txs/${start}`),
    );
    return { hash: String(hash).trim(), txs: pages.flat() };
  }

  async function scanBlocks() {
    if (state.next <= 0) {
      const from = Math.max(1, tip - RECENT_BLOCKS + 1);
      state = { ...state, from, next: from };
    }
    // A reorg replaced the last block we read: step back and reread.
    if (state.lastHash && state.next - 1 >= state.from) {
      const current = String(
        await get<string>(`/block-height/${state.next - 1}`),
      ).trim();
      if (current !== state.lastHash) {
        const from = Math.max(state.from, state.next - REORG_DEPTH);
        Object.entries(state.confirmed).forEach(([txid, tx]) => {
          if ((tx.status.block_height ?? 0) >= from)
            delete state.confirmed[txid];
        });
        state = { ...state, next: from, lastHash: undefined };
      }
    }

    let budget = PAGES_PER_SYNC;
    while (state.next <= tip && budget > 0) {
      const block = await readBlock(state.next);
      if (!block) break;
      budget -= Math.max(1, Math.ceil(block.txs.length / PAGE));
      block.txs
        .filter((tx) => touches(tx, address))
        .forEach((tx) => {
          state.confirmed[tx.txid] = tx;
          mempool.delete(tx.txid);
        });
      state = { ...state, next: state.next + 1, lastHash: block.hash };
      save(address, birth, state);
      onProgress?.({ scannedTo: state.next - 1, tip });
    }
  }

  async function scanMempool() {
    const ids = await get<string[]>("/mempool/txids");
    const inMempool = new Set(ids);

    // Deposits already waiting when the app opened: ones not funded by a
    // P2MR wallet stand out in SHRINCSNET's feed, so look at those.
    if (!feedChecked && fetchFeed) {
      feedChecked = true;
      try {
        const pending = (await fetchFeed()).filter(
          (e) => e.height === null && (e.spends.length === 0 || e.outputs > 1),
        );
        (
          await fetchTxs(pending.map((e) => e.txid).slice(0, MEMPOOL_PER_SYNC))
        ).forEach((tx) => tx && file(tx));
      } catch {
        // No feed: those deposits show once mined.
      }
    }
    // The rest of the backlog is too big to read on every start.
    if (!backlogMarked) {
      ids.forEach((id) => inspected.add(id));
      backlogMarked = true;
    }

    // Live pushes cover new arrivals; without them, read new arrivals a
    // batch at a time, keeping the rest for the next sync.
    const fresh = live
      ? []
      : ids.filter((id) => !inspected.has(id)).slice(0, MEMPOOL_PER_SYNC);
    const mine = [...watched].filter((id) => !state.confirmed[id]);
    const ids2 = [...new Set([...fresh, ...mine])];
    (await fetchTxs(ids2)).forEach((tx, i) => {
      if (tx) {
        file(tx);
      } else if (listed.has(ids2[i]) && !inMempool.has(ids2[i])) {
        // The mempool list showed it, it's gone, and it wasn't mined:
        // replaced or evicted. (Not just broadcast: the explorer can take a
        // moment to find a new transaction.)
        watched.delete(ids2[i]);
        mempool.delete(ids2[i]);
        listed.delete(ids2[i]);
      }
    });

    // Forget what left the mempool, mined or not (the block scan has the
    // mined ones). Only once the list has shown it: a pushed transaction
    // can reach us before the explorer's cached list does.
    [...mempool.keys()].forEach((id) => {
      if (inMempool.has(id)) listed.add(id);
      else if (listed.has(id) && !watched.has(id)) {
        mempool.delete(id);
        listed.delete(id);
      }
    });
    inspected.forEach((id) => {
      if (!inMempool.has(id)) inspected.delete(id);
    });
  }

  /** Every transaction that touches the address, mined ones first. */
  const relevant = () => {
    const byId = new Map(mempool);
    Object.values(state.confirmed).forEach((tx) => byId.set(tx.txid, tx));
    return [...byId.values()];
  };

  const ensureScanned = () =>
    (scanned ??= (async () => {
      startTracking();
      await scanBlocks();
      await scanMempool();
    })());

  return {
    ...base,

    startSync() {
      scanned = null;
    },

    async tipHeight() {
      tip = await base.tipHeight();
      return tip;
    },

    close() {
      stopTracking?.();
      stopTracking = null;
    },

    forget(txid: string) {
      watched.delete(txid);
      mempool.delete(txid);
      scanned = null;
    },

    /** Look for this transaction on every sync, wherever it is. */
    watch(txid: string) {
      watched.add(txid);
      scanned = null;
    },

    async usedAddresses(addresses) {
      await ensureScanned();
      return new Set(
        addresses.filter((a) => a === address && relevant().length > 0),
      );
    },

    async walletState(_used, walletAddresses, tipHeight) {
      await ensureScanned();
      const txs = relevant();
      return {
        utxos: unspentOutputs(txs, address, tipHeight),
        transactions: txs.map((tx) =>
          classifyEsploraTx(tx, walletAddresses, tipHeight),
        ),
      };
    },
  };
}
