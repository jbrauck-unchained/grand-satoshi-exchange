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

/**
 * `birthHeight` is the first block that can hold the wallet's coins; 0
 * means unknown, and the scan covers the last RECENT_BLOCKS blocks.
 */
export function blockScanChainSource(
  transport: EsploraTransport,
  address: string,
  birthHeight: number,
  onProgress?: (progress: ScanProgress) => void,
): ChainSource {
  const base = esploraChainSource(transport);
  const get = <T>(path: string) => transport.get<T>(path);
  const birth = Math.max(0, Math.floor(birthHeight));
  let state = load(address, birth);

  // Mempool bookkeeping lives for this session only.
  let seenMempool: Set<string> | null = null;
  const mempool = new Map<string, EsploraTx>();
  const watched = new Set<string>();
  let tip = 0;
  let scanned: Promise<void> | null = null;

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
    // Start from what's new: the backlog before the first sync is skipped,
    // except transactions this app sent or asked the faucet for.
    if (!seenMempool) seenMempool = new Set(ids);
    const fresh = ids
      .filter((id) => !seenMempool!.has(id))
      .slice(0, MEMPOOL_PER_SYNC);
    const candidates = [
      ...new Set([
        ...fresh,
        ...[...watched].filter((id) => !state.confirmed[id]),
      ]),
    ];
    ids.forEach((id) => seenMempool!.add(id));

    const txs = await mapLimit(candidates, CONCURRENCY, async (id) => {
      try {
        return await get<EsploraTx>(`/tx/${id}`);
      } catch {
        return null;
      }
    });
    txs.forEach((tx) => {
      if (!tx || !touches(tx, address)) return;
      if (tx.status.confirmed) {
        // Mined since we last looked; the block scan will file it too.
        if (tx.status.block_height && tx.status.block_height < state.next) {
          state.confirmed[tx.txid] = tx;
        }
        mempool.delete(tx.txid);
      } else {
        mempool.set(tx.txid, tx);
      }
    });
    // Drop what left the mempool without being mined (replaced or evicted).
    [...mempool.keys()].forEach((id) => {
      if (!inMempool.has(id) && !watched.has(id)) mempool.delete(id);
    });
  }

  const relevant = () => [
    ...Object.values(state.confirmed),
    ...mempool.values(),
  ];

  const ensureScanned = () =>
    (scanned ??= (async () => {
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
