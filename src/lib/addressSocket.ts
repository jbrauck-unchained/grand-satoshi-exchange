/**
 * Live activity for one address from a mempool explorer's websocket
 * (`track-address`). The explorer matches each new mempool transaction and
 * each new block against tracked addresses in memory, so this keeps
 * working when its address index doesn't.
 */

import type { EsploraTx } from "./chain";

export interface AddressSocketHandlers {
  /** New transactions: from the mempool, or from a new block if `confirmed`. */
  onTransactions(txs: EsploraTx[], confirmed: boolean): void;
  /** Transactions that left the mempool unmined (replaced or evicted). */
  onRemoved?(txs: EsploraTx[]): void;
  onStatus?(connected: boolean): void;
}

type SocketLike = Pick<WebSocket, "send" | "close"> & {
  onopen: ((e: unknown) => void) | null;
  onmessage: ((e: { data: unknown }) => void) | null;
  onclose: ((e: unknown) => void) | null;
  onerror: ((e: unknown) => void) | null;
};
export type SocketFactory = (url: string) => SocketLike;

const PING_MS = 25_000; // under nginx's 60-second idle timeout
const MAX_BACKOFF_MS = 30_000;

const defaultFactory: SocketFactory | null =
  typeof WebSocket === "undefined"
    ? null
    : (url) => new WebSocket(url) as unknown as SocketLike;

/** Start tracking; returns a function that stops it. */
export function trackAddress(
  url: string,
  address: string,
  handlers: AddressSocketHandlers,
  factory: SocketFactory | null = defaultFactory,
): () => void {
  if (!factory) return () => undefined;
  let socket: SocketLike | null = null;
  let ping: ReturnType<typeof setInterval> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;
  let stopped = false;

  const connect = () => {
    socket = factory(url);
    socket.onopen = () => {
      failures = 0;
      socket?.send(JSON.stringify({ "track-address": address }));
      ping = setInterval(
        () => socket?.send(JSON.stringify({ action: "ping" })),
        PING_MS,
      );
      handlers.onStatus?.(true);
    };
    socket.onmessage = (event) => {
      let data: Record<string, unknown>;
      try {
        data = JSON.parse(String(event.data));
      } catch {
        return;
      }
      const list = (key: string) =>
        Array.isArray(data[key]) ? (data[key] as EsploraTx[]) : [];
      const mempool = list("address-transactions");
      const mined = list("block-transactions");
      const removed = list("address-removed-transactions");
      if (mempool.length) handlers.onTransactions(mempool, false);
      if (mined.length) handlers.onTransactions(mined, true);
      if (removed.length) handlers.onRemoved?.(removed);
    };
    socket.onclose = () => {
      clearInterval(ping);
      handlers.onStatus?.(false);
      if (stopped) return;
      failures += 1;
      retry = setTimeout(
        connect,
        Math.min(MAX_BACKOFF_MS, 1000 * 2 ** Math.min(failures, 5)),
      );
    };
    socket.onerror = () => socket?.close();
  };

  connect();
  return () => {
    stopped = true;
    clearInterval(ping);
    clearTimeout(retry);
    socket?.close();
  };
}
