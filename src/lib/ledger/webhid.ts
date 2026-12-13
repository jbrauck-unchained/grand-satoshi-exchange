/**
 * A real Ledger over WebHID, through Ledger's Device Management Kit, as
 * Caravan's wallets package connects (one DMK per page; reuse a connected
 * device, else ask the browser to pick one). Raw APDUs only: the P2MR
 * prototype app's commands are GSE's own (see client.ts).
 */

import {
  DeviceManagementKitBuilder,
  type DeviceManagementKit,
} from "@ledgerhq/device-management-kit";
import {
  webHidIdentifier,
  webHidTransportFactory,
} from "@ledgerhq/device-transport-kit-web-hid";
import { firstValueFrom } from "rxjs";
import type { ApduTransport } from "./client";

let dmk: DeviceManagementKit | null = null;
let sessionId: string | null = null;

const kit = () =>
  (dmk ??= new DeviceManagementKitBuilder()
    .addTransport(webHidTransportFactory)
    .build());

export const webHidSupported = () =>
  typeof navigator !== "undefined" && "hid" in navigator;

/**
 * Connect to a Ledger. Call it from a click: the first time, the browser
 * shows its device picker, which needs a user gesture.
 */
export async function connectWebHid(): Promise<ApduTransport> {
  if (!webHidSupported()) {
    throw new Error(
      "Use Chrome, Edge or Brave on a desktop to reach a Ledger over USB",
    );
  }
  const dmkInstance = kit();
  if (!sessionId) {
    const connected = dmkInstance
      .listConnectedDevices()
      .filter((d) => d.transport === webHidIdentifier);
    if (connected.length) {
      sessionId = connected[0].sessionId;
    } else {
      const device = await firstValueFrom(
        dmkInstance.startDiscovering({ transport: webHidIdentifier }),
        { defaultValue: null },
      ).finally(() => dmkInstance.stopDiscovering().catch(() => null));
      if (!device) throw new Error("No Ledger was selected");
      sessionId = await dmkInstance.connect({ device });
    }
  }

  return {
    async exchange(apdu) {
      if (!sessionId) throw new Error("The Ledger is disconnected");
      try {
        const response = await dmkInstance.sendApdu({
          sessionId,
          apdu: new Uint8Array(apdu),
        });
        return Buffer.concat([
          Buffer.from(response.data),
          Buffer.from(response.statusCode),
        ]);
      } catch (error) {
        // Unplugged or locked: connect afresh next time.
        sessionId = null;
        throw error instanceof Error
          ? error
          : new Error(
              String((error as { message?: string })?.message ?? error),
            );
      }
    },
  };
}
