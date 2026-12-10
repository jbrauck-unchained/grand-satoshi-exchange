# Grand Satoshi Exchange

> A Bitcoin multisig wallet with an Old School RuneScape Grand Exchange UI

Import a Caravan wallet config and your coins show up in the bank as coin
stacks. Payments are Grand Exchange offers: receiving is a buy offer, sending
is a sell offer. A slot glows yellow while its transaction waits in the
mempool, fills as confirmations arrive, and turns green once it reaches the
target you set (1, 3 or 6 confirmations). Collect a green slot to clear it.

## Features

- **Bank**: every UTXO as an inventory item, with the balance and what's
  still unconfirmed
- **Buy offers (receive)**: the next unused address with a scannable QR code
- **Sell offers (send)**: pick coins or let the exchange choose, set an amount
  (or MAX) and a fee rate; dust-sized change goes to the fee
- **Signing**: Ledger (Device Management Kit over WebHID; the wallet policy is
  registered on first use and remembered) and Trezor
- **Eight GE slots** with yellow → green progress, chat-box messages, and
  aborted (red) offers when a broadcast never reaches the mempool
- **History** of everything that touched the wallet
- **Backends**: mempool.space, Blockstream, or your own Bitcoin Core node

## Development

Requires Node.js 24 or newer. From the monorepo root:

```bash
npm install
npx turbo run build --filter='grand-satoshi-exchange^...'   # workspace packages
npm run dev --workspace=grand-satoshi-exchange
```

### Using your own node (and regtest)

The app reads the wallet through a watch-only descriptor wallet on Bitcoin
Core. In Settings, choose **My Bitcoin node**, enter the RPC credentials, and
click **Import wallet into node**.

Bitcoin Core doesn't send CORS headers, so the dev server proxies the default
node URL, `/bitcoind`, to `GSE_BITCOIND_URL` (default `http://127.0.0.1:18443`):

```bash
docker run -d --name gse-regtest -p 127.0.0.1:18443:18443 lncm/bitcoind:v27.0 \
  -regtest -server -rpcbind=0.0.0.0 -rpcallowip=0.0.0.0/0 \
  -rpcuser=gse -rpcpassword=gsepass -fallbackfee=0.0002

GSE_BITCOIND_URL=http://127.0.0.1:18443 npm run dev --workspace=grand-satoshi-exchange
```

### Tests

```bash
npm run test --workspace=grand-satoshi-exchange
```

The regtest round trip (receive, confirm, 2-of-3 spend, broadcast) runs only
against a node:

```bash
cd apps/grand-satoshi-exchange
GSE_REGTEST_RPC=http://gse:gsepass@127.0.0.1:18443 npx vitest run regtest
```

## Quantum vaults on SHRINCSNET (experimental)

[SHRINCSNET](https://shrincsnet.com) is a public signet running a prototype
post-quantum soft fork: Pay-to-Merkle-Root outputs (P2MR, witness v2, `tb1z…`)
whose leaves check SHRINCS (hash-based, leaf version 0xc2) or P-521 Schnorr
(0xc4) signatures, plus a Tripwire that disables the P-521 leaves if anyone
proves P-521 broken. Its coins are worthless and its rules are unreviewed and
may change.

- **Settings → SHRINCSNET** points the app at its explorer. The dev server
  proxies `/shrincsnet/api` and `/shrincsnet/faucet` (no CORS there); override
  the targets with `GSE_SHRINCSNET_EXPLORER` / `GSE_SHRINCSNET_FAUCET`.
- **Bank → Quantum vault** imports an `mr()` descriptor (the form BDK and the
  SHRINCSNET web wallet print, or a Ledger wallet policy with `@i` keys) or
  forges one: cosigners' SHRINCS / P-521 / secp256k1 keys, then leaves such as
  `multi_mr(2, …)` of either leaf version. The preview draws the script tree,
  the address, and what each leaf costs to spend.
- A vault has **one address**: SHRINCS and P-521 keys can't be derived from an
  xpub. Payments to it become GE slots like any other.
- **Faucet** solves SHRINCSNET's proof-of-work in the browser and claims 0.1 sBTC.
- **Selling** asks which leaf to spend through. Post-quantum spends are big
  (≈ 1,700 vB with a stateless SHRINCS signature, ≈ 370 vB stateful); fees
  assume stateless, which is never too low.
- **Signing** is a PSBT handoff for now: copy or download the offer's PSBT, sign
  it with a signer that knows the `p2mr` PSBT fields (the Ledger prototype's
  client, shrincsnet's BDK), and paste or upload the result. Signing from a
  Ledger running shrincsnet/app-bitcoin-dev's `p2mr-prototype` app is next.

The P2MR code (`src/lib/p2mr/`) ports the Ledger prototype client's `p2mr.py`
and is checked against shrincsnet/bitcoin-dev's consensus test vectors
(`src/lib/p2mr/__fixtures__/`): leaf scripts, control blocks, Merkle root,
signature messages, witnesses, and the signed transactions byte for byte.
`scripts/gen_p2mr_vectors.py` produces signed multisig spends with SHRINCSNET's
own reference signers, for more vectors:

```bash
python3 -I scripts/gen_p2mr_vectors.py \
  <bitcoin-dev checkout>/test/functional \
  <app-bitcoin-dev checkout>/bitcoin_client/ledger_bitcoin \
  p2mr_gse_vectors.json
```

## How it fits together

```
src/
├── lib/              # Framework-free wallet logic, unit tested
│   ├── derivation.ts # Addresses, multisig scripts, Core descriptors
│   ├── chain.ts      # Esplora and Bitcoin Core sources behind one interface
│   ├── sync.ts       # Gap-limit address scan and wallet snapshot
│   ├── spend.ts      # Coin selection, fees, PSBT build, finalize
│   ├── activity.ts   # Grand Exchange slot model (yellow/green/red)
│   ├── shrincsnet.ts # SHRINCSNET endpoints, Tripwire, faucet
│   └── p2mr/         # P2MR policies, tree, sighash, PSBT fields, sizes
├── stores/           # Zustand: settings, wallet + snapshot, offers/slots
├── hooks/            # Sync polling, fee rates, hardware signing
├── components/       # OSRS UI kit, exchange slots, modals, quantum vaults
└── routes/           # Bank, Exchange, History, Settings
```

## License

MIT
