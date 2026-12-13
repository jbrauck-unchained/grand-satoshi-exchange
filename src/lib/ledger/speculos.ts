/**
 * Ledger's Speculos emulator, through the dev server (/speculos ->
 * GSE_SPECULOS_URL, default http://127.0.0.1:5050). A Nano X can't run
 * SHRINCSNET's prototype app, so an emulated Nano S+ stands in; a real
 * Nano S+ would use the same client over DMK.
 */

import type { ApduTransport } from "./client";

export const SPECULOS = "/speculos";

async function post(base: string, path: string, body: unknown) {
  const response = await fetch(`${base}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`Emulator: HTTP ${response.status} for ${path}`);
  }
  return response;
}

export const speculosTransport = (base = SPECULOS): ApduTransport => ({
  async exchange(apdu) {
    const response = await post(base, "/apdu", { data: apdu.toString("hex") });
    const { data } = (await response.json()) as { data: string };
    return Buffer.from(data, "hex");
  },
});

export type Button = "left" | "right" | "both";

export const pressButton = (button: Button, base = SPECULOS) =>
  post(base, `/button/${button}`, { action: "press-and-release" });

/** The text on the emulated screen right now, top to bottom. */
export async function screenText(base = SPECULOS): Promise<string[]> {
  const response = await fetch(`${base}/events?currentscreenonly=true`);
  if (!response.ok) throw new Error(`Emulator: HTTP ${response.status}`);
  const { events } = (await response.json()) as {
    events: Array<{ text: string; y?: number }>;
  };
  return events
    .slice()
    .sort((a, b) => (a.y ?? 0) - (b.y ?? 0))
    .map((e) => e.text);
}

/** Is an emulator answering? */
export async function speculosAvailable(base = SPECULOS): Promise<boolean> {
  try {
    await screenText(base);
    return true;
  } catch {
    return false;
  }
}

/**
 * The screens a Nano user confirms with both buttons, as the app's own
 * tests navigate them: page right until one shows, then press both.
 */
export const CONFIRM_SCREEN =
  /\b(register account|sign transaction|approve|continue anyway)\b/i;
const IDLE_SCREEN = /app is ready/i;

/** Which button an auto-approver presses for this screen, if any. */
export function autoButton(lines: string[]): Button | null {
  const screen = lines.join(" ").trim();
  if (!screen || IDLE_SCREEN.test(screen) || /processing/i.test(screen)) {
    return null;
  }
  if (/\breject\b/i.test(screen)) return "right";
  return CONFIRM_SCREEN.test(screen) ? "both" : "right";
}

/**
 * Approve whatever the emulator asks until `until` settles: for tests and
 * the "auto-approve" switch. Never use this idea with a real device.
 */
export async function autoApprove<T>(
  until: Promise<T>,
  base = SPECULOS,
  intervalMs = 400,
): Promise<T> {
  let done = false;
  const loop = (async () => {
    while (!done) {
      try {
        const button = autoButton(await screenText(base));
        if (button) await pressButton(button, base);
      } catch {
        // Busy computing a signature: try again shortly.
      }
      await new Promise((r) => setTimeout(r, intervalMs));
    }
  })();
  try {
    return await until;
  } finally {
    done = true;
    await loop;
  }
}
