// @vitest-environment node
import { describe, expect, it } from "vitest";
import { blockScanChainSource, unspentOutputs } from "./blockScan";
import type { EsploraTransport, EsploraTx } from "./chain";
import { syncSingleAddress } from "./sync";

const ME = "tb1zvault";

let counter = 0;
const tx = (
  vin: Array<{ txid?: string; vout?: number; address: string; value: number }>,
  vout: Array<{ address: string; value: number }>,
  height?: number,
): EsploraTx => ({
  txid: (++counter).toString(16).padStart(64, "0"),
  fee: 100,
  status: height
    ? { confirmed: true, block_height: height }
    : { confirmed: false },
  vin: vin.map((i) => ({
    txid: i.txid,
    vout: i.vout,
    prevout: { scriptpubkey_address: i.address, value: i.value },
  })),
  vout: vout.map((o) => ({ scriptpubkey_address: o.address, value: o.value })),
});

const noise = (n: number, height?: number) =>
  Array.from({ length: n }, () =>
    tx(
      [{ address: "tb1qother", value: 1000 }],
      [{ address: "tb1qelse", value: 900 }],
      height,
    ),
  );

/** An explorer over a list of blocks (heights from 1) and a mempool. */
function fakeExplorer(blocks: EsploraTx[][], mempool: EsploraTx[] = []) {
  const hashes = blocks.map((_, i) => `hash-${i + 1}`);
  const all = () =>
    new Map([...blocks.flat(), ...mempool].map((t) => [t.txid, t]));
  let requests = 0;
  const transport: EsploraTransport = {
    fees: "mempool",
    post: async () => "",
    get: async <T>(path: string): Promise<T> => {
      requests++;
      let m: RegExpExecArray | null;
      if (path === "/blocks/tip/height") return blocks.length as T;
      if ((m = /^\/block-height\/(\d+)$/.exec(path)))
        return hashes[Number(m[1]) - 1] as T;
      if ((m = /^\/block\/([\w-]+)$/.exec(path))) {
        return { tx_count: blocks[hashes.indexOf(m[1])].length } as T;
      }
      if ((m = /^\/block\/([\w-]+)\/txs\/(\d+)$/.exec(path))) {
        const start = Number(m[2]);
        return blocks[hashes.indexOf(m[1])].slice(start, start + 25) as T;
      }
      if (path === "/mempool/txids") return mempool.map((t) => t.txid) as T;
      if ((m = /^\/tx\/(\w+)$/.exec(path))) return all().get(m[1]) as T;
      throw new Error(`fake explorer: ${path}`);
    },
  };
  return {
    transport,
    blocks,
    hashes,
    mempool,
    requests: () => requests,
  };
}

describe("block scan", () => {
  it("finds the vault's coins inside paged blocks, minus what it spent", async () => {
    const funding = tx(
      [{ address: "tb1qfaucet", value: 1_000_100 }],
      [{ address: ME, value: 1_000_000 }],
      3,
    );
    const spend = tx(
      [{ txid: funding.txid, vout: 0, address: ME, value: 1_000_000 }],
      [
        { address: "tb1qshop", value: 300_000 },
        { address: ME, value: 699_900 },
      ],
      5,
    );
    // Block 3 has 30 transactions: the funding one is on the second page.
    const explorer = fakeExplorer([
      noise(1, 1),
      noise(1, 2),
      [...noise(27, 3), funding, ...noise(2, 3)],
      noise(4, 4),
      [spend],
      noise(1, 6),
    ]);
    const source = blockScanChainSource(explorer.transport, ME, 2);
    const snapshot = await syncSingleAddress(ME, source);

    expect(snapshot.utxos).toEqual([
      {
        txid: spend.txid,
        vout: 1,
        valueSats: 699_900,
        address: ME,
        confirmations: 2,
      },
    ]);
    expect(
      snapshot.transactions.map((t) => [t.direction, t.amountSats]),
    ).toEqual([
      ["outgoing", 300_000],
      ["incoming", 1_000_000],
    ]);
    expect(snapshot.addresses[0].used).toBe(true);
  });

  it("skips the mempool backlog but catches new arrivals and watched transactions", async () => {
    const backlog = tx(
      [{ address: "tb1qx", value: 60_000 }],
      [{ address: ME, value: 50_000 }],
    );
    const watchedOld = tx(
      [{ address: "tb1qfaucet", value: 80_000 }],
      [{ address: ME, value: 70_000 }],
    );
    const explorer = fakeExplorer([noise(1, 1)], [backlog, watchedOld]);
    const source = blockScanChainSource(explorer.transport, ME, 1);
    source.watch?.(watchedOld.txid);

    let snapshot = await syncSingleAddress(ME, source);
    expect(snapshot.transactions.map((t) => t.txid)).toEqual([watchedOld.txid]);
    expect(snapshot.transactions[0].confirmations).toBe(0);

    const arrival = tx(
      [{ address: "tb1qy", value: 25_000 }],
      [{ address: ME, value: 20_000 }],
    );
    explorer.mempool.push(arrival);
    snapshot = await syncSingleAddress(ME, source);
    expect(new Set(snapshot.transactions.map((t) => t.txid))).toEqual(
      new Set([watchedOld.txid, arrival.txid]),
    );

    // The arrival gets mined: it leaves the mempool and the scan files it.
    explorer.mempool.splice(explorer.mempool.indexOf(arrival), 1);
    arrival.status = { confirmed: true, block_height: 2 };
    explorer.blocks.push([arrival]);
    explorer.hashes.push("hash-2");
    snapshot = await syncSingleAddress(ME, source);
    const mined = snapshot.transactions.find((t) => t.txid === arrival.txid);
    expect(mined?.confirmations).toBe(1);
  });

  it("rereads recent blocks after a reorg", async () => {
    const paid = tx(
      [{ address: "tb1qx", value: 11_000 }],
      [{ address: ME, value: 10_000 }],
      3,
    );
    const explorer = fakeExplorer([noise(1, 1), noise(1, 2), [paid]]);
    const source = blockScanChainSource(explorer.transport, ME, 1);
    expect((await syncSingleAddress(ME, source)).utxos).toHaveLength(1);

    // Block 3 is replaced by one without the payment.
    explorer.blocks[2] = noise(1, 3);
    explorer.hashes[2] = "hash-3-reorg";
    expect((await syncSingleAddress(ME, source)).utxos).toHaveLength(0);
  });

  it("reads big ranges over several syncs", async () => {
    // 20 blocks of 400 transactions: 320 pages, more than one sync reads.
    const explorer = fakeExplorer(
      Array.from({ length: 20 }, (_, i) => noise(400, i + 1)),
    );
    const progress: number[] = [];
    const source = blockScanChainSource(explorer.transport, ME, 1, (p) =>
      progress.push(p.scannedTo),
    );
    await syncSingleAddress(ME, source);
    const afterFirst = progress[progress.length - 1];
    expect(afterFirst).toBeLessThan(20);
    await syncSingleAddress(ME, source);
    expect(progress[progress.length - 1]).toBe(20);
  });

  it("starts from recent blocks when the birth height is unknown", async () => {
    const old = tx(
      [{ address: "tb1qx", value: 6000 }],
      [{ address: ME, value: 5000 }],
      2,
    );
    const explorer = fakeExplorer([
      noise(1, 1),
      [old],
      ...Array.from({ length: 40 }, (_, i) => noise(1, i + 3)),
    ]);
    const source = blockScanChainSource(explorer.transport, ME, 0);
    const snapshot = await syncSingleAddress(ME, source);
    // Block 2 is more than 30 blocks back: out of the default window.
    expect(snapshot.utxos).toHaveLength(0);
  });
});

describe("unspentOutputs", () => {
  it("counts confirmations from the tip and treats mempool coins as 0", () => {
    const confirmed = tx(
      [{ address: "a", value: 2 }],
      [{ address: ME, value: 1 }],
      10,
    );
    const pending = tx(
      [{ address: "a", value: 4 }],
      [{ address: ME, value: 3 }],
    );
    expect(
      unspentOutputs([confirmed, pending], ME, 12).map((u) => u.confirmations),
    ).toEqual([3, 0]);
  });
});
