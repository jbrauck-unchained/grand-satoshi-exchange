# Ledger Bitcoin app client (vendored)

The protocol files here (`buffertools`, `varint`, `merkle`, `merkleMap`,
`merkelizedPsbt`, `clientCommands`, `policy`, `psbtv2`) are copied from
LedgerHQ's `bitcoin_client_js` (`@ledgerhq/ledger-bitcoin` 0.3.2), as found
in shrincsnet/app-bitcoin-dev at branch `p2mr-prototype`, commit dea0276.
They are Apache-2.0 licensed (Copyright Ledger SAS; see LICENSE-ledger-bitcoin),
changed only to import `bitcoinjs-lib-v6` and to drop `PsbtV2.fromBitcoinJS`,
which GSE doesn't use (it would also drop the P2MR proprietary fields).

`client.ts` is GSE's own: the APDU flow of that package's `AppClient`, plus
the commands and signature responses of SHRINCSNET's Pay-to-Merkle-Root
prototype (`GET_MR_PUBKEY`, `MR_SHRINCS_STATE`, split P2MR signatures).
