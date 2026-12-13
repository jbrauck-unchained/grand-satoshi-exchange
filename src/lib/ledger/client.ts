/**
 * A client for the Ledger Bitcoin app with SHRINCSNET's Pay-to-Merkle-Root
 * prototype (shrincsnet/app-bitcoin-dev, branch p2mr-prototype).
 *
 * The request loop follows `AppClient` of LedgerHQ's bitcoin_client_js; the
 * P2MR commands and signature responses follow the prototype's Python client
 * (bitcoin_client/ledger_bitcoin/client.py) and doc/p2mr.md.
 */

import { ClientCommandInterpreter } from "./clientCommands";
import { MerkelizedPsbt } from "./merkelizedPsbt";
import { hashLeaf, Merkle } from "./merkle";
import { WalletPolicy } from "./policy";
import { PsbtV2 } from "./psbtv2";
import { createVarint, parseVarint } from "./varint";

const CLA_BTC = 0xe1;
const CLA_FRAMEWORK = 0xf8;
const PROTOCOL_VERSION = 1;

const INS = {
  REGISTER_WALLET: 0x02,
  GET_WALLET_ADDRESS: 0x03,
  SIGN_PSBT: 0x04,
  GET_MASTER_FINGERPRINT: 0x05,
  GET_MR_PUBKEY: 0x06,
  MR_SHRINCS_STATE: 0x07,
} as const;
const CONTINUE_INTERRUPTED = 0x01;

const SW_OK = 0x9000;
const SW_INTERRUPTED = 0xe000;

/** Signature schemes of GET_MR_PUBKEY. */
export const MR_SCHEME = {
  SHRINCS: 0x01,
  P521: 0x02,
  SECP256K1: 0x04,
} as const;
/** Index i of m/360'/coin'/account'/i' for each scheme's key. */
export const MR_KEY_INDEX = { SHRINCS: 0, P521: 1, SECP256K1: 2 } as const;

const P2MR_SIGNATURE_BEGIN = 0xfffffffd;
const P2MR_SIGNATURE_CHUNK = 0xfffffffc;

/** One APDU out, the response (data then 2-byte status word) back. */
export interface ApduTransport {
  exchange(apdu: Buffer): Promise<Buffer>;
}

const STATUS_MESSAGES: Record<number, string> = {
  0x6985: "Rejected on the device",
  0x6a80: "The device refused the request as malformed",
  0x6a82: "The Bitcoin Test app isn't open on the device",
  0x6d00:
    "The device doesn't know this command: is the P2MR prototype app open?",
  0x6e00: "The Bitcoin Test app isn't open on the device",
  0xb007: "The device can't enable stateful signing for this key",
  0x5515: "The device is locked",
};

export class DeviceError extends Error {
  constructor(readonly statusWord: number) {
    super(
      STATUS_MESSAGES[statusWord] ??
        `The device answered 0x${statusWord.toString(16).padStart(4, "0")}`,
    );
  }
}

/** A P2MR signature as the device yields it. */
export interface MrDeviceSignature {
  inputIndex: number;
  /** The public key as the leaf script pushes it. */
  scriptKey: Buffer;
  leafHash: Buffer;
  /** As it goes in the witness. */
  signature: Buffer;
}

export interface ShrincsState {
  /** 0 not enabled (signs stateless), 1 enabled, 2 record damaged. */
  status: 0 | 1 | 2;
  /** Stateful signatures made. */
  counter: number;
  /** Stateful signatures the key can make in all. */
  capacity: number;
}

/** "m/360'/1'/0'/0'" as BIP 32 path elements. */
export function parsePath(path: string): number[] {
  return path
    .replace(/^m\//, "")
    .split("/")
    .filter(Boolean)
    .map((step) => {
      const hardened = /['h]$/.test(step);
      const n = Number(step.replace(/['h]$/, ""));
      if (!Number.isInteger(n) || n < 0 || n >= 0x80000000) {
        throw new Error(`Bad path step: ${step}`);
      }
      return hardened ? n + 0x80000000 : n;
    });
}

const pathBytes = (path: string) => {
  const steps = parsePath(path);
  const out = Buffer.alloc(1 + 4 * steps.length);
  out[0] = steps.length;
  steps.forEach((s, i) => out.writeUInt32BE(s, 1 + 4 * i));
  return out;
};

/** The device derives a P2MR key of each scheme at m/360'/coin'/account'/i'. */
export const mrKeyPath = (coinType: number, account: number, index: number) =>
  `m/360'/${coinType}'/${account}'/${index}'`;

export class LedgerP2mrClient {
  constructor(private readonly transport: ApduTransport) {}

  private async send(
    cla: number,
    ins: number,
    p1: number,
    p2: number,
    data: Buffer,
  ): Promise<{ data: Buffer; sw: number }> {
    if (data.length > 255) throw new Error("APDU data too long");
    const response = await this.transport.exchange(
      Buffer.concat([Buffer.from([cla, ins, p1, p2, data.length]), data]),
    );
    if (response.length < 2) throw new Error("Empty response from the device");
    const sw = response.readUInt16BE(response.length - 2);
    return { data: response.subarray(0, -2), sw };
  }

  /** A command, answering the device's questions until it's done. */
  private async request(
    ins: number,
    data: Buffer,
    cci?: ClientCommandInterpreter,
  ): Promise<Buffer> {
    let { data: body, sw } = await this.send(
      CLA_BTC,
      ins,
      0,
      PROTOCOL_VERSION,
      data,
    );
    while (sw === SW_INTERRUPTED) {
      if (!cci)
        throw new Error("The device asked a question nobody can answer");
      ({ data: body, sw } = await this.send(
        CLA_FRAMEWORK,
        CONTINUE_INTERRUPTED,
        0,
        PROTOCOL_VERSION,
        cci.execute(body),
      ));
    }
    if (sw !== SW_OK) throw new DeviceError(sw);
    return body;
  }

  /** The app open on the device, like { name: "Bitcoin Test", version: "2.6.0" }. */
  async getAppAndVersion(): Promise<{ name: string; version: string }> {
    const { data, sw } = await this.send(0xb0, 0x01, 0, 0, Buffer.alloc(0));
    if (sw !== SW_OK) throw new DeviceError(sw);
    let i = 1; // format byte
    const nameLength = data[i++];
    const name = data.subarray(i, (i += nameLength)).toString("ascii");
    const versionLength = data[i++];
    const version = data.subarray(i, (i += versionLength)).toString("ascii");
    return { name, version };
  }

  async getMasterFingerprint(): Promise<string> {
    return (
      await this.request(INS.GET_MASTER_FINGERPRINT, Buffer.alloc(0))
    ).toString("hex");
  }

  /**
   * A P2MR public key, with no confirmation on the device. A SHRINCS key
   * takes the device a while to generate the first time.
   */
  async getMrPubkey(scheme: number, path: string): Promise<Buffer> {
    return this.request(
      INS.GET_MR_PUBKEY,
      Buffer.concat([Buffer.from([scheme]), pathBytes(path)]),
    );
  }

  /**
   * The stateful-signature state of the SHRINCS key at `path`. With
   * `enable`, the device asks the user to enable stateful signing first.
   */
  async mrShrincsState(path: string, enable = false): Promise<ShrincsState> {
    const r = await this.request(
      INS.MR_SHRINCS_STATE,
      Buffer.concat([Buffer.from([enable ? 1 : 0]), pathBytes(path)]),
    );
    if (r.length !== 9) throw new Error("Unexpected MR_SHRINCS_STATE response");
    return {
      status: r[0] as 0 | 1 | 2,
      counter: r.readUInt32BE(1),
      capacity: r.readUInt32BE(5),
    };
  }

  /**
   * Register a wallet policy after the user approves it on the device.
   * Returns the policy's id and the HMAC to pass when signing with it.
   */
  async registerWallet(
    policy: WalletPolicy,
  ): Promise<{ id: Buffer; hmac: Buffer }> {
    const cci = new ClientCommandInterpreter();
    cci.addKnownWalletPolicy(policy);
    const serialized = policy.serialize();
    const r = await this.request(
      INS.REGISTER_WALLET,
      Buffer.concat([createVarint(serialized.length), serialized]),
      cci,
    );
    if (r.length !== 64) throw new Error("Unexpected REGISTER_WALLET response");
    return { id: r.subarray(0, 32), hmac: r.subarray(32) };
  }

  /** The address of a policy, as the device computes it. */
  async getWalletAddress(
    policy: WalletPolicy,
    hmac: Buffer | null,
    display = false,
  ): Promise<string> {
    const cci = new ClientCommandInterpreter();
    cci.addKnownWalletPolicy(policy);
    const r = await this.request(
      INS.GET_WALLET_ADDRESS,
      Buffer.concat([
        Buffer.from([display ? 1 : 0]),
        policy.getId(),
        hmac ?? Buffer.alloc(32),
        Buffer.from([0]), // change
        Buffer.from([0, 0, 0, 0]), // address index
      ]),
      cci,
    );
    return r.toString("ascii");
  }

  /**
   * Sign every input the policy's keys on this device can sign, through the
   * leaves the PSBT carries the scripts of. Resolves to the P2MR signatures.
   */
  async signPsbt(
    psbtBase64: string,
    policy: WalletPolicy,
    hmac: Buffer | null,
    onProgress?: () => void,
  ): Promise<MrDeviceSignature[]> {
    const psbt = new PsbtV2();
    psbt.deserialize(Buffer.from(psbtBase64, "base64"));
    const merkelized = new MerkelizedPsbt(psbt);

    const cci = new ClientCommandInterpreter(onProgress);
    cci.addKnownWalletPolicy(policy);
    cci.addKnownMapping(merkelized.globalMerkleMap);
    merkelized.inputMerkleMaps.forEach((m) => cci.addKnownMapping(m));
    merkelized.outputMerkleMaps.forEach((m) => cci.addKnownMapping(m));
    cci.addKnownList(merkelized.inputMapCommitments);
    cci.addKnownList(merkelized.outputMapCommitments);
    const root = (commitments: Buffer[]) =>
      new Merkle(commitments.map((c) => hashLeaf(c))).getRoot();

    await this.request(
      INS.SIGN_PSBT,
      Buffer.concat([
        merkelized.getGlobalKeysValuesRoot(),
        createVarint(merkelized.getGlobalInputCount()),
        root(merkelized.inputMapCommitments),
        createVarint(merkelized.getGlobalOutputCount()),
        root(merkelized.outputMapCommitments),
        policy.getId(),
        hmac ?? Buffer.alloc(32),
      ]),
      cci,
    );
    return collectMrSignatures(cci.getYielded());
  }
}

/**
 * Reassemble P2MR signatures from the device's yields. Each is too long
 * for one response: a BEGIN (input index, key ‖ leaf hash, length), then
 * CHUNKs of the signature. Other yields (non-P2MR inputs) are ignored.
 */
export function collectMrSignatures(
  yields: readonly Buffer[],
): MrDeviceSignature[] {
  const out: MrDeviceSignature[] = [];
  let pending: {
    inputIndex: number;
    augmented: Buffer;
    length: number;
    parts: Buffer[];
    have: number;
  } | null = null;

  for (const y of yields) {
    const [tag, tagLength] = parseVarint(y, 0);
    let offset = tagLength;
    if (Number(tag) === P2MR_SIGNATURE_BEGIN) {
      if (pending)
        throw new Error("The device sent an incomplete P2MR signature");
      const [inputIndex, n1] = parseVarint(y, offset);
      offset += n1;
      const augmentedLength = y[offset++];
      const augmented = y.subarray(offset, offset + augmentedLength);
      offset += augmentedLength;
      const [length] = parseVarint(y, offset);
      if (
        augmented.length !== augmentedLength ||
        augmentedLength <= 32 ||
        !Number(length)
      ) {
        throw new Error("The device sent a malformed P2MR signature");
      }
      pending = {
        inputIndex: Number(inputIndex),
        augmented,
        length: Number(length),
        parts: [],
        have: 0,
      };
    } else if (Number(tag) === P2MR_SIGNATURE_CHUNK) {
      const [inputIndex, n1] = parseVarint(y, offset);
      if (!pending || Number(inputIndex) !== pending.inputIndex) {
        throw new Error(
          "The device sent an unexpected part of a P2MR signature",
        );
      }
      const part = y.subarray(offset + n1);
      pending.parts.push(part);
      pending.have += part.length;
      if (pending.have > pending.length)
        throw new Error("P2MR signature too long");
      if (pending.have === pending.length) {
        out.push({
          inputIndex: pending.inputIndex,
          scriptKey: Buffer.from(pending.augmented.subarray(0, -32)),
          leafHash: Buffer.from(pending.augmented.subarray(-32)),
          signature: Buffer.concat(pending.parts),
        });
        pending = null;
      }
    } else if (pending) {
      throw new Error("The device sent an incomplete P2MR signature");
    }
  }
  if (pending) throw new Error("The device sent an incomplete P2MR signature");
  return out;
}
