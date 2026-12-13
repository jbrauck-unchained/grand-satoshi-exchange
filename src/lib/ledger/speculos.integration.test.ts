// @vitest-environment node
/**
 * GSE's device client against SHRINCSNET's P2MR Ledger app in Speculos.
 * Skipped unless GSE_SPECULOS_URL points at the emulator's API, e.g.
 *
 *   GSE_SPECULOS_URL=http://127.0.0.1:5050 npx vitest run speculos.integration
 */
import { describe, expect, it } from "vitest";
import { Network } from "@caravan/bitcoin";
import { Transaction } from "bitcoinjs-lib-v6";
import { LEAF_VERSION_ECC, LEAF_VERSION_PQC, MrPolicy } from "../p2mr/policy";
import {
  buildP2mrPsbt,
  collectSignatures,
  countLeafSignatures,
  finalizeP2mr,
} from "../p2mr/psbt";
import { vaultAddress, type P2mrWalletConfig } from "../p2mr/wallet";
import { LedgerP2mrClient } from "./client";
import { autoApprove, speculosTransport } from "./speculos";
import {
  readDeviceKeys,
  signWithDevice,
  walletPolicyOf,
  type DeviceKeys,
} from "./vaultDevice";

const URL = process.env.GSE_SPECULOS_URL;
const suite = URL ? describe : describe.skip;

suite("P2MR vault on the emulated device", () => {
  const client = new LedgerP2mrClient(speculosTransport(URL));
  const keys: DeviceKeys[] = [];
  let config: P2mrWalletConfig;

  it("reads three cosigners' keys from the device", async () => {
    const app = await client.getAppAndVersion();
    expect(app.name).toBe("Bitcoin Test");
    const started = Date.now();
    for (const account of [0, 1, 2])
      keys.push(await readDeviceKeys(client, account));
    console.log(
      `keys for 3 accounts in ${Math.round((Date.now() - started) / 1000)}s`,
    );
    keys.forEach((k, i) => {
      expect(k.shrincs).toMatch(
        new RegExp(`^\\[${k.fingerprint}/360'/1'/${i}'/0'\\][0-9a-f]{96}$`),
      );
      expect(k.p521).toMatch(/\/1'\][0-9a-f]{132}$/);
      expect(k.secp).toMatch(/\/2'\][0-9a-f]{64}$/);
    });
    // Different accounts, different keys.
    expect(new Set(keys.map((k) => k.shrincs)).size).toBe(3);
  }, 600_000);

  it("registers a 2-of-3 vault and derives the same address as GSE", async () => {
    const policy = new MrPolicy(
      `mr({multi_mr(2,${keys.map((k) => `shrincs(${k.shrincs})`).join(",")}),multi_mr(2,${keys
        .map((k) => `p521(${k.p521})`)
        .join(",")})})`,
    );
    config = {
      kind: "p2mr",
      name: "GSE emulator vault",
      network: Network.SIGNET,
      descriptorTemplate: policy.template,
      keysInfo: policy.keysInfo,
    };
    const { hmac } = await autoApprove(
      client.registerWallet(walletPolicyOf(config)),
      URL,
    );
    config.deviceHmacs = { [keys[0].fingerprint]: hmac.toString("hex") };
    const address = await client.getWalletAddress(walletPolicyOf(config), hmac);
    expect(address).toBe(vaultAddress(config));
    console.log("vault address agreed with the device:", address);
  }, 300_000);

  const spend = (leafIndex: number) =>
    buildP2mrPsbt({
      policy: new MrPolicy(config.descriptorTemplate, config.keysInfo),
      leafIndex,
      network: Network.SIGNET,
      inputs: [{ txid: "ab".repeat(32), vout: 0, valueSats: 1_000_000 }],
      outputs: [
        {
          address: "tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx",
          valueSats: 300_000,
        },
        { address: vaultAddress(config), valueSats: 699_000 },
      ],
    });

  it("signs through the P-521 leaf and finalizes a 2-of-3 witness", async () => {
    const policy = new MrPolicy(config.descriptorTemplate, config.keysInfo);
    const leafIndex = policy.leaves.findIndex(
      (l) => l.leafVersion === LEAF_VERSION_ECC,
    );
    const unsigned = spend(leafIndex);
    const started = Date.now();
    const result = await autoApprove(
      signWithDevice(client, config, unsigned),
      URL,
    );
    console.log(
      `ECC leaf: ${result.signatures} signatures in ${Math.round((Date.now() - started) / 1000)}s`,
    );
    expect(result.newHmac).toBeUndefined();
    const leaf = policy.leaves[leafIndex];
    expect(
      countLeafSignatures(leaf, collectSignatures(unsigned, [result.psbt])),
    ).toBe(3);

    const { hex } = finalizeP2mr(policy, leafIndex, unsigned, [result.psbt]);
    const witness = Transaction.fromHex(hex).ins[0].witness;
    // Two P-521 signatures (132 bytes), one empty slot, script, control block.
    expect(
      witness
        .map((w) => w.length)
        .slice(0, 3)
        .sort(),
    ).toEqual([0, 132, 132]);
  }, 600_000);

  it("signs through the post-quantum leaf with stateless SHRINCS", async () => {
    const policy = new MrPolicy(config.descriptorTemplate, config.keysInfo);
    const leafIndex = policy.leaves.findIndex(
      (l) => l.leafVersion === LEAF_VERSION_PQC,
    );
    const unsigned = spend(leafIndex);
    const started = Date.now();
    const result = await autoApprove(
      signWithDevice(client, config, unsigned),
      URL,
    );
    console.log(
      `PQC leaf: ${result.signatures} signatures in ${Math.round((Date.now() - started) / 1000)}s`,
    );
    const { hex } = finalizeP2mr(policy, leafIndex, unsigned, [result.psbt]);
    const witness = Transaction.fromHex(hex).ins[0].witness;
    // Stateless SHRINCS signatures are 5,777 bytes plus the hash type byte.
    expect(
      witness
        .map((w) => w.length)
        .slice(0, 3)
        .sort((a, b) => a - b),
    ).toEqual([0, 5778, 5778]);
  }, 1_800_000);
});

const LIVE = process.env.GSE_SHRINCSNET_LIVE; // the app's URL, for its proxy
const liveSuite = URL && LIVE ? describe : describe.skip;

liveSuite("a device-signed post-quantum spend on SHRINCSNET", () => {
  const client = new LedgerP2mrClient(speculosTransport(URL));
  const api = `${LIVE}/shrincsnet/api`;
  const getJson = async (url: string, init?: RequestInit) => {
    const response = await fetch(url, init);
    const text = await response.text();
    if (!response.ok)
      throw new Error(`${url}: ${response.status} ${text.slice(0, 200)}`);
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  };

  /** A 2-of-3 stronghold from three of the device's accounts. */
  const deviceVault = async (accounts: number[]) => {
    const keys = [];
    for (const account of accounts)
      keys.push(await readDeviceKeys(client, account));
    const policy = new MrPolicy(
      `mr({multi_mr(2,${keys.map((k) => `shrincs(${k.shrincs})`).join(",")}),multi_mr(2,${keys
        .map((k) => `p521(${k.p521})`)
        .join(",")})})`,
    );
    const config: P2mrWalletConfig = {
      kind: "p2mr",
      name: "GSE live vault",
      network: Network.SIGNET,
      descriptorTemplate: policy.template,
      keysInfo: policy.keysInfo,
    };
    return { policy, config, address: vaultAddress(config) };
  };

  /** Faucet coins for the address: the funding outpoint and its value. */
  const fund = async (address: string) => {
    const { solveFaucetPow } = await import("../shrincsnet");
    const challenge = await getJson(`${LIVE}/shrincsnet/faucet/api/challenge`);
    const nonce = await solveFaucetPow(challenge);
    const { txid } = await getJson(`${LIVE}/shrincsnet/faucet/api/claim`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        address,
        sats: 10_000_000,
        challenge: challenge.challenge,
        nonce,
      }),
    });
    const funding = await getJson(`${api}/tx/${txid}`);
    const vout = funding.vout.findIndex(
      (o: { scriptpubkey_address?: string }) =>
        o.scriptpubkey_address === address,
    );
    const valueSats: number = funding.vout[vout].value;
    console.log(`funded ${address} with ${valueSats} sats in ${txid}`);
    return { txid, vout, valueSats };
  };

  const broadcast = async (hex: string) =>
    String(await getJson(`${api}/tx`, { method: "POST", body: hex })).trim();

  it("funds a device vault from the faucet, signs through the PQC leaf, and the node accepts it", async () => {
    const { p2mrFeeEstimator } = await import("../p2mr/wallet");
    const { policy, config, address } = await deviceVault([10, 11, 12]);
    const { txid: fundingTxid, vout, valueSats: value } = await fund(address);

    // Spend through the post-quantum leaf, paying a fee that gets mined.
    const leafIndex = policy.leaves.findIndex(
      (l) => l.leafVersion === LEAF_VERSION_PQC,
    );
    const fees = await getJson(`${api}/v1/fees/recommended`);
    const fee = p2mrFeeEstimator(policy.leaves[leafIndex])(
      1,
      2,
      Math.max(fees.fastestFee, 2),
    );
    const unsigned = buildP2mrPsbt({
      policy,
      leafIndex,
      network: Network.SIGNET,
      inputs: [{ txid: fundingTxid, vout, valueSats: value }],
      outputs: [
        {
          address: "tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx",
          valueSats: 1_000_000,
        },
        { address, valueSats: value - 1_000_000 - fee },
      ],
    });
    const signed = await autoApprove(
      signWithDevice(client, config, unsigned),
      URL,
    );
    const { hex, txid } = finalizeP2mr(policy, leafIndex, unsigned, [
      signed.psbt,
    ]);

    // The node checks the SHRINCS signatures, the witness and the policy.
    expect(await broadcast(hex)).toBe(txid);
    console.log(
      `node accepted ${txid} (${Transaction.fromHex(hex).virtualSize()} vB, fee ${fee} sats)`,
    );
  }, 900_000);

  it("speeds up a stuck post-quantum spend with a P-521 replacement", async () => {
    const { p2mrFeeEstimator } = await import("../p2mr/wallet");
    const { planReplacement } = await import("../p2mr/bump");
    const { policy, config, address } = await deviceVault([10, 11, 12]);
    const coin = await fund(address);
    const pqc = policy.leaves.findIndex(
      (l) => l.leafVersion === LEAF_VERSION_PQC,
    );
    const ecc = policy.leaves.findIndex(
      (l) => l.leafVersion === LEAF_VERSION_ECC,
    );

    // A 1 sat/vB spend through the big leaf: the kind that gets stuck.
    const fee = p2mrFeeEstimator(policy.leaves[pqc])(1, 2, 1);
    const unsigned = buildP2mrPsbt({
      policy,
      leafIndex: pqc,
      network: Network.SIGNET,
      inputs: [coin],
      outputs: [
        {
          address: "tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx",
          valueSats: 1_000_000,
        },
        { address, valueSats: coin.valueSats - 1_000_000 - fee },
      ],
    });
    const signed = await autoApprove(
      signWithDevice(client, config, unsigned),
      URL,
    );
    const stuck = finalizeP2mr(policy, pqc, unsigned, [signed.psbt]);
    expect(await broadcast(stuck.hex)).toBe(stuck.txid);

    // Plan the replacement from what the explorer reports, as the app does.
    let original;
    for (let i = 0; i < 20 && !original; i++) {
      original = await getJson(`${api}/tx/${stuck.txid}`).catch(() => null);
      if (!original) await new Promise((r) => setTimeout(r, 1000));
    }
    const plan = planReplacement({
      original,
      policy,
      vaultAddress: address,
      leafIndex: ecc,
      targetRate: 3,
      network: Network.SIGNET,
    });
    const replacementPsbt = buildP2mrPsbt({
      policy,
      leafIndex: ecc,
      network: Network.SIGNET,
      inputs: plan.inputs,
      outputs: plan.outputs,
    });
    const resigned = await autoApprove(
      signWithDevice(client, config, replacementPsbt),
      URL,
    );
    const replacement = finalizeP2mr(policy, ecc, replacementPsbt, [
      resigned.psbt,
    ]);
    expect(Transaction.fromHex(replacement.hex).virtualSize()).toBe(plan.vsize);

    // The node takes the replacement and drops the original.
    expect(await broadcast(replacement.hex)).toBe(replacement.txid);
    console.log(
      `replaced ${stuck.txid} (${original.fee} sats, ${Math.ceil(original.weight / 4)} vB) ` +
        `with ${replacement.txid} (${plan.feeSats} sats, ${plan.vsize} vB, ${plan.feeRate} sat/vB)`,
    );
    let gone = false;
    for (let i = 0; i < 20 && !gone; i++) {
      gone = !(await fetch(`${api}/tx/${stuck.txid}`)).ok;
      if (!gone) await new Promise((r) => setTimeout(r, 1000));
    }
    expect(gone).toBe(true);
  }, 900_000);
});
