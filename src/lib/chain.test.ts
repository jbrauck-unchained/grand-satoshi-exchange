// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  classifyCoreEntries,
  classifyEsploraTx,
  type ChainSource,
  type CoreWalletEntry,
  type EsploraTx,
} from "./chain";
import { GAP_LIMIT, syncWallet } from "./sync";
import { deriveAddresses, RECEIVE, CHANGE } from "./derivation";
import type { MultisigWalletConfig } from "@caravan/multisig";
import { TEST_FIXTURES, Network } from "@caravan/bitcoin";

const wallet = new Set(["w1", "w2", "change"]);

const esplora = (
  vin: Array<[string, number]>,
  vout: Array<[string, number]>,
  status: EsploraTx["status"] = { confirmed: true, block_height: 100 },
): EsploraTx => ({
  txid: "t",
  fee: 200,
  status,
  vin: vin.map(([a, value]) => ({
    prevout: { scriptpubkey_address: a, value },
  })),
  vout: vout.map(([a, value]) => ({ scriptpubkey_address: a, value })),
});

describe("classifyEsploraTx", () => {
  it("sees a payment in as incoming", () => {
    const tx = classifyEsploraTx(
      esplora(
        [["them", 60_000]],
        [
          ["w1", 50_000],
          ["them2", 9_800],
        ],
      ),
      wallet,
      101,
    );
    expect(tx).toMatchObject({
      direction: "incoming",
      amountSats: 50_000,
      netSats: 50_000,
      feeSats: null,
      confirmations: 2,
    });
  });

  it("sees a payment out with change as outgoing", () => {
    const tx = classifyEsploraTx(
      esplora(
        [["w1", 100_000]],
        [
          ["them", 40_000],
          ["change", 59_800],
        ],
        {
          confirmed: false,
        },
      ),
      wallet,
      101,
    );
    expect(tx).toMatchObject({
      direction: "outgoing",
      amountSats: 40_000,
      netSats: -40_200,
      feeSats: 200,
      confirmations: 0,
      counterparty: "them",
    });
  });

  it("sees a move between wallet addresses as self", () => {
    const tx = classifyEsploraTx(
      esplora([["w1", 100_000]], [["w2", 99_800]]),
      wallet,
      100,
    );
    expect(tx).toMatchObject({ direction: "self", amountSats: 99_800 });
  });
});

describe("classifyCoreEntries", () => {
  const row = (r: Partial<CoreWalletEntry>): CoreWalletEntry => ({
    txid: "t",
    category: "receive",
    amount: 0,
    confirmations: 1,
    blockheight: 100,
    ...r,
  });

  it("combines rows per transaction", () => {
    const [incoming, outgoing] = classifyCoreEntries(
      [
        row({ txid: "in", address: "w1", amount: 0.0005 }),
        row({
          txid: "out",
          category: "send",
          address: "them",
          amount: -0.0004,
          fee: -0.000002,
          confirmations: 0,
        }),
      ],
      wallet,
    );
    expect(incoming).toMatchObject({
      txid: "in",
      direction: "incoming",
      amountSats: 50_000,
    });
    expect(outgoing).toMatchObject({
      txid: "out",
      direction: "outgoing",
      amountSats: 40_000,
      feeSats: 200,
      netSats: -40_200,
      confirmations: 0,
      counterparty: "them",
    });
  });

  it("treats a send to the wallet's own address as self", () => {
    const [tx] = classifyCoreEntries(
      [
        row({
          category: "send",
          address: "w2",
          amount: -0.001,
          fee: -0.000002,
        }),
        row({ category: "receive", address: "w2", amount: 0.001 }),
      ],
      wallet,
    );
    expect(tx.direction).toBe("self");
  });

  it("drops transactions that lost to a conflict", () => {
    expect(
      classifyCoreEntries(
        [row({ address: "w1", amount: 1, confirmations: -1 })],
        wallet,
      ),
    ).toEqual([]);
  });
});

describe("syncWallet gap limit", () => {
  const node = (TEST_FIXTURES.keys.open_source.nodes as Record<string, any>)[
    "m/48'/1'/100'/2'"
  ];
  const config: MultisigWalletConfig = {
    addressType: "P2WSH",
    network: Network.TESTNET,
    quorum: { requiredSigners: 1, totalSigners: 1 },
    extendedPublicKeys: [
      {
        xfp: node.open_source.rootFingerprint,
        bip32Path: node.open_source.path,
        xpub: node.open_source.base58String,
      },
    ],
  };

  const fakeSource = (used: string[]): ChainSource => ({
    tipHeight: async () => 100,
    usedAddresses: async (addrs) =>
      new Set(addrs.filter((a) => used.includes(a))),
    walletState: async () => ({ utxos: [], transactions: [] }),
    transactionHex: async () => "",
    broadcast: async () => "",
    feeRates: async () => ({ fast: 1, standard: 1, slow: 1 }),
  });

  it("keeps scanning while used addresses are within the gap", async () => {
    const receive = deriveAddresses(config, RECEIVE, 0, 40);
    const used = [receive[0], receive[15], receive[30]].map((a) => a.address);
    const snapshot = await syncWallet(config, fakeSource(used));

    const scanned = snapshot.addresses.filter((a) => a.branch === RECEIVE);
    expect(scanned).toHaveLength(30 + 1 + GAP_LIMIT);
    expect(scanned.filter((a) => a.used).map((a) => a.index)).toEqual([
      0, 15, 30,
    ]);
    expect(snapshot.addresses.filter((a) => a.branch === CHANGE)).toHaveLength(
      GAP_LIMIT,
    );
  });
});
