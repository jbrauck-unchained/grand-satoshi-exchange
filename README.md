# Grand Satoshi Exchange

> A Bitcoin multisig wallet with an Old School RuneScape Grand Exchange UI

Import a Caravan wallet config and your coins show up in the bank as coin
stacks. Payments are Grand Exchange offers: receiving is a buy offer, sending
is a sell offer. A slot glows orange while its transaction waits in the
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
- **Eight GE slots** with orange → green progress, chat-box messages, and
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

## How it fits together

```
src/
├── lib/              # Framework-free wallet logic, unit tested
│   ├── derivation.ts # Addresses, multisig scripts, Core descriptors
│   ├── chain.ts      # Esplora and Bitcoin Core sources behind one interface
│   ├── sync.ts       # Gap-limit address scan and wallet snapshot
│   ├── spend.ts      # Coin selection, fees, PSBT build, finalize
│   └── activity.ts   # Grand Exchange slot model (orange/green/red)
├── stores/           # Zustand: settings, wallet + snapshot, offers/slots
├── hooks/            # Sync polling, fee rates, hardware signing
├── components/       # OSRS UI kit, exchange slots, modals
└── routes/           # Bank, Exchange, History, Settings
```

## License

MIT
