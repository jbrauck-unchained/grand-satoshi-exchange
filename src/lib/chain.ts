import {
  BlockchainClient,
  ClientType,
  PublicBitcoinProvider,
  callBitcoind,
} from "@caravan/clients";
import type { Network } from "@caravan/bitcoin";
import type { Utxo, WalletTx } from "./types";

export interface FeeRates {
  /** sat/vB for roughly the next block, an hour, and a day. */
  fast: number;
  standard: number;
  slow: number;
}

/**
 * Everything the app needs from the chain. Public explorers are queried per
 * address; a Bitcoin Core node is queried through its watch-only wallet, a
 * few calls per sync.
 */
export interface ChainSource {
  /**
   * Called as each sync begins. A source may cache answers within one
   * sync, but must not carry them into the next.
   */
  startSync?(): void;
  tipHeight(): Promise<number>;
  /** The subset of `addresses` that has ever received funds. */
  usedAddresses(addresses: string[]): Promise<Set<string>>;
  /** UTXOs and transactions for the wallet's used addresses. */
  walletState(
    usedAddresses: string[],
    walletAddresses: ReadonlySet<string>,
    tipHeight: number,
  ): Promise<{ utxos: Utxo[]; transactions: WalletTx[] }>;
  transactionHex(txid: string): Promise<string>;
  /** Returns the txid. */
  broadcast(hex: string): Promise<string>;
  feeRates(): Promise<FeeRates>;
  /** Keep an eye on a transaction this app just sent or asked for. */
  watch?(txid: string): void;
  /** Release live connections when the source is replaced. */
  close?(): void;
  /** A transaction in full, from an Esplora-style explorer. */
  transaction?(txid: string): Promise<EsploraTx>;
  /** Stop showing a transaction, e.g. one just replaced. */
  forget?(txid: string): void;
}

export interface NodeConfig {
  url: string;
  username: string;
  password: string;
  walletName: string;
}

const btcToSats = (btc: number) => Math.round(btc * 1e8);

const confirmationsAt = (tip: number, blockHeight?: number) =>
  blockHeight ? Math.max(tip - blockHeight + 1, 1) : 0;

const atLeastOne = (rate: unknown) => {
  const n = Number(rate);
  return Number.isFinite(n) && n > 0 ? Math.max(1, Math.ceil(n)) : 1;
};

export async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  );
  return results;
}

// ---------------------------------------------------------------------------
// Public explorers (mempool.space, Blockstream): the Esplora API
// ---------------------------------------------------------------------------

export interface EsploraTx {
  txid: string;
  fee?: number;
  weight?: number;
  status: { confirmed: boolean; block_height?: number; block_time?: number };
  vin: Array<{
    /** The outpoint this input spends. */
    txid?: string;
    vout?: number;
    prevout?: { scriptpubkey_address?: string; value: number } | null;
  }>;
  vout: Array<{
    scriptpubkey_address?: string;
    /** Like "v2_p2mr" or "v0_p2wpkh". */
    scriptpubkey_type?: string;
    value: number;
  }>;
}

interface EsploraUtxo {
  txid: string;
  vout: number;
  value: number;
  status: { confirmed: boolean; block_height?: number };
}

interface EsploraAddressStats {
  chain_stats: { tx_count: number };
  mempool_stats: { tx_count: number };
}

/** Describe an Esplora transaction from the wallet's point of view. */
export function classifyEsploraTx(
  tx: EsploraTx,
  wallet: ReadonlySet<string>,
  tipHeight: number,
): WalletTx {
  const ours = (address?: string) => !!address && wallet.has(address);
  const inFromWallet = tx.vin
    .filter((input) => ours(input.prevout?.scriptpubkey_address))
    .reduce((sum, input) => sum + (input.prevout?.value ?? 0), 0);
  const toWallet = tx.vout.filter((o) => ours(o.scriptpubkey_address));
  const toOthers = tx.vout.filter((o) => !ours(o.scriptpubkey_address));
  const toWalletSats = toWallet.reduce((sum, o) => sum + o.value, 0);
  const toOthersSats = toOthers.reduce((sum, o) => sum + o.value, 0);

  let direction: WalletTx["direction"] = "outgoing";
  if (inFromWallet === 0) direction = "incoming";
  else if (toOthersSats === 0) direction = "self";

  return {
    txid: tx.txid,
    direction,
    amountSats: direction === "outgoing" ? toOthersSats : toWalletSats,
    netSats: toWalletSats - inFromWallet,
    feeSats: direction === "incoming" ? null : tx.fee ?? null,
    confirmations: tx.status.confirmed
      ? confirmationsAt(tipHeight, tx.status.block_height)
      : 0,
    blockHeight: tx.status.block_height,
    blockTime: tx.status.block_time,
    counterparty:
      direction === "outgoing"
        ? toOthers.find((o) => o.scriptpubkey_address)?.scriptpubkey_address
        : undefined,
  };
}

const ESPLORA_PAGE = 25;
const MAX_HISTORY_PAGES = 40;

export interface EsploraTransport {
  get<T>(path: string): Promise<T>;
  /** POST a text body; resolves to the response text. */
  post(path: string, body: string): Promise<string>;
  /** Blockstream serves /fee-estimates; mempool serves /v1/fees/recommended. */
  fees: "blockstream" | "mempool";
}

export function publicChainSource(
  network: Network,
  provider: PublicBitcoinProvider,
): ChainSource {
  const client = new BlockchainClient({
    type: ClientType.PUBLIC,
    provider,
    network,
  });
  return esploraChainSource({
    get: (path) => client.Get(path),
    post: async (path, body) => {
      try {
        return String(await client.Post(path, body));
      } catch (error: any) {
        // The client throws the response body, often a bare string.
        throw new Error(typeof error === "string" ? error : error?.message);
      }
    },
    fees:
      provider === PublicBitcoinProvider.BLOCKSTREAM
        ? "blockstream"
        : "mempool",
  });
}

/** An Esplora/mempool API at `baseUrl`, called with fetch. */
export function fetchEsploraTransport(baseUrl: string): EsploraTransport {
  const request = async (path: string, init?: RequestInit) => {
    const response = await fetch(`${baseUrl}${path}`, init);
    const text = await response.text();
    if (!response.ok) {
      // Proxies answer with HTML pages; their title is the useful part.
      const title = /<title>([^<]*)<\/title>/i.exec(text)?.[1];
      const message = title ?? (text.trim().slice(0, 200) || "no response");
      throw new Error(
        `The explorer answered ${response.status} for ${path}: ${message}`,
      );
    }
    return text;
  };
  return {
    get: async (path) => {
      const text = await request(path);
      try {
        return JSON.parse(text);
      } catch {
        return text as any;
      }
    },
    post: (path, body) =>
      request(path, {
        method: "POST",
        body,
        headers: { "Content-Type": "text/plain" },
      }),
    fees: "mempool",
  };
}

export function esploraChainSource(transport: EsploraTransport): ChainSource {
  const get = <T>(path: string): Promise<T> => transport.get<T>(path);

  // An address' history only changes when its transaction counts do, so
  // remember what each address looked like and refetch only on change.
  // Confirmations are recomputed from the tip on every sync.
  const stats = new Map<string, string>();
  const cache = new Map<
    string,
    { key: string; utxos: EsploraUtxo[]; txs: EsploraTx[] }
  >();

  /** All transactions for an address, mempool first, newest first. */
  const addressTxs = async (address: string): Promise<EsploraTx[]> => {
    const txs: EsploraTx[] = await get(`/address/${address}/txs`);
    let confirmed = txs.filter((tx) => tx.status.confirmed);
    for (
      let page = 1;
      confirmed.length === ESPLORA_PAGE && page < MAX_HISTORY_PAGES;
      page++
    ) {
      const lastSeen = confirmed[confirmed.length - 1].txid;
      confirmed = await get(`/address/${address}/txs/chain/${lastSeen}`);
      txs.push(...confirmed);
    }
    return txs;
  };

  return {
    async tipHeight() {
      return Number(await get("/blocks/tip/height"));
    },

    async usedAddresses(addresses) {
      const used = new Set<string>();
      await mapLimit(addresses, 4, async (address) => {
        const s: EsploraAddressStats = await get(`/address/${address}`);
        const { tx_count: chain } = s.chain_stats;
        const { tx_count: mempool } = s.mempool_stats;
        stats.set(address, `${chain}:${mempool}`);
        if (chain + mempool > 0) used.add(address);
      });
      return used;
    },

    async walletState(usedAddresses, walletAddresses, tipHeight) {
      const entries = await mapLimit(usedAddresses, 4, async (address) => {
        const key = stats.get(address) ?? "";
        const cached = cache.get(address);
        if (cached && key && cached.key === key) {
          return [address, cached] as const;
        }
        const [utxos, txs] = await Promise.all([
          get<EsploraUtxo[]>(`/address/${address}/utxo`),
          addressTxs(address),
        ]);
        const fresh = { key, utxos, txs };
        cache.set(address, fresh);
        return [address, fresh] as const;
      });

      const utxos: Utxo[] = [];
      const txs = new Map<string, EsploraTx>();
      entries.forEach(([address, entry]) => {
        entry.utxos.forEach((u) =>
          utxos.push({
            txid: u.txid,
            vout: u.vout,
            valueSats: u.value,
            address,
            confirmations: u.status.confirmed
              ? confirmationsAt(tipHeight, u.status.block_height)
              : 0,
          }),
        );
        entry.txs.forEach((tx) => txs.set(tx.txid, tx));
      });
      return {
        utxos,
        transactions: [...txs.values()].map((tx) =>
          classifyEsploraTx(tx, walletAddresses, tipHeight),
        ),
      };
    },

    transactionHex: (txid) => get(`/tx/${txid}/hex`),

    transaction: (txid) => get<EsploraTx>(`/tx/${txid}`),

    async broadcast(hex) {
      return (await transport.post("/tx", hex)).trim();
    },

    async feeRates() {
      if (transport.fees === "blockstream") {
        const fees: Record<string, number> = await get("/fee-estimates");
        return {
          fast: atLeastOne(fees["1"]),
          standard: atLeastOne(fees["6"]),
          slow: atLeastOne(fees["144"]),
        };
      }
      const fees: {
        fastestFee: number;
        hourFee: number;
        economyFee: number;
      } = await get("/v1/fees/recommended");
      return {
        fast: atLeastOne(fees.fastestFee),
        standard: atLeastOne(fees.hourFee),
        slow: atLeastOne(fees.economyFee),
      };
    },
  };
}

// ---------------------------------------------------------------------------
// Bitcoin Core, through a watch-only descriptor wallet
// ---------------------------------------------------------------------------

/** One row of `listtransactions`. */
export interface CoreWalletEntry {
  txid: string;
  address?: string;
  category: "send" | "receive" | "generate" | "immature" | "orphan";
  amount: number;
  fee?: number;
  confirmations: number;
  blockheight?: number;
  blocktime?: number;
}

/**
 * Combine Bitcoin Core's per-output `listtransactions` rows into one entry
 * per transaction. Core lists payments to the wallet as `receive` rows and
 * payments out of it as `send` rows carrying the fee; change is left out.
 * A transaction that lost to a conflicting one (negative confirmations) is
 * dropped.
 */
export function classifyCoreEntries(
  entries: CoreWalletEntry[],
  wallet: ReadonlySet<string>,
): WalletTx[] {
  const byTxid = new Map<string, CoreWalletEntry[]>();
  entries.forEach((entry) => {
    byTxid.set(entry.txid, [...(byTxid.get(entry.txid) ?? []), entry]);
  });

  const result: WalletTx[] = [];
  byTxid.forEach((rows, txid) => {
    const [first] = rows;
    if (first.confirmations < 0 || first.category === "orphan") return;

    const received = rows
      .filter((r) => r.category !== "send")
      .reduce((sum, r) => sum + btcToSats(r.amount), 0);
    const sends = rows.filter((r) => r.category === "send");
    const external = sends.filter((r) => !r.address || !wallet.has(r.address));
    const sentSats = external.reduce((s, r) => s + btcToSats(-r.amount), 0);
    const feeRow = sends.find((r) => r.fee !== undefined);
    const feeSats = feeRow ? btcToSats(-(feeRow.fee as number)) : null;

    let direction: WalletTx["direction"] = "incoming";
    if (sends.length > 0) direction = sentSats > 0 ? "outgoing" : "self";

    result.push({
      txid,
      direction,
      amountSats: direction === "outgoing" ? sentSats : received,
      netSats:
        direction === "incoming" ? received : -(sentSats + (feeSats ?? 0)),
      feeSats: direction === "incoming" ? null : feeSats,
      confirmations: first.confirmations,
      blockHeight: first.blockheight,
      blockTime: first.blocktime,
      counterparty: external[0]?.address,
    });
  });
  return result;
}

/** One row of `listunspent`. */
interface CoreUnspent {
  txid: string;
  vout: number;
  address: string;
  amount: number;
  confirmations: number;
}

/** Call Bitcoin Core, surfacing its error message instead of axios'. */
export async function rpc<T>(
  node: NodeConfig,
  method: string,
  params: unknown[] = [],
  { wallet = false } = {},
): Promise<T> {
  const base = node.url.replace(/\/$/, "");
  const url = wallet
    ? `${base}/wallet/${encodeURIComponent(node.walletName)}`
    : base || "/";
  try {
    const response = await callBitcoind<T>(
      url,
      { username: node.username, password: node.password },
      method,
      params,
    );
    return response.result;
  } catch (error: any) {
    const rpcError = error?.response?.data?.error?.message;
    if (rpcError) throw new Error(`${method}: ${rpcError}`);
    if (error?.response?.status === 401) {
      throw new Error("The node rejected the RPC username or password");
    }
    throw new Error(
      `Could not reach the node at ${node.url} (${error?.message ?? error})`,
    );
  }
}

export function nodeChainSource(node: NodeConfig): ChainSource {
  const walletRpc = <T>(method: string, params: unknown[] = []) =>
    rpc<T>(node, method, params, { wallet: true });

  // Answers that hold for one sync; startSync clears them.
  let entries: Promise<CoreWalletEntry[]> | null = null;
  let unspent: Promise<CoreUnspent[]> | null = null;
  let used: Promise<Set<string>> | null = null;
  // Outputs never change, so each transaction is decoded only once.
  const outputsByTxid = new Map<string, string[]>();

  const once = <T>(load: () => Promise<T>, clear: () => void) => {
    const promise = load();
    promise.catch(clear);
    return promise;
  };
  const walletEntries = () =>
    (entries ??= once(
      () =>
        walletRpc<CoreWalletEntry[]>("listtransactions", [
          "*",
          100000,
          0,
          true,
        ]),
      () => (entries = null),
    ));
  const walletUnspent = () =>
    (unspent ??= once(
      () => walletRpc<CoreUnspent[]>("listunspent", [0, 9999999, [], true]),
      () => (unspent = null),
    ));

  /**
   * Every address any wallet transaction paid to, change included. Core's
   * listreceivedbyaddress would be one call, but it leaves out change
   * addresses, so the change branch would never look used.
   */
  const usedAddressSet = () =>
    (used ??= once(
      async () => {
        const [rows, coins] = await Promise.all([
          walletEntries(),
          walletUnspent(),
        ]);
        const txids = [...new Set(rows.map((r) => r.txid))];
        await mapLimit(
          txids.filter((txid) => !outputsByTxid.has(txid)),
          8,
          async (txid) => {
            const tx = await walletRpc<{
              decoded: { vout: Array<{ scriptPubKey: { address?: string } }> };
            }>("gettransaction", [txid, true, true]);
            outputsByTxid.set(
              txid,
              tx.decoded.vout.flatMap((o) =>
                o.scriptPubKey.address ? [o.scriptPubKey.address] : [],
              ),
            );
          },
        );
        return new Set([
          ...txids.flatMap((txid) => outputsByTxid.get(txid) ?? []),
          // A transaction paying only change has no listtransactions row.
          ...coins.map((c) => c.address),
        ]);
      },
      () => (used = null),
    ));

  return {
    startSync() {
      entries = null;
      unspent = null;
      used = null;
    },

    tipHeight: () => rpc<number>(node, "getblockcount"),

    async usedAddresses(addresses) {
      const all = await usedAddressSet();
      return new Set(addresses.filter((a) => all.has(a)));
    },

    async walletState(_usedAddresses, walletAddresses) {
      const [coins, rows] = await Promise.all([
        walletUnspent(),
        walletEntries(),
      ]);
      return {
        utxos: coins
          .filter((u) => walletAddresses.has(u.address))
          .map((u) => ({
            txid: u.txid,
            vout: u.vout,
            valueSats: btcToSats(u.amount),
            address: u.address,
            confirmations: u.confirmations,
          })),
        transactions: classifyCoreEntries(rows, walletAddresses),
      };
    },

    async transactionHex(txid) {
      const tx = await walletRpc<{ hex: string }>("gettransaction", [
        txid,
        true,
      ]);
      return tx.hex;
    },

    broadcast: (hex) => rpc<string>(node, "sendrawtransaction", [hex]),

    async feeRates() {
      // estimatesmartfee reports BTC/kvB; 1 BTC/kvB = 100,000 sat/vB.
      const estimate = async (blocks: number) => {
        try {
          const { feerate } = await rpc<{ feerate?: number }>(
            node,
            "estimatesmartfee",
            [blocks],
          );
          return atLeastOne((feerate ?? 0) * 1e5);
        } catch {
          return 1;
        }
      };
      const [fast, standard, slow] = await Promise.all([
        estimate(1),
        estimate(6),
        estimate(144),
      ]);
      return { fast, standard, slow };
    },
  };
}

/**
 * Make sure the node has a watch-only wallet tracking this multisig wallet:
 * load or create it, then import both branches' descriptors. With `rescan`,
 * the node scans the whole chain for past transactions, which can take a
 * long time on mainnet.
 */
export interface NodeDescriptor {
  desc: string;
  /** Change branch. */
  internal: boolean;
}

/** The descriptors of an xpub wallet's receive and change branches. */
export const branchDescriptors = (d: {
  receive: string;
  change: string;
}): NodeDescriptor[] => [
  { desc: d.receive, internal: false },
  { desc: d.change, internal: true },
];

export async function importWalletIntoNode(
  node: NodeConfig,
  descriptors: NodeDescriptor[],
  { rescan }: { rescan: boolean },
): Promise<void> {
  const loaded = await rpc<string[]>(node, "listwallets");
  if (!loaded.includes(node.walletName)) {
    try {
      await rpc(node, "loadwallet", [node.walletName]);
    } catch {
      // name, disable_private_keys, blank, passphrase, avoid_reuse, descriptors
      await rpc(node, "createwallet", [
        node.walletName,
        true,
        true,
        "",
        false,
        true,
      ]);
    }
  }

  const withChecksum = async (desc: string) =>
    (await rpc<{ descriptor: string }>(node, "getdescriptorinfo", [desc]))
      .descriptor;

  const requests = await Promise.all(
    descriptors.map(async ({ desc, internal }) => {
      // Only ranged descriptors (xpub/*) take a range and can be active;
      // a single address, like a P2MR vault's addr(), takes neither.
      const ranged = desc.includes("*");
      return {
        desc: await withChecksum(desc),
        ...(ranged ? { internal, active: true, range: [0, 1000] } : {}),
        timestamp: rescan ? 0 : "now",
      };
    }),
  );

  const results = await rpc<
    Array<{ success: boolean; error?: { message: string } }>
  >(node, "importdescriptors", [requests], { wallet: true });
  const failed = results.find((r) => !r.success);
  if (failed) {
    throw new Error(`importdescriptors: ${failed.error?.message ?? "failed"}`);
  }
}
