/**
 * Pay-to-Merkle-Root (P2MR, witness v2) wallet policies, as SHRINCSNET's
 * prototype rules define them (shrincsnet/bitcoin-dev doc/p2mr-pqc.md).
 *
 * A port of the Ledger prototype client's `p2mr.py` (shrincsnet/app-bitcoin-dev,
 * branch p2mr-prototype), so policies, scripts and PSBT fields match what the
 * device expects. Experimental: the rules are a prototype and may change.
 *
 *   mr(TREE)    TREE = LEAF | {TREE,TREE}
 *   LEAF = pk_mr(KEY) | multi_mr(k,KEY,...)
 *   KEY  = shrincs(@S) | hybrid(@S,@P) | hybrid(@S,@P,@X)      PQC leaf (0xc2)
 *        | p521(@P) | p521(@P,@X)                              ECC leaf (0xc4)
 */

import { address as btcAddress } from "bitcoinjs-lib-v6";
import { compactSize, push, taggedHash } from "./bytes";

export const SCHEME_SHRINCS = 0x01;
export const SCHEME_P521 = 0x02;
export const SCHEME_SECP256K1 = 0x04;

export const LEAF_VERSION_PQC = 0xc2;
export const LEAF_VERSION_ECC = 0xc4;

export const PUBKEY_SIZES: Record<number, number> = {
  [SCHEME_SHRINCS]: 48,
  [SCHEME_P521]: 66,
  [SCHEME_SECP256K1]: 32,
};

const OP_1 = 0x51;
const OP_2 = 0x52;
const OP_NUMEQUAL = 0x9c;
const OP_CHECKSIG = 0xac;
const OP_CHECKSIGADD = 0xba;

/** The Ledger prototype refuses deeper trees. Consensus allows 128. */
export const MAX_POLICY_DEPTH = 8;

// ---------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------

export interface KeyOrigin {
  /** 8 hex characters. */
  fingerprint: string;
  /** Like "360'/1'/0'/0'", without the leading m/. */
  path: string;
}

export interface KeyInfo {
  origin?: KeyOrigin;
  pubkey: Buffer;
  /** The scheme its size says it is. */
  scheme: number;
}

const schemeOfSize = (size: number) =>
  Number(Object.entries(PUBKEY_SIZES).find(([, s]) => s === size)?.[0] ?? NaN);

/** `[f5acc2fd/360'/1'/0'/0']<hex>` or just `<hex>`. */
export function parseKeyInfo(text: string): KeyInfo {
  const match =
    /^(?:\[([0-9a-fA-F]{8})((?:\/\d+['h]?)*)\])?([0-9a-fA-F]+)$/.exec(
      text.trim(),
    );
  if (!match) throw new Error(`Not a P2MR key: ${text}`);
  const [, fingerprint, path, hex] = match;
  if (hex.length % 2) throw new Error(`Odd-length key: ${text}`);
  const pubkey = Buffer.from(hex, "hex");
  const scheme = schemeOfSize(pubkey.length);
  if (Number.isNaN(scheme)) {
    throw new Error(
      `A P2MR key is 48 (SHRINCS), 66 (P-521) or 32 (secp256k1) bytes, not ${pubkey.length}`,
    );
  }
  return {
    pubkey,
    scheme,
    origin: fingerprint
      ? {
          fingerprint: fingerprint.toLowerCase(),
          path: path.replace(/^\//, "").replace(/h/g, "'"),
        }
      : undefined,
  };
}

export const formatKeyInfo = ({ origin, pubkey }: KeyInfo) =>
  (origin ? `[${origin.fingerprint}/${origin.path}]` : "") +
  pubkey.toString("hex");

/** A key of a leaf: its schemes and, strongest first, the index of each part. */
export interface MrKey {
  schemes: number;
  keyIndexes: number[];
}

export const isPqcKey = (key: MrKey) => (key.schemes & SCHEME_SHRINCS) !== 0;

/** The key_version of the signature message for this key. */
export function keyVersion(key: MrKey): number {
  if (isPqcKey(key)) return key.schemes;
  return key.schemes & SCHEME_SECP256K1 ? SCHEME_P521 | SCHEME_SECP256K1 : 0;
}

export const schemeList = (key: MrKey) =>
  [SCHEME_SHRINCS, SCHEME_P521, SCHEME_SECP256K1].filter(
    (s) => key.schemes & s,
  );

/** The key as the leaf script pushes it. */
export function scriptKey(key: MrKey, pubkeys: Buffer[]): Buffer {
  const parts = schemeList(key).map((scheme, i) => {
    const pubkey = pubkeys[key.keyIndexes[i]];
    if (!pubkey || pubkey.length !== PUBKEY_SIZES[scheme]) {
      throw new Error(`Key @${key.keyIndexes[i]} is not of the right kind`);
    }
    return pubkey;
  });
  return Buffer.concat([
    isPqcKey(key) ? Buffer.from([key.schemes]) : Buffer.alloc(0),
    ...parts,
  ]);
}

// ---------------------------------------------------------------------------
// Leaves and trees
// ---------------------------------------------------------------------------

export interface MrLeaf {
  /** null for pk_mr, k for multi_mr(k,...). */
  threshold: number | null;
  keys: MrKey[];
}

export type MrTree = MrLeaf | [MrTree, MrTree];

export const isLeaf = (tree: MrTree): tree is MrLeaf => !Array.isArray(tree);

export const leafVersionOf = (leaf: MrLeaf) =>
  isPqcKey(leaf.keys[0]) ? LEAF_VERSION_PQC : LEAF_VERSION_ECC;

export const requiredSignatures = (leaf: MrLeaf) => leaf.threshold ?? 1;

export function leafScript(leaf: MrLeaf, pubkeys: Buffer[]): Buffer {
  const parts: Buffer[] = [];
  leaf.keys.forEach((key, i) => {
    parts.push(push(scriptKey(key, pubkeys)));
    parts.push(Buffer.from([i === 0 ? OP_CHECKSIG : OP_CHECKSIGADD]));
  });
  if (leaf.threshold !== null) {
    parts.push(Buffer.from([OP_1 - 1 + leaf.threshold, OP_NUMEQUAL]));
  }
  return Buffer.concat(parts);
}

// ---------------------------------------------------------------------------
// Parsing: the Ledger's `@i` templates and inline-key descriptors
// ---------------------------------------------------------------------------

/**
 * Turns a descriptor into a template with `@i` keys and its key list.
 * Accepts the Ledger wallet-policy form (`@0`), and the inline form of BDK
 * and SHRINCSNET (`shrincs(<hex>)`, `hybrid(<hex>,<hex>)`, with or without
 * key origins), with an optional `#checksum`. Repeated keys share an index.
 */
class Parser {
  pos = 0;
  readonly keysInfo: string[];
  private readonly indexOfKey = new Map<string, number>();

  constructor(
    private readonly text: string,
    keysInfo: string[] = [],
  ) {
    this.keysInfo = [...keysInfo];
    this.keysInfo.forEach((k, i) =>
      this.indexOfKey.set(parseKeyInfo(k).pubkey.toString("hex"), i),
    );
  }

  fail(what: string): never {
    throw new Error(
      `Expected ${what} at position ${this.pos} of "${this.text}"`,
    );
  }

  accept(s: string) {
    if (this.text.startsWith(s, this.pos)) {
      this.pos += s.length;
      return true;
    }
    return false;
  }

  expect(s: string) {
    if (!this.accept(s)) this.fail(`"${s}"`);
  }

  number(): number {
    const match = /^\d+/.exec(this.text.slice(this.pos));
    if (!match) this.fail("a number");
    this.pos += match[0].length;
    return Number(match[0]);
  }

  /** One public key part: `@i`, an inline key, or one wrapped as shrincs(...)/p521(...). */
  part(scheme: number): number {
    if (this.accept("@")) {
      const index = this.number();
      if (index >= this.keysInfo.length) this.fail(`a key @${index} to exist`);
      return index;
    }
    for (const wrapper of ["shrincs(", "p521("]) {
      if (this.accept(wrapper)) {
        const index = this.part(scheme);
        this.expect(")");
        return index;
      }
    }
    const match = /^(\[[^\]]*\])?[0-9a-fA-F]+/.exec(this.text.slice(this.pos));
    if (!match) this.fail("a key");
    this.pos += match[0].length;
    const info = parseKeyInfo(match[0]);
    if (info.scheme !== scheme)
      this.fail(`a key of ${PUBKEY_SIZES[scheme]} bytes`);
    const hex = info.pubkey.toString("hex");
    let index = this.indexOfKey.get(hex);
    if (index === undefined) {
      index = this.keysInfo.push(formatKeyInfo(info)) - 1;
      this.indexOfKey.set(hex, index);
    }
    return index;
  }

  key(): MrKey {
    let key: MrKey;
    if (this.accept("shrincs(")) {
      key = {
        schemes: SCHEME_SHRINCS,
        keyIndexes: [this.part(SCHEME_SHRINCS)],
      };
    } else if (this.accept("hybrid(")) {
      const keyIndexes = [this.part(SCHEME_SHRINCS)];
      this.expect(",");
      keyIndexes.push(this.part(SCHEME_P521));
      let schemes = SCHEME_SHRINCS | SCHEME_P521;
      if (this.accept(",")) {
        keyIndexes.push(this.part(SCHEME_SECP256K1));
        schemes |= SCHEME_SECP256K1;
      }
      key = { schemes, keyIndexes };
    } else if (this.accept("p521(")) {
      const keyIndexes = [this.part(SCHEME_P521)];
      let schemes = SCHEME_P521;
      if (this.accept(",")) {
        keyIndexes.push(this.part(SCHEME_SECP256K1));
        schemes |= SCHEME_SECP256K1;
      }
      key = { schemes, keyIndexes };
    } else {
      this.fail("shrincs(), hybrid() or p521()");
    }
    this.expect(")");
    return key;
  }

  leaf(): MrLeaf {
    let leaf: MrLeaf;
    if (this.accept("pk_mr(")) {
      leaf = { threshold: null, keys: [this.key()] };
    } else if (this.accept("multi_mr(")) {
      const threshold = this.number();
      const keys: MrKey[] = [];
      while (this.accept(",")) keys.push(this.key());
      if (!(threshold >= 1 && threshold <= keys.length && keys.length <= 16)) {
        throw new Error("multi_mr needs 1 <= k <= n <= 16");
      }
      leaf = { threshold, keys };
    } else {
      this.fail("pk_mr() or multi_mr()");
    }
    this.expect(")");
    if (new Set(leaf.keys.map(isPqcKey)).size !== 1) {
      throw new Error("A leaf can't mix PQC and ECC keys");
    }
    return leaf;
  }

  tree(): MrTree {
    if (this.accept("{")) {
      const left = this.tree();
      this.expect(",");
      const right = this.tree();
      this.expect("}");
      return [left, right];
    }
    return this.leaf();
  }
}

const stripChecksum = (text: string) =>
  text.trim().replace(/#[a-z0-9]{8}$/, "");

export function parseDescriptor(
  text: string,
  keysInfo: string[] = [],
): { tree: MrTree; keysInfo: string[] } {
  const body = stripChecksum(text).replace(/\s+/g, "");
  const parser = new Parser(body, keysInfo);
  parser.expect("mr(");
  const tree = parser.tree();
  parser.expect(")");
  if (parser.pos !== body.length) parser.fail("the end of the descriptor");
  return { tree, keysInfo: parser.keysInfo };
}

function serializeKey(key: MrKey, show: (i: number) => string): string {
  const parts = key.keyIndexes.map(show).join(",");
  if (key.schemes === SCHEME_SHRINCS) return `shrincs(${parts})`;
  return isPqcKey(key) ? `hybrid(${parts})` : `p521(${parts})`;
}

function serializeTree(tree: MrTree, show: (i: number) => string): string {
  if (!isLeaf(tree)) {
    return `{${serializeTree(tree[0], show)},${serializeTree(tree[1], show)}}`;
  }
  const keys = tree.keys.map((k) => serializeKey(k, show));
  return tree.threshold === null
    ? `pk_mr(${keys[0]})`
    : `multi_mr(${[tree.threshold, ...keys].join(",")})`;
}

/** The Ledger wallet-policy template: `mr(...)` with `@i` keys. */
export const toTemplate = (tree: MrTree) =>
  `mr(${serializeTree(tree, (i) => `@${i}`)})`;

// BIP 380 descriptor checksum.
const INPUT_CHARSET =
  "0123456789()[],'/*abcdefgh@:$%{}IJKLMNOPQRSTUVWXYZ&+-.;<=>?!^_|~ijklmnopqrstuvwxyzABCDEFGH`#\"\\ ";
const CHECKSUM_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const GENERATOR = [
  0xf5dee51989n,
  0xa9fdca3312n,
  0x1bab10e32dn,
  0x3706b1677an,
  0x644d626ffdn,
];

function polymod(c: bigint, value: number): bigint {
  const c0 = c >> 35n;
  let next = ((c & 0x7ffffffffn) << 5n) ^ BigInt(value);
  GENERATOR.forEach((g, i) => {
    if ((c0 >> BigInt(i)) & 1n) next ^= g;
  });
  return next;
}

export function descriptorChecksum(descriptor: string): string {
  let c = 1n;
  let cls = 0;
  let count = 0;
  for (const ch of descriptor) {
    const pos = INPUT_CHARSET.indexOf(ch);
    if (pos < 0) throw new Error(`Invalid descriptor character: ${ch}`);
    c = polymod(c, pos & 31);
    cls = cls * 3 + (pos >> 5);
    if (++count === 3) {
      c = polymod(c, cls);
      cls = 0;
      count = 0;
    }
  }
  if (count > 0) c = polymod(c, cls);
  for (let i = 0; i < 8; i++) c = polymod(c, 0);
  c ^= 1n;
  return Array.from(
    { length: 8 },
    (_, j) => CHECKSUM_CHARSET[Number((c >> BigInt(5 * (7 - j))) & 31n)],
  ).join("");
}

// ---------------------------------------------------------------------------
// The policy: scripts, tree hashes, address
// ---------------------------------------------------------------------------

export interface LeafInfo {
  leaf: MrLeaf;
  script: Buffer;
  leafVersion: number;
  leafHash: Buffer;
  controlBlock: Buffer;
  /** The keys as the script pushes them, in script order. */
  scriptKeys: Buffer[];
  /** Distance from the root. */
  depth: number;
}

/** BIP 341 TapLeaf hash, which commits to the leaf version. */
export const leafHash = (script: Buffer, leafVersion: number) =>
  taggedHash(
    "TapLeaf",
    Buffer.concat([
      Buffer.from([leafVersion]),
      compactSize(script.length),
      script,
    ]),
  );

export const branchHash = (a: Buffer, b: Buffer) =>
  taggedHash(
    "TapBranch",
    Buffer.compare(a, b) <= 0 ? Buffer.concat([a, b]) : Buffer.concat([b, a]),
  );

/** Human-readable parts of P2MR addresses. */
export const HRP = {
  mainnet: "bc",
  testnet: "tb",
  signet: "tb",
  regtest: "bcrt",
};

export function p2mrAddress(merkleRoot: Buffer, hrp: string): string {
  return btcAddress.toBech32(merkleRoot, 2, hrp);
}

/** The witness program of a `…1z…` address, or null if it isn't P2MR. */
export function decodeP2mrAddress(address: string): Buffer | null {
  try {
    const { version, data } = btcAddress.fromBech32(address);
    return version === 2 && data.length === 32 ? data : null;
  } catch {
    return null;
  }
}

export const p2mrScriptPubKey = (merkleRoot: Buffer) =>
  Buffer.concat([Buffer.from([OP_2, 32]), merkleRoot]);

export class MrPolicy {
  readonly tree: MrTree;
  readonly keysInfo: string[];
  readonly keys: KeyInfo[];
  readonly template: string;
  readonly merkleRoot: Buffer;
  private readonly leafInfos: LeafInfo[] = [];

  constructor(descriptor: string, keysInfo: string[] = []) {
    const parsed = parseDescriptor(descriptor, keysInfo);
    this.tree = parsed.tree;
    this.keysInfo = parsed.keysInfo;
    this.keys = this.keysInfo.map(parseKeyInfo);
    this.template = toTemplate(this.tree);

    const pubkeys = this.keys.map((k) => k.pubkey);
    const found: Array<{ leaf: MrLeaf; branch: Buffer[]; depth: number }> = [];
    const visit = (tree: MrTree, depth: number): Buffer => {
      if (isLeaf(tree)) {
        found.push({ leaf: tree, branch: [], depth });
        return leafHash(leafScript(tree, pubkeys), leafVersionOf(tree));
      }
      const first = found.length;
      const left = visit(tree[0], depth + 1);
      const middle = found.length;
      const right = visit(tree[1], depth + 1);
      found.slice(first, middle).forEach((f) => f.branch.push(right));
      found.slice(middle).forEach((f) => f.branch.push(left));
      return branchHash(left, right);
    };
    this.merkleRoot = visit(this.tree, 0);

    found.forEach(({ leaf, branch, depth }) => {
      const script = leafScript(leaf, pubkeys);
      const version = leafVersionOf(leaf);
      this.leafInfos.push({
        leaf,
        script,
        leafVersion: version,
        leafHash: leafHash(script, version),
        controlBlock: Buffer.concat([Buffer.from([version | 1]), ...branch]),
        scriptKeys: leaf.keys.map((k) => scriptKey(k, pubkeys)),
        depth,
      });
    });
  }

  /** The leaves, in the order of the descriptor. */
  get leaves(): LeafInfo[] {
    return this.leafInfos;
  }

  get scriptPubKey(): Buffer {
    return p2mrScriptPubKey(this.merkleRoot);
  }

  address(hrp = HRP.signet): string {
    return p2mrAddress(this.merkleRoot, hrp);
  }

  /** The descriptor with its keys written out, as BDK and SHRINCSNET take it. */
  inlineDescriptor({ origins = false } = {}): string {
    const show = (i: number) =>
      origins
        ? formatKeyInfo(this.keys[i])
        : this.keys[i].pubkey.toString("hex");
    const body = `mr(${serializeTree(this.tree, show)})`;
    return `${body}#${descriptorChecksum(body)}`;
  }

  /**
   * Problems that make the policy unsafe or unusable. Consensus lets anyone
   * spend a one-leaf tree; without a PQC leaf, the coins are stuck once the
   * Tripwire disables ECC leaves.
   */
  warnings(): string[] {
    const warnings: string[] = [];
    if (this.leafInfos.length < 2) {
      warnings.push(
        "A tree of one leaf can be spent by anyone. Use at least two leaves.",
      );
    }
    if (!this.leafInfos.some((l) => l.leafVersion === LEAF_VERSION_PQC)) {
      warnings.push(
        "There is no post-quantum leaf: if the Tripwire trips, these coins can't move.",
      );
    }
    if (this.leafInfos.some((l) => l.depth > MAX_POLICY_DEPTH)) {
      warnings.push(
        `Leaves deeper than ${MAX_POLICY_DEPTH} levels can't be signed by the Ledger prototype.`,
      );
    }
    return warnings;
  }
}
