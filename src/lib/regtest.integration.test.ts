// @vitest-environment node
/**
 * End-to-end against a real regtest Bitcoin Core. Skipped unless
 * GSE_REGTEST_RPC is set, e.g.
 *
 *   GSE_REGTEST_RPC=http://user:pass@127.0.0.1:18443 npx vitest run regtest
 */
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { txState } from "./activity";
import {
  branchDescriptors,
  importWalletIntoNode,
  nodeChainSource,
  rpc,
  type NodeConfig,
} from "./chain";
import { CHANGE, RECEIVE, walletDescriptors } from "./derivation";
import {
  buildPsbt,
  finalizeTransaction,
  multisigFeeEstimator,
  planSpend,
} from "./spend";
import { firstUnused, syncWallet } from "./sync";
import { makeTestWallet, signAs } from "./testWallet";

const RPC = process.env.GSE_REGTEST_RPC;
const suite = RPC ? describe : describe.skip;

suite("regtest round trip", () => {
  const url = new URL(RPC ?? "http://u:p@localhost:18443");
  const base = {
    url: `${url.protocol}//${url.host}`,
    username: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
  };
  const node: NodeConfig = { ...base, walletName: `gse-it-${Date.now()}` };
  const miner: NodeConfig = { ...base, walletName: "gse-miner" };
  const minerRpc = <T>(method: string, params: unknown[] = []) =>
    rpc<T>(miner, method, params, { wallet: true });

  const { roots, config } = makeTestWallet([
    randomBytes(32),
    randomBytes(32),
    randomBytes(32),
  ]);

  it("receives, confirms, spends with 2 of 3 keys, and confirms again", async () => {
    // A funded miner wallet to pay us and to mine blocks.
    const wallets = await rpc<string[]>(miner, "listwallets");
    if (!wallets.includes(miner.walletName)) {
      await rpc(miner, "loadwallet", [miner.walletName]).catch(() =>
        rpc(miner, "createwallet", [miner.walletName]),
      );
    }
    const minerAddress = await minerRpc<string>("getnewaddress");
    const mine = (n = 1) =>
      rpc<string[]>(miner, "generatetoaddress", [n, minerAddress]);
    if ((await minerRpc<number>("getbalance")) < 1) await mine(101);

    await importWalletIntoNode(
      node,
      branchDescriptors(walletDescriptors(config)),
      {
        rescan: true,
      },
    );
    const source = nodeChainSource(node);

    const empty = await syncWallet(config, source);
    expect(empty.utxos).toEqual([]);
    expect(empty.transactions).toEqual([]);

    // Someone pays us: a mempool buy offer.
    const receive = firstUnused(empty.addresses, RECEIVE)!;
    const incomingTxid = await minerRpc<string>("sendtoaddress", [
      receive.address,
      0.01,
    ]);
    const pending = await syncWallet(config, source, empty.addresses);
    const incoming = pending.transactions.find((t) => t.txid === incomingTxid)!;
    expect(incoming).toMatchObject({
      direction: "incoming",
      amountSats: 1_000_000,
      confirmations: 0,
    });
    expect(txState(incoming.confirmations, 1)).toBe("mempool");
    expect(pending.utxos).toHaveLength(1);
    expect(
      pending.addresses.find((a) => a.address === receive.address)?.used,
    ).toBe(true);

    // A block confirms it: the slot turns green at a 1-confirmation target.
    await mine();
    const funded = await syncWallet(config, source, pending.addresses);
    const confirmed = funded.transactions.find((t) => t.txid === incomingTxid)!;
    expect(confirmed.confirmations).toBe(1);
    expect(txState(confirmed.confirmations, 1)).toBe("complete");
    expect(txState(confirmed.confirmations, 3)).toBe("confirming");

    // Sell 300k sats back to the miner, signed by two cosigners.
    const rates = await source.feeRates();
    expect(rates.standard).toBeGreaterThanOrEqual(1);
    const plan = planSpend(multisigFeeEstimator(config), {
      coins: funded.utxos,
      useAll: false,
      destination: minerAddress,
      amountSats: 300_000,
      feeRate: Math.max(rates.standard, 2),
    });
    const change = firstUnused(funded.addresses, CHANGE)!;
    const unsigned = await buildPsbt(
      config,
      plan,
      change,
      funded.addresses,
      source,
    );
    const { hex, txid } = finalizeTransaction(unsigned, [
      signAs(roots[0], unsigned),
      signAs(roots[2], unsigned),
    ]);
    expect(await source.broadcast(hex)).toBe(txid);

    const sent = await syncWallet(config, source, funded.addresses);
    const outgoing = sent.transactions.find((t) => t.txid === txid)!;
    expect(outgoing).toMatchObject({
      direction: "outgoing",
      amountSats: 300_000,
      feeSats: plan.feeSats,
      netSats: -(300_000 + plan.feeSats),
      confirmations: 0,
      counterparty: minerAddress,
    });
    expect(sent.utxos.map((u) => u.valueSats)).toEqual([plan.changeSats]);
    expect(sent.addresses.find((a) => a.address === change.address)?.used).toBe(
      true,
    );

    await mine();
    const settled = await syncWallet(config, source, sent.addresses);
    expect(
      settled.transactions.find((t) => t.txid === txid)?.confirmations,
    ).toBe(1);
    expect(settled.transactions).toHaveLength(2);
  }, 120_000);
});
