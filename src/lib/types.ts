import type { Branch } from "./derivation";

/** An unspent output held by the wallet. */
export interface Utxo {
  txid: string;
  vout: number;
  valueSats: number;
  address: string;
  /** 0 while in the mempool. */
  confirmations: number;
}

export type TxDirection = "incoming" | "outgoing" | "self";

/** A transaction that touches the wallet, seen from the wallet's side. */
export interface WalletTx {
  txid: string;
  direction: TxDirection;
  /**
   * The headline amount: what was received (incoming), what was paid to
   * others (outgoing), or what moved between the wallet's own addresses
   * (self).
   */
  amountSats: number;
  /** The change in wallet balance, fee included. */
  netSats: number;
  feeSats: number | null;
  /** 0 while in the mempool. */
  confirmations: number;
  blockHeight?: number;
  /** Unix seconds. */
  blockTime?: number;
  /** First recipient outside the wallet, for outgoing transactions. */
  counterparty?: string;
}

export interface AddressState {
  address: string;
  branch: Branch;
  index: number;
  /** Has ever received funds, even if since spent. */
  used: boolean;
}

/** Everything one sync learns about the wallet. */
export interface WalletSnapshot {
  tipHeight: number;
  addresses: AddressState[];
  utxos: Utxo[];
  transactions: WalletTx[];
  /** Unix milliseconds. */
  syncedAt: number;
}
