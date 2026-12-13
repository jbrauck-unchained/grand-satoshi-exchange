// @vitest-environment node
import { describe, expect, it } from "vitest";
import { Network } from "@caravan/bitcoin";
import vectors from "./__fixtures__/p2mr_hybrid_secp256k1_vectors.json";
import { BumpError, INCREMENTAL_RELAY_FEE, planReplacement } from "./bump";
import { LEAF_VERSION_ECC, LEAF_VERSION_PQC, MrPolicy } from "./policy";

// A 2-of-3 stronghold: three SHRINCS keys and three P-521 keys.
const shrincs = [0, 1, 2].map((i) => {
  const k = Buffer.from(vectors.keys.shrincs_pubkey, "hex");
  k[47] ^= i;
  return k.toString("hex");
});
const p521 = [0, 1, 2].map((i) => {
  const k = Buffer.from(vectors.keys.p521_pubkey, "hex");
  k[65] ^= i;
  return k.toString("hex");
});
const policy = new MrPolicy(
  `mr({multi_mr(2,${shrincs.map((k) => `shrincs(${k})`).join(",")}),multi_mr(2,${p521
    .map((k) => `p521(${k})`)
    .join(",")})})`,
);
const VAULT = policy.address("tb");
const ecc = policy.leaves.findIndex((l) => l.leafVersion === LEAF_VERSION_ECC);
const pqc = policy.leaves.findIndex((l) => l.leafVersion === LEAF_VERSION_PQC);

/** Like the stuck spend: 10M in, 5M paid, change back, 1 sat/vB. */
const stuck = (overrides: Partial<{ change: number; fee: number }> = {}) => {
  const fee = overrides.fee ?? 3084;
  const change = overrides.change ?? 10_000_000 - 5_000_000 - fee;
  const paid = 10_000_000 - change - fee;
  return {
    txid: "62".repeat(32),
    fee,
    weight: 12288,
    status: { confirmed: false },
    vin: [
      {
        txid: "c9".repeat(32),
        vout: 1,
        prevout: { scriptpubkey_address: VAULT, value: 10_000_000 },
      },
    ],
    vout: [
      {
        scriptpubkey_address: "tb1qp6227vn3a92tx993jz0t4y23enaafvvz2q0xnl",
        value: paid,
      },
      { scriptpubkey_address: VAULT, value: change },
    ],
  };
};

const plan = (leafIndex: number, targetRate: number, original = stuck()) =>
  planReplacement({
    original,
    policy,
    vaultAddress: VAULT,
    leafIndex,
    targetRate,
    network: Network.SIGNET,
  });

describe("planReplacement", () => {
  it("replaces through the small leaf for little more than the old fee", () => {
    const r = plan(ecc, 3);
    // Core's floor: the old fee plus 1 sat/vB of the replacement's own size.
    expect(r.feeSats).toBe(3084 + INCREMENTAL_RELAY_FEE * r.vsize);
    expect(r.vsize).toBeLessThan(300);
    expect(r.feeRate).toBeGreaterThan(10);
    expect(r.outputs[0]).toEqual({
      address: "tb1qp6227vn3a92tx993jz0t4y23enaafvvz2q0xnl",
      valueSats: 5_000_000,
    });
    expect(r.changeSats).toBe(10_000_000 - 5_000_000 - r.feeSats);
    expect(r.inputs).toEqual([
      { txid: "c9".repeat(32), vout: 1, valueSats: 10_000_000 },
    ]);
  });

  it("pays the target rate when that's above the floor", () => {
    const r = plan(pqc, 3);
    expect(r.vsize).toBeGreaterThan(3000);
    expect(r.feeSats).toBe(Math.ceil(3 * r.vsize));
    expect(r.feeSats).toBeGreaterThanOrEqual(3084 + r.vsize);
  });

  it("gives dust-sized change to the fee", () => {
    // 600 sats of change, less the extra fee, is below the dust limit.
    const r = plan(ecc, 3, stuck({ change: 600 }));
    expect(r.outputs).toHaveLength(1);
    expect(r.changeSats).toBe(0);
    expect(r.feeSats).toBe(3084 + 600);
    expect(r.feeSats).toBeGreaterThanOrEqual(3084 + r.vsize);
  });

  it("refuses what it can't rebuild", () => {
    const noChange = stuck();
    noChange.vout = [noChange.vout[0]];
    expect(() => plan(ecc, 3, noChange)).toThrow(/no change/);
    const foreign = stuck();
    foreign.vin[0].prevout.scriptpubkey_address = "tb1qsomeoneelse";
    expect(() => plan(ecc, 3, foreign)).toThrow(BumpError);
    const mined = { ...stuck(), status: { confirmed: true } };
    expect(() => plan(ecc, 3, mined)).toThrow(/already mined/);
  });
});
