/**
 * SHRINCSNET: a public signet running SHRINCSNET's prototype P2MR soft fork
 * (https://shrincsnet.com). Its explorer and faucet send no CORS headers, so
 * the app reaches them through the dev server (see vite.config.ts).
 */

import { sha256 } from "@noble/hashes/sha2";

export const SHRINCSNET = {
  name: "SHRINCSNET",
  hrp: "tb",
  /** Esplora/mempool API, proxied to https://mempool.shrincsnet.com/api */
  api: "/shrincsnet/api",
  /** The explorer's websocket, through the same proxy. */
  socket: "/shrincsnet/api/v1/ws",
  /** shrincsnet.com's feed of recent P2MR transactions, proxied. */
  feed: "/shrincsnet/site/api/p2mr/recent",
  /** Faucet API, proxied to https://faucet.shrincsnet.com/api */
  faucetApi: "/shrincsnet/faucet/api",
  explorer: "https://mempool.shrincsnet.com",
  faucetPage: "https://faucet.shrincsnet.com",
  home: "https://shrincsnet.com",
  /** P2MR is active from height 1; blocks come about every 150 seconds. */
  blockSeconds: 150,
  tripwireAddress:
    "tb1zd8qd9ha9sult899pgpjqd7lqwfnsjkta98djs533e084rcpuhhpqye7xhs",
} as const;

export const shrincsnetTxUrl = (txid: string) =>
  `${SHRINCSNET.explorer}/tx/${txid}`;
export const shrincsnetAddressUrl = (address: string) =>
  `${SHRINCSNET.explorer}/address/${address}`;

async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const text = await response.text();
  let body: any;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  if (!response.ok) {
    const message = typeof body === "object" && body?.error ? body.error : text;
    throw new Error(message || `HTTP ${response.status}`);
  }
  return body as T;
}

/** The node's `getp2mrtripwireinfo`, relayed by the explorer. */
export interface TripwireInfo {
  /** Whether the P2MR rules are active for the next block. */
  active: boolean;
  tripped: boolean;
  /** The block that tripped it. */
  height?: number;
  address: string;
}

export const fetchTripwire = () =>
  getJson<TripwireInfo>(`${SHRINCSNET.api}/v1/p2mr/tripwire`);

// ---------------------------------------------------------------------------
// Faucet: get a challenge, find a nonce whose sha256("<challenge>:<nonce>")
// has `bits` leading zero bits, then claim.
// ---------------------------------------------------------------------------

export interface FaucetChallenge {
  challenge: string;
  bits: number;
}

export function leadingZeroBits(digest: Uint8Array): number {
  let bits = 0;
  for (const byte of digest) {
    if (byte === 0) {
      bits += 8;
      continue;
    }
    return bits + Math.clz32(byte) - 24;
  }
  return bits;
}

/**
 * Find the nonce, yielding to the UI between batches. `onProgress` gets the
 * hashes tried so far; the expected number is 2^bits.
 */
export async function solveFaucetPow(
  { challenge, bits }: FaucetChallenge,
  onProgress?: (tried: number) => void,
  signal?: AbortSignal,
): Promise<string> {
  const encoder = new TextEncoder();
  const prefix = `${challenge}:`;
  const BATCH = 4096;
  for (let n = 0; ; n++) {
    const nonce = String(n);
    if (leadingZeroBits(sha256(encoder.encode(prefix + nonce))) >= bits) {
      return nonce;
    }
    if (n % BATCH === BATCH - 1) {
      if (signal?.aborted) throw new Error("Stopped");
      onProgress?.(n + 1);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
}

export const DEFAULT_FAUCET_SATS = 10_000_000;

export async function claimFromFaucet(
  address: string,
  sats = DEFAULT_FAUCET_SATS,
  onProgress?: (stage: "challenge" | "work" | "claim", tried?: number) => void,
  signal?: AbortSignal,
): Promise<string> {
  onProgress?.("challenge");
  const challenge = await getJson<FaucetChallenge>(
    `${SHRINCSNET.faucetApi}/challenge`,
  );
  const nonce = await solveFaucetPow(
    challenge,
    (tried) => onProgress?.("work", tried),
    signal,
  );
  onProgress?.("claim");
  const { txid } = await getJson<{ txid: string }>(
    `${SHRINCSNET.faucetApi}/claim`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        address,
        sats,
        challenge: challenge.challenge,
        nonce,
      }),
    },
  );
  return txid;
}
