// @vitest-environment node
/**
 * Against live SHRINCSNET, through the dev server's proxy. Skipped unless
 * GSE_SHRINCSNET_LIVE is set to the app's URL, e.g.
 *
 *   GSE_SHRINCSNET_LIVE=http://localhost:5199 npx vitest run shrincsnet.live
 */
import { describe, expect, it } from "vitest";
import { blockScanChainSource } from "./blockScan";
import { fetchEsploraTransport, type EsploraTx } from "./chain";
import { syncSingleAddress } from "./sync";

const APP = process.env.GSE_SHRINCSNET_LIVE;
const suite = APP ? describe : describe.skip;

suite("live SHRINCSNET", () => {
  it("finds the faucet's latest P2MR payment by scanning blocks", async () => {
    const api = `${APP}/shrincsnet/api`;
    const info = await (
      await fetch(`${APP}/shrincsnet/faucet/api/info`)
    ).json();
    // The newest claim that has been mined and paid a P2MR address.
    let found: { tx: EsploraTx; address: string; value: number } | null = null;
    for (const claim of info.recent as Array<{ txid: string }>) {
      const tx: EsploraTx = await (
        await fetch(`${api}/tx/${claim.txid}`)
      ).json();
      const out = tx.vout.find((o) => o.scriptpubkey_type === "v2_p2mr");
      if (tx.status.confirmed && out?.scriptpubkey_address) {
        found = { tx, address: out.scriptpubkey_address, value: out.value };
        break;
      }
    }
    expect(
      found,
      "no mined P2MR faucet claim in the recent list",
    ).not.toBeNull();
    const { tx, address, value } = found!;

    const source = blockScanChainSource(
      fetchEsploraTransport(api),
      address,
      tx.status.block_height!,
    );
    const snapshot = await syncSingleAddress(address, source);
    const payment = snapshot.transactions.find((t) => t.txid === tx.txid);
    expect(payment).toMatchObject({ direction: "incoming", amountSats: value });
    expect(payment!.confirmations).toBeGreaterThanOrEqual(1);
  }, 180_000);
});
