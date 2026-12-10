// @vitest-environment node
import { describe, expect, it } from "vitest";
import { HDKey } from "@scure/bip32";
import { secp256k1 } from "@noble/curves/secp256k1";
import { Network, networkData } from "@caravan/bitcoin";
import { Psbt, Transaction, address, payments } from "bitcoinjs-lib-v6";
import {
  CHANGE,
  RECEIVE,
  deriveAddresses,
  walletDescriptors,
} from "./derivation";
import {
  DUST_SATS,
  buildPsbt,
  countSignatures,
  estimateFee,
  finalizeTransaction,
  multisigFeeEstimator,
  planSpend,
  type SpendRequest,
} from "./spend";
import {
  TEST_ACCOUNT as ACCOUNT,
  TEST_ROOTS as roots,
  signAs,
  testWalletConfig,
} from "./testWallet";
import type { AddressState, Utxo } from "./types";

const network = networkData(Network.REGTEST);
const config = testWalletConfig();

const addresses: AddressState[] = [
  ...deriveAddresses(config, RECEIVE, 0, 3),
  ...deriveAddresses(config, CHANGE, 0, 3),
].map((a) => ({ ...a, used: a.branch === RECEIVE && a.index === 0 }));
const [receive0] = addresses;
const change0 = addresses.find((a) => a.branch === CHANGE && a.index === 0)!;

/** A transaction paying `sats` to the wallet's first receive address. */
function fundingTx(sats: number) {
  const tx = new Transaction();
  tx.addInput(Buffer.alloc(32, 7), 0);
  tx.addOutput(address.toOutputScript(receive0.address, network), sats);
  return tx;
}

const coin = (txid: string, valueSats: number, confirmations = 1): Utxo => ({
  txid,
  vout: 0,
  valueSats,
  address: receive0.address,
  confirmations,
});

// Somewhere outside the wallet.
const elsewhere = payments.p2wpkh({
  pubkey: Buffer.from(
    HDKey.fromMasterSeed(new Uint8Array(32).fill(9)).publicKey!,
  ),
  network,
}).address!;

describe("derivation", () => {
  it("derives the same P2WSH address as a sortedmulti script", () => {
    const pubkeys = roots
      .map((r) => Buffer.from(r.derive(`${ACCOUNT}/0/0`).publicKey!))
      .sort(Buffer.compare);
    const expected = payments.p2wsh({
      redeem: payments.p2ms({ m: 2, pubkeys, network }),
      network,
    }).address;
    expect(receive0.address).toBe(expected);
    expect(receive0.address.startsWith("bcrt1q")).toBe(true);
  });

  it("describes both branches for Bitcoin Core", () => {
    const { receive, change } = walletDescriptors(config);
    expect(receive).toMatch(
      /^wsh\(sortedmulti\(2,\[[0-9a-f]{8}\/48'\/1'\/0'\/2'\]tpub/,
    );
    expect(receive).toContain("/0/*");
    expect(change).toContain("/1/*");
  });
});

describe("planSpend", () => {
  const base: Omit<SpendRequest, "coins" | "amountSats"> = {
    useAll: false,
    destination: elsewhere,
    feeRate: 2,
  };

  it("returns change when it's worth an output", () => {
    const plan = planSpend(multisigFeeEstimator(config), {
      ...base,
      coins: [coin("aa".repeat(32), 100_000)],
      amountSats: 40_000,
    });
    expect(plan.feeSats).toBe(estimateFee(config, 1, 2, 2));
    expect(plan.amountSats + plan.feeSats + plan.changeSats).toBe(100_000);
    expect(plan.changeSats).toBeGreaterThan(DUST_SATS);
  });

  it("gives dust change to the fee instead", () => {
    const fee = estimateFee(config, 1, 1, 2);
    const plan = planSpend(multisigFeeEstimator(config), {
      ...base,
      coins: [coin("aa".repeat(32), 50_000)],
      amountSats: 50_000 - fee - 100,
    });
    expect(plan.changeSats).toBe(0);
    expect(plan.feeSats).toBe(fee + 100);
  });

  it("sweeps everything with max", () => {
    const coins = [
      coin("aa".repeat(32), 30_000),
      coin("bb".repeat(32), 20_000),
    ];
    const plan = planSpend(multisigFeeEstimator(config), {
      ...base,
      coins,
      amountSats: "max",
    });
    expect(plan.inputs).toHaveLength(2);
    expect(plan.changeSats).toBe(0);
    expect(plan.amountSats).toBe(50_000 - estimateFee(config, 2, 1, 2));
  });

  it("picks confirmed coins first, largest first", () => {
    const coins = [
      coin("01".repeat(32), 500_000, 0),
      coin("02".repeat(32), 20_000),
      coin("03".repeat(32), 90_000),
    ];
    const plan = planSpend(multisigFeeEstimator(config), {
      ...base,
      coins,
      amountSats: 50_000,
    });
    expect(plan.inputs.map((c) => c.txid)).toEqual(["03".repeat(32)]);
  });

  it("spends exactly the coins the player picked", () => {
    const coins = [
      coin("02".repeat(32), 20_000),
      coin("03".repeat(32), 90_000),
    ];
    const plan = planSpend(multisigFeeEstimator(config), {
      ...base,
      coins,
      useAll: true,
      amountSats: 10_000,
    });
    expect(plan.inputs).toHaveLength(2);
  });

  it("refuses when the coins can't cover the amount and fee", () => {
    expect(() =>
      planSpend(multisigFeeEstimator(config), {
        ...base,
        coins: [coin("aa".repeat(32), 10_000)],
        amountSats: 9_900,
      }),
    ).toThrow(/Not enough/);
  });
});

describe("PSBT round trip", () => {
  it("builds, signs with 2 of 3 keys, and finalizes a valid transaction", async () => {
    const funding = fundingTx(100_000);
    const plan = planSpend(multisigFeeEstimator(config), {
      coins: [coin(funding.getId(), 100_000)],
      useAll: false,
      destination: elsewhere,
      amountSats: 40_000,
      feeRate: 2,
    });
    const unsigned = await buildPsbt(config, plan, change0, addresses, {
      transactionHex: async () => funding.toHex(),
    });

    // Hardware wallets need every cosigner's derivation on inputs and change.
    const parsed = Psbt.fromBase64(unsigned, { network });
    expect(parsed.data.inputs[0].bip32Derivation).toHaveLength(3);
    expect(parsed.data.inputs[0].witnessScript).toBeDefined();
    expect(parsed.data.outputs[1].bip32Derivation).toHaveLength(3);
    expect(parsed.data.globalMap.globalXpub).toHaveLength(3);

    const first = signAs(roots[0], unsigned);
    const third = signAs(roots[2], unsigned);
    expect(countSignatures([first])).toBe(1);
    expect(countSignatures([first, third])).toBe(2);

    const combined = Psbt.fromBase64(unsigned, { network });
    combined.combine(Psbt.fromBase64(first), Psbt.fromBase64(third));
    expect(
      combined.validateSignaturesOfAllInputs((pubkey, hash, signature) =>
        secp256k1.verify(signature, hash, pubkey),
      ),
    ).toBe(true);

    const { hex, txid } = finalizeTransaction(unsigned, [first, third]);
    const tx = Transaction.fromHex(hex);
    expect(tx.getId()).toBe(txid);
    expect(tx.ins[0].hash.reverse().toString("hex")).toBe(funding.getId());
    expect(tx.outs.map((o) => o.value)).toEqual([40_000, plan.changeSats]);
    expect(address.fromOutputScript(tx.outs[1].script, network)).toBe(
      change0.address,
    );
    // OP_0, two signatures, witness script
    expect(tx.ins[0].witness).toHaveLength(4);
    // The fee estimate covers the real size at the requested rate.
    expect(plan.feeSats / tx.virtualSize()).toBeGreaterThanOrEqual(2);
  });

  it("refuses to finalize with too few signatures", async () => {
    const funding = fundingTx(100_000);
    const plan = planSpend(multisigFeeEstimator(config), {
      coins: [coin(funding.getId(), 100_000)],
      useAll: false,
      destination: elsewhere,
      amountSats: 40_000,
      feeRate: 2,
    });
    const unsigned = await buildPsbt(config, plan, change0, addresses, {
      transactionHex: async () => funding.toHex(),
    });
    expect(() =>
      finalizeTransaction(unsigned, [signAs(roots[1], unsigned)]),
    ).toThrow(/Not enough valid signatures/);
  });
});
