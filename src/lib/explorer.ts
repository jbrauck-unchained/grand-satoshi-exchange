import { Network } from "@caravan/bitcoin";
import { shrincsnetTxUrl } from "./shrincsnet";

/**
 * The explorer page of a transaction: SHRINCSNET's own on that network,
 * mempool.space otherwise, and null on regtest, which has none.
 */
export function explorerTxUrl(
  network: Network,
  txid: string,
  backend?: string,
): string | null {
  if (backend === "shrincsnet") return shrincsnetTxUrl(txid);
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
