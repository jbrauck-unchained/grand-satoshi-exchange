import { Network } from "@caravan/bitcoin";

/** mempool.space page for a transaction; null on regtest, which has none. */
export function explorerTxUrl(network: Network, txid: string): string | null {
  switch (network) {
    case Network.MAINNET:
      return `https://mempool.space/tx/${txid}`;
    case Network.TESTNET:
      return `https://mempool.space/testnet/tx/${txid}`;
    case Network.SIGNET:
      return `https://mempool.space/signet/tx/${txid}`;
    default:
      return null;
  }
}
