/**
 * Talking to a device running SHRINCSNET's P2MR Ledger app: a Nano S+ over
 * USB (WebHID), or the Speculos emulator.
 */

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { connectWebHid, webHidSupported } from "@/lib/ledger/webhid";
import { Button } from "../ui/Button";
import { ThickProgressBar } from "../ui/ProgressBar/ThickProgressBar";
import { LedgerP2mrClient } from "@/lib/ledger/client";
import {
  autoButton,
  pressButton,
  screenText,
  speculosAvailable,
  speculosTransport,
  type Button as NanoButton,
} from "@/lib/ledger/speculos";
import {
  readDeviceKeys,
  signWithDevice,
  type DeviceKeys,
} from "@/lib/ledger/vaultDevice";
import type { Offer } from "@/lib/activity";
import { collectSignatures, countLeafSignatures } from "@/lib/p2mr/psbt";
import { policyOf, type P2mrWalletConfig } from "@/lib/p2mr/wallet";
import { useExchange } from "@/stores/exchangeStore";
import { useWallet } from "@/stores/walletStore";

const small: CSSProperties = { fontSize: "11px", padding: "3px 8px" };
const note: CSSProperties = {
  color: "var(--osrs-text-gray)",
  fontSize: "11px",
};

export type DeviceKind = "usb" | "emulator";

/** Which device to use, remembered across visits. */
export const useDeviceKind = create<{
  kind: DeviceKind;
  setKind: (kind: DeviceKind) => void;
}>()(
  persist((set) => ({ kind: "emulator", setKind: (kind) => set({ kind }) }), {
    name: "gse-device",
  }),
);

export function useDevice() {
  const kind = useDeviceKind((s) => s.kind);
  const [available, setAvailable] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    if (kind === "usb") setAvailable(webHidSupported());
    else speculosAvailable().then((ok) => live && setAvailable(ok));
    return () => {
      live = false;
    };
  }, [kind]);
  /** Call from a click: a Ledger's first connection opens the browser's picker. */
  const getClient = useCallback(
    async () =>
      new LedgerP2mrClient(
        kind === "usb" ? await connectWebHid() : speculosTransport(),
      ),
    [kind],
  );
  return { kind, available, getClient };
}

const AUTO_KEY = "gse-auto-approve";

/**
 * The emulated device's screen and buttons. While `active`, it follows the
 * screen; with auto-approve, it pages through reviews and approves them, as
 * SHRINCSNET's demo script does with --auto-approve.
 */
export function VirtualNano({ active }: { active: boolean }) {
  const [lines, setLines] = useState<string[]>([]);
  const [auto, setAuto] = useState(() => {
    try {
      return localStorage.getItem(AUTO_KEY) === "1";
    } catch {
      return false;
    }
  });
  const busy = useRef(false);

  const press = async (button: NanoButton) => {
    if (busy.current) return;
    busy.current = true;
    try {
      await pressButton(button);
    } finally {
      busy.current = false;
    }
  };

  useEffect(() => {
    if (!active) return;
    let stopped = false;
    const tick = async () => {
      try {
        const text = await screenText();
        if (stopped) return;
        setLines(text);
        const button = auto ? autoButton(text) : null;
        if (button && !busy.current) await press(button);
      } catch {
        // The emulator is busy computing; try again shortly.
      }
    };
    const timer = setInterval(tick, 600);
    tick();
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [active, auto]);

  return (
    <div
      style={{
        display: "grid",
        gap: "6px",
        padding: "10px",
        background: "#111",
        border: "2px solid #444",
        borderRadius: "10px",
        maxWidth: "320px",
      }}
    >
      <div
        aria-live="polite"
        style={{
          minHeight: "48px",
          padding: "6px 8px",
          background: "#000",
          color: "#fff",
          fontFamily: "monospace",
          fontSize: "12px",
          textAlign: "center",
          borderRadius: "4px",
          whiteSpace: "pre-line",
        }}
      >
        {lines.length ? lines.join("\n") : active ? "…" : "Emulated Nano S+"}
      </div>
      <div style={{ display: "flex", gap: "6px", justifyContent: "center" }}>
        <Button
          variant="secondary"
          style={small}
          onClick={() => press("left")}
          aria-label="Left button"
        >
          ◀
        </Button>
        <Button
          variant="secondary"
          style={small}
          onClick={() => press("both")}
          aria-label="Both buttons"
        >
          ● both
        </Button>
        <Button
          variant="secondary"
          style={small}
          onClick={() => press("right")}
          aria-label="Right button"
        >
          ▶
        </Button>
      </div>
      <label
        style={{ ...note, display: "flex", gap: "6px", alignItems: "center" }}
      >
        <input
          type="checkbox"
          checked={auto}
          onChange={(e) => {
            setAuto(e.target.checked);
            try {
              localStorage.setItem(AUTO_KEY, e.target.checked ? "1" : "0");
            } catch {
              // Remembering the choice is optional.
            }
          }}
        />
        Auto-approve on the emulator
      </label>
    </div>
  );
}

const unavailable = (kind: DeviceKind) =>
  kind === "usb"
    ? "This browser can't reach USB devices: use Chrome, Edge or Brave"
    : "No emulator found at /speculos (see the README)";

/** Choose between a Ledger on USB and the emulator. */
export function DevicePicker() {
  const { kind, setKind } = useDeviceKind();
  return (
    <span style={{ display: "inline-flex", gap: "4px" }}>
      {(["usb", "emulator"] as const).map((k) => (
        <Button
          key={k}
          variant={k === kind ? "primary" : "secondary"}
          style={small}
          onClick={() => setKind(k)}
        >
          {k === "usb" ? "Ledger (USB)" : "Emulator"}
        </Button>
      ))}
    </span>
  );
}

/** Fill a cosigner's keys from the device, for one of its accounts. */
export function DeviceKeysButton({
  defaultAccount,
  onKeys,
}: {
  defaultAccount: number;
  onKeys: (keys: DeviceKeys) => void;
}) {
  const { kind, available, getClient } = useDevice();
  const [account, setAccount] = useState(String(defaultAccount));
  const [step, setStep] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const read = async () => {
    setError(null);
    try {
      const client = await getClient();
      onKeys(await readDeviceKeys(client, Number(account) || 0, setStep));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setStep(null);
    }
  };

  return (
    <div style={{ display: "grid", gap: "4px", marginBottom: "6px" }}>
      <div
        style={{
          display: "flex",
          gap: "6px",
          alignItems: "center",
          flexWrap: "wrap",
        }}
      >
        <Button
          variant="secondary"
          style={small}
          disabled={!!step || available === false}
          onClick={read}
        >
          {step ? "Reading..." : "Get keys from device"}
        </Button>
        <label style={note}>
          account{" "}
          <input
            value={account}
            inputMode="numeric"
            onChange={(e) => setAccount(e.target.value.replace(/\D/g, ""))}
            style={{ width: "36px", fontSize: "11px" }}
            aria-label="Device account"
          />
        </label>
        <DevicePicker />
        {available === false && <span style={note}>{unavailable(kind)}</span>}
      </div>
      {step && (
        <ThickProgressBar
          value={0}
          max={1}
          tone="pending"
          animated
          full
          label={`${step}${step.startsWith("SHRINCS") ? " (the first one takes a while)" : ""}`}
        />
      )}
      {error && (
        <span style={{ color: "var(--osrs-text-red)", fontSize: "11px" }}>
          {error}
        </span>
      )}
    </div>
  );
}

/** Sign an offer with the device and keep its signatures on the offer. */
export function DeviceSignPanel({
  offer,
  config,
}: {
  offer: Offer;
  config: P2mrWalletConfig;
}) {
  const { kind, available, getClient } = useDevice();
  const [step, setStep] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(
    null,
  );
  const leaf = policyOf(config).leaves[offer.p2mr?.leafIndex ?? 0];

  const sign = async () => {
    setMessage(null);
    try {
      const client = await getClient();
      const result = await signWithDevice(
        client,
        config,
        offer.unsignedPsbt,
        setStep,
      );
      if (result.newHmac) {
        useWallet.setState((s) =>
          s.config && "kind" in s.config && s.config.kind === "p2mr"
            ? {
                config: {
                  ...s.config,
                  deviceHmacs: {
                    ...s.config.deviceHmacs,
                    [result.fingerprint]: result.newHmac!,
                  },
                },
              }
            : {},
        );
      }
      const count = countLeafSignatures(
        leaf,
        collectSignatures(offer.unsignedPsbt, [
          ...Object.values(offer.signed),
          result.psbt,
        ]),
      );
      useExchange.getState().addP2mrSignatures(offer.id, result.psbt, count);
      setMessage({
        ok: true,
        text: `The device signed with ${result.signatures} key${result.signatures === 1 ? "" : "s"}.`,
      });
    } catch (e) {
      setMessage({
        ok: false,
        text: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setStep(null);
    }
  };

  return (
    <div style={{ display: "grid", gap: "8px" }}>
      <div
        style={{
          display: "flex",
          gap: "8px",
          alignItems: "center",
          flexWrap: "wrap",
        }}
      >
        <Button
          variant="primary"
          disabled={!!step || available === false}
          onClick={sign}
        >
          {step ? "Signing..." : "Sign with device"}
        </Button>
        <DevicePicker />
        {available === false && <span style={note}>{unavailable(kind)}</span>}
      </div>
      {step && (
        <ThickProgressBar
          value={0}
          max={1}
          tone="pending"
          animated
          full
          label={step}
        />
      )}
      {kind === "emulator" && (step || message) && (
        <VirtualNano active={!!step} />
      )}
      {kind === "usb" && step && (
        <span style={note}>
          Follow the screens on your Ledger. A stateless SHRINCS signature takes
          a Nano S+ about a minute and a half per key: keep it unlocked.
        </span>
      )}
      {message && (
        <span
          role="status"
          style={{
            fontSize: "11px",
            color: message.ok
              ? "var(--osrs-text-green)"
              : "var(--osrs-text-red)",
          }}
        >
          {message.text}
        </span>
      )}
    </div>
  );
}
