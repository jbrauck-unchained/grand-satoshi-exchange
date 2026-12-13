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

Requires Node.js 24 or newer (`.nvmrc` pins 26):

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # unit tests
npm run typecheck
npm run lint
npm run build      # type check + production build into build/
```

### Where the Caravan packages come from

`@caravan/bitcoin`, `clients`, `multisig`, `psbt` and `bip32` are the
published npm releases. `@caravan/wallets` is not: Ledger signing here uses
the Device Management Kit over WebHID, which only exists on the Caravan fork's
`feat/ledger-dmk` / `feat/ledger-device-setup` branches, so a build of it is
vendored as `vendor/caravan-wallets-2.0.0-dmk.0.tgz` (built from
`feat/ledger-device-setup` at `99e607e`). Once that work ships in a release,
switch the dependency back to the npm version. To refresh the vendored build
from a Caravan checkout on that branch:

```bash
npx turbo run build --filter=@caravan/wallets
# copy packages/caravan-wallets/{dist,package.json,README.md,LICENSE} to an
# empty folder, set "version" to the next 2.0.0-dmk.N, then:
npm pack --ignore-scripts --pack-destination <this repo>/vendor
# point package.json at the new tarball and run npm install
```

This repo was split out of the Caravan fork on 2026-12-12: the history up to
"new ui what up" is the fork's `osrs` branch, and the three December commits
after it are `feat/grand-satoshi-exchange`, all with the app moved from
`apps/grand-satoshi-exchange/` to the root.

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

GSE_BITCOIND_URL=http://127.0.0.1:18443 npm run dev
```

### Tests

```bash
npm test
```

The regtest round trip (receive, confirm, 2-of-3 spend, broadcast) runs only
against a node:

```bash
GSE_REGTEST_RPC=http://gse:gsepass@127.0.0.1:18443 npx vitest run regtest
```

## Strongholds of Security on SHRINCSNET (experimental)

[SHRINCSNET](https://shrincsnet.com) is a public signet running a prototype
post-quantum soft fork: Pay-to-Merkle-Root outputs (P2MR, witness v2, `tb1z…`)
whose leaves check SHRINCS (hash-based, leaf version 0xc2) or P-521 Schnorr
(0xc4) signatures, plus a Tripwire that disables the P-521 leaves if anyone
proves P-521 broken. Its coins are worthless and its rules are unreviewed and
may change.

- **Settings → SHRINCSNET** points the app at its explorer. The dev server
  proxies `/shrincsnet/api` and `/shrincsnet/faucet` (no CORS there); override
  the targets with `GSE_SHRINCSNET_EXPLORER` / `GSE_SHRINCSNET_FAUCET`.
- **Bank → Stronghold of Security** imports an `mr()` descriptor (the form BDK and the
  SHRINCSNET web wallet print, or a Ledger wallet policy with `@i` keys) or
  forges one: cosigners' SHRINCS / P-521 / secp256k1 keys, then leaves such as
  `multi_mr(2, …)` of either leaf version. The preview draws the script tree,
  the address, and what each leaf costs to spend.
- A Stronghold of Security (a P2MR vault) has **one address**: SHRINCS and P-521 keys can't be derived from an
  xpub. Payments to it become GE slots like any other.
- **Faucet** solves SHRINCSNET's proof-of-work in the browser and claims 0.1 sBTC.
- **Selling** asks which leaf to spend through. Post-quantum spends are big
  (≈ 1,700 vB with a stateless SHRINCS signature, ≈ 370 vB stateful); fees
  assume stateless, which is never too low.
- **Speed up** on a yellow sell slot replaces a stuck spend (replace-by-fee):
  same coins, same payment, more fee from the change. Through the P-521 leaf
  the replacement is ≈ 250 vB, so a 3,000 vB post-quantum spend stuck at
  1 sat/vB gets ≈ 13 sat/vB for ≈ 250 sats more. Sign it like any offer; once
  it's broadcast the original disappears.
- **Signing** with a device (below), or by PSBT handoff: copy or download the
  offer's PSBT, sign it with a signer that knows the `p2mr` PSBT fields
  (shrincsnet's BDK, the Ledger prototype's Python client), and paste or upload
  the result.

### Strongholds on a device

SHRINCSNET's Ledger app (`shrincsnet/app-bitcoin-dev`, branch
`p2mr-prototype`) makes SHRINCS, P-521 and secp256k1 keys at
`m/360'/1'/account'/{0,1,2}'`, registers `mr()` vault policies and signs P2MR
spends, SHRINCS included. Only a Nano S+ can load it; any other model runs it
in Ledger's Speculos emulator, which GSE talks to at `/speculos`:

```bash
scripts/emulator.sh   # builds the app once, starts an emulated Nano S+
```

- **Stronghold of Security → Forge a Stronghold of Security → Get keys from device** fills a cosigner
  with the device's keys for an account (use a different account per
  cosigner to make a multisig vault from one device).
- **Sign** on an offer → **Sign with device**: the first time, the device asks
  to register the stronghold (GSE remembers the HMAC), then GSE checks the device
  derives the vault's address and asks it to sign. The emulator's screen and
  buttons show in the panel; "auto-approve" presses them for you.
- The emulator's default seed is public: vaults made with it are for test
  coins only. Set `GSE_SPECULOS_SEED` for your own.
- Signatures are stateless SHRINCS (5,777 bytes): the emulator keeps no
  signing state across restarts, so GSE never enables stateful signing.

`GSE_SPECULOS_URL=http://127.0.0.1:5050 npx vitest run speculos.integration`
runs the device tests; add `GSE_SHRINCSNET_LIVE=http://localhost:5199` (with
the dev server up) to also fund a device vault from the faucet, sign a
post-quantum spend on the device, and broadcast it.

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
│   ├── p2mr/         # P2MR policies, tree, sighash, PSBT fields, sizes
│   ├── blockScan.ts  # Index-free vault sync; addressSocket.ts for live pushes
│   └── ledger/       # Ledger P2MR client (vendored protocol + P2MR commands)
├── stores/           # Zustand: settings, wallet + snapshot, offers/slots
├── hooks/            # Sync polling, fee rates, hardware signing
├── components/       # OSRS UI kit, exchange slots, modals, Strongholds of Security
└── routes/           # Bank, Exchange, History, Settings
```

## License

MIT
