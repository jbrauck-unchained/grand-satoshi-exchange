import type { MultisigWalletConfig } from "@caravan/multisig";
import type { ChainSource } from "./chain";
import { CHANGE, RECEIVE, deriveAddresses, type Branch } from "./derivation";
import type { AddressState, WalletSnapshot } from "./types";

/** Unused addresses to look past the last used one, per BIP44. */
export const GAP_LIMIT = 20;

/**
 * Walk one branch until GAP_LIMIT addresses in a row have never been used.
 * Starts from what the previous sync knew, so a wallet that has grown past
 * the first window doesn't need several round trips every time.
 */
async function scanBranch(
  config: MultisigWalletConfig,
  source: ChainSource,
  branch: Branch,
  lastKnownUsed: number,
): Promise<AddressState[]> {
  const states: AddressState[] = [];
  let lastUsed = -1;
  let scanned = 0;
  let end = Math.max(lastKnownUsed + 1, 0) + GAP_LIMIT;

  while (scanned < end) {
    const batch = deriveAddresses(config, branch, scanned, end - scanned);
    const used = await source.usedAddresses(batch.map((a) => a.address));
    batch.forEach((a) => {
      const isUsed = used.has(a.address);
      if (isUsed) lastUsed = a.index;
      states.push({ ...a, used: isUsed });
    });
    scanned = end;
    end = Math.max(end, lastUsed + 1 + GAP_LIMIT);
  }
  return states;
}

const lastUsedIndex = (addresses: AddressState[] = [], branch: Branch) =>
  addresses.reduce(
    (max, a) => (a.branch === branch && a.used ? Math.max(max, a.index) : max),
    -1,
  );

/** Everything the wallet holds and has done, as of now. */
export async function syncWallet(
  config: MultisigWalletConfig,
  source: ChainSource,
  previous?: AddressState[],
): Promise<WalletSnapshot> {
  source.startSync?.();
  const tipHeight = await source.tipHeight();
  const [receive, change] = await Promise.all([
    scanBranch(config, source, RECEIVE, lastUsedIndex(previous, RECEIVE)),
    scanBranch(config, source, CHANGE, lastUsedIndex(previous, CHANGE)),
  ]);
  const addresses = [...receive, ...change];
  const walletAddresses = new Set(addresses.map((a) => a.address));
  const used = addresses.filter((a) => a.used).map((a) => a.address);

  const { utxos, transactions } = await source.walletState(
    used,
    walletAddresses,
    tipHeight,
  );

  return {
    tipHeight,
    addresses,
    utxos: utxos.sort(
      (a, b) => b.valueSats - a.valueSats || a.txid.localeCompare(b.txid),
    ),
    transactions: transactions.sort(byNewestFirst),
    syncedAt: Date.now(),
  };
}

/** Mempool first, then by block height, newest first. */
function byNewestFirst(
  a: { confirmations: number; blockHeight?: number },
  b: { confirmations: number; blockHeight?: number },
) {
  if (a.confirmations === 0 || b.confirmations === 0) {
    return a.confirmations - b.confirmations;
  }
  return (b.blockHeight ?? 0) - (a.blockHeight ?? 0);
}

export const firstUnused = (
  addresses: AddressState[],
  branch: Branch,
): AddressState | undefined =>
  addresses.find((a) => a.branch === branch && !a.used);

/** Sync a wallet with a single address, like a P2MR vault. */
export async function syncSingleAddress(
  address: string,
  source: ChainSource,
): Promise<WalletSnapshot> {
  source.startSync?.();
  const tipHeight = await source.tipHeight();
  const used = (await source.usedAddresses([address])).has(address);
  const { utxos, transactions } = await source.walletState(
    used ? [address] : [],
    new Set([address]),
    tipHeight,
  );
  return {
    tipHeight,
    addresses: [{ address, branch: RECEIVE, index: 0, used }],
    utxos: utxos.sort(
      (a, b) => b.valueSats - a.valueSats || a.txid.localeCompare(b.txid),
    ),
    transactions: transactions.sort(byNewestFirst),
    syncedAt: Date.now(),
  };
}
