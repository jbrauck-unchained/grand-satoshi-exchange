import { Network, validateAddress } from "@caravan/bitcoin";
import { decodeP2mrAddress } from "./p2mr/policy";
import { hrpOf } from "./p2mr/wallet";

/**
 * Why `address` can't be paid on `network`, or null if it can. Handles P2MR
 * (witness v2) addresses, which Caravan's check predates, and signet, which
 * Caravan checks against mainnet rules; signet addresses look like testnet's.
 */
export function addressProblem(
  address: string,
  network: Network,
): string | null {
  if (!address.trim()) return "Enter an address";
  if (decodeP2mrAddress(address)) {
    return address.toLowerCase().startsWith(`${hrpOf(network)}1`)
      ? null
      : `Not a ${network} address`;
  }
  try {
    const rules = network === Network.SIGNET ? Network.TESTNET : network;
    return validateAddress(address, rules) || null;
  } catch {
    return "Invalid address";
  }
}
