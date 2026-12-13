#!/usr/bin/env bash
# Build SHRINCSNET's P2MR Ledger app (shrincsnet/app-bitcoin-dev, branch
# p2mr-prototype) and run it in Ledger's Speculos emulator, as an emulated
# Nano S+ that GSE reaches at /speculos.
#
#   apps/grand-satoshi-exchange/scripts/emulator.sh
#
# GSE_LEDGER_APP_DIR  where to keep the app (default ~/shrincsnet/app-bitcoin-dev)
# GSE_SPECULOS_SEED   a BIP-39 mnemonic; default is Speculos' public test seed,
#                     so anyone can spend what its keys hold: test coins only.
set -euo pipefail

APP_DIR="${GSE_LEDGER_APP_DIR:-$HOME/shrincsnet/app-bitcoin-dev}"
IMAGE=ghcr.io/ledgerhq/ledger-app-builder/ledger-app-dev-tools:latest

if [ ! -d "$APP_DIR" ]; then
  git clone --depth 1 -b p2mr-prototype https://github.com/shrincsnet/app-bitcoin-dev.git "$APP_DIR"
fi
if [ ! -f "$APP_DIR/bin/app.elf" ]; then
  docker run --rm -v "$APP_DIR":/app -w /app "$IMAGE" \
    bash -c 'BOLOS_SDK=$NANOSP_SDK make COIN=bitcoin_testnet DEBUG=1 -j4'
fi

seed=()
if [ -n "${GSE_SPECULOS_SEED:-}" ]; then seed=(--seed "$GSE_SPECULOS_SEED"); fi

docker rm -f gse-speculos >/dev/null 2>&1 || true
docker run -d --name gse-speculos \
  -p 127.0.0.1:5050:5000 -p 127.0.0.1:9999:9999 \
  -v "$APP_DIR/bin":/app:ro -e SPECULOS_APPNAME="Bitcoin Test:2.6.0" \
  "$IMAGE" speculos --model nanosp --display headless \
  --api-port 5000 --apdu-port 9999 "${seed[@]}" /app/app.elf >/dev/null

echo "Emulated Nano S+ running SHRINCSNET's P2MR app at http://127.0.0.1:5050"
echo "GSE reaches it at /speculos (set GSE_SPECULOS_URL to move it)."
