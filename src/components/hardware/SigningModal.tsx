/**
 * Collect one cosigner's signature for an offer from a Ledger or Trezor.
 */

import { useEffect, useState, type CSSProperties } from "react";
import { Modal } from "../ui/Modal";
import { Button } from "../ui/Button";
import { GoldAmount } from "../ui/Display/GoldAmount";
import { LoadingSpinner } from "../ui/LoadingSpinner";
import type { Offer } from "@/lib/activity";
import { useSigner, type Device } from "@/hooks/useSigner";
import { useExchange } from "@/stores/exchangeStore";
import { useWallet, useWalletConfig } from "@/stores/walletStore";
import { isP2mrConfig } from "@/lib/p2mr/wallet";
import { P2mrSigningPanel } from "../vault/P2mrSigning";

export interface SigningModalProps {
  /** The offer to sign; the modal is open while this is set. */
  offer: Offer | null;
  onClose: () => void;
}

const box: CSSProperties = {
  padding: "16px",
  backgroundColor: "var(--osrs-brown-dark)",
  borderRadius: "4px",
  marginBottom: "16px",
};
const caption: CSSProperties = {
  color: "var(--osrs-text-gray)",
  fontSize: "11px",
};

const DEVICES: Array<{ id: Device; name: string; models: string }> = [
  { id: "ledger", name: "Ledger", models: "Nano S Plus / X / Flex / Stax" },
  { id: "trezor", name: "Trezor", models: "Model One / T / Safe" },
];

export function SigningModal({ offer, onClose }: SigningModalProps) {
  const config = useWalletConfig();
  const { status, error, sign, reset } = useSigner();
  const [device, setDevice] = useState<Device | null>(null);
  const [signer, setSigner] = useState<string | null>(null);

  useEffect(() => {
    if (!offer) {
      reset();
      setDevice(null);
      setSigner(null);
    }
  }, [offer, reset]);

  if (!offer || !config) return null;
  if (isP2mrConfig(config)) {
    return (
      <Modal
        isOpen
        onClose={onClose}
        title="Sign offer"
        size="md"
        minBodyHeight={420}
      >
        <P2mrSigningPanel offer={offer} config={config} onClose={onClose} />
      </Modal>
    );
  }

  const remaining = config.extendedPublicKeys.filter(
    (k) => !(k.xfp in offer.signed),
  );
  const deviceName = DEVICES.find((d) => d.id === device)?.name ?? "device";

  const handleSign = async () => {
    if (!device || !signer) return;
    try {
      const { psbt, policyHmac } = await sign(
        device,
        offer.unsignedPsbt,
        config,
        signer,
      );
      if (policyHmac) {
        useWallet.getState().rememberLedgerHmac(signer, policyHmac);
      }
      useExchange.getState().addSignature(offer.id, signer, psbt);
      setTimeout(onClose, 1200);
    } catch {
      // The hook holds the error for display.
    }
  };

  const summary = (
    <div style={{ ...box, padding: "12px" }}>
      <div style={{ marginBottom: "8px" }}>
        <div style={caption}>Sending</div>
        <GoldAmount sats={offer.amountSats} showBtc />
      </div>
      <div style={{ marginBottom: "8px" }}>
        <div style={caption}>To</div>
        <div
          style={{
            color: "var(--osrs-text-white)",
            fontSize: "10px",
            fontFamily: "monospace",
            wordBreak: "break-all",
          }}
        >
          {offer.destination}
        </div>
      </div>
      <div>
        <div style={caption}>Fee</div>
        <div style={{ color: "var(--osrs-text-white)", fontSize: "12px" }}>
          {offer.feeSats.toLocaleString()} sats ({offer.feeRate} sat/vB)
        </div>
      </div>
    </div>
  );

  const picker = (
    <>
      <p
        style={{
          color: "var(--osrs-text-white)",
          fontSize: "14px",
          marginBottom: "12px",
        }}
      >
        Which hardware wallet is signing?
      </p>
      <div style={{ display: "flex", gap: "12px", marginBottom: "20px" }}>
        {DEVICES.map((d) => (
          <Button
            key={d.id}
            variant={device === d.id ? "primary" : "secondary"}
            onClick={() => setDevice(d.id)}
            style={{ flex: 1, padding: "20px" }}
          >
            <div style={{ fontSize: "16px", marginBottom: "4px" }}>
              {d.name}
            </div>
            <div style={{ fontSize: "11px", opacity: 0.7 }}>{d.models}</div>
          </Button>
        ))}
      </div>

      {device && (
        <>
          <p
            style={{
              color: "var(--osrs-text-yellow)",
              fontSize: "14px",
              marginBottom: "8px",
            }}
          >
            Which key is on it?
          </p>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: "8px",
              marginBottom: "16px",
            }}
          >
            {remaining.map((key) => (
              <Button
                key={key.xfp}
                variant={signer === key.xfp ? "primary" : "secondary"}
                onClick={() => setSigner(key.xfp)}
                style={{ padding: "10px", textAlign: "left" }}
              >
                <div style={{ fontSize: "12px", fontFamily: "monospace" }}>
                  {key.xfp} &middot; {key.bip32Path}
                </div>
              </Button>
            ))}
          </div>
        </>
      )}

      <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end" }}>
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="primary"
          onClick={handleSign}
          disabled={!device || !signer}
        >
          Sign with {deviceName}
        </Button>
      </div>
    </>
  );

  const signing = (
    <div style={{ ...box, textAlign: "center", padding: "24px" }}>
      <LoadingSpinner />
      <div
        style={{
          color: "var(--osrs-text-yellow)",
          fontSize: "14px",
          margin: "16px 0 8px",
        }}
      >
        Review and approve on your {deviceName}
      </div>
      <div style={caption}>
        Unlock it and open the Bitcoin app if you haven&apos;t already.
      </div>
    </div>
  );

  const success = (
    <div style={{ ...box, textAlign: "center", padding: "24px" }}>
      <div style={{ color: "var(--osrs-text-green)", fontSize: "18px" }}>
        Signature collected!
      </div>
    </div>
  );

  const failure = (
    <>
      <div style={{ ...box, border: "2px solid var(--osrs-text-red)" }}>
        <div
          style={{
            color: "var(--osrs-text-red)",
            fontSize: "14px",
            marginBottom: "8px",
          }}
        >
          Signing failed
        </div>
        <p style={{ color: "var(--osrs-text-white)", fontSize: "12px" }}>
          {error}
        </p>
      </div>
      <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end" }}>
        <Button variant="secondary" onClick={reset}>
          Try again
        </Button>
        <Button variant="primary" onClick={onClose}>
          Close
        </Button>
      </div>
    </>
  );

  const body = {
    idle: picker,
    signing,
    success,
    error: failure,
  }[status];

  return (
    <Modal
      isOpen
      onClose={onClose}
      title="Sign offer"
      size="md"
      minBodyHeight={420}
    >
      <div style={{ minHeight: "300px" }}>
        {summary}
        {remaining.length === 0 ? (
          <p style={{ color: "var(--osrs-text-yellow)", fontSize: "14px" }}>
            Every key has signed this offer.
          </p>
        ) : (
          body
        )}
      </div>
    </Modal>
  );
}
