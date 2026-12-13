// @vitest-environment node
import { describe, expect, it } from "vitest";
import { collectMrSignatures, mrKeyPath, parsePath } from "./client";
import { createVarint } from "./varint";

const BEGIN = 0xfffffffd;
const CHUNK = 0xfffffffc;

const begin = (input: number, key: Buffer, leafHash: Buffer, length: number) =>
  Buffer.concat([
    createVarint(BEGIN),
    createVarint(input),
    Buffer.from([key.length + 32]),
    key,
    leafHash,
    createVarint(length),
  ]);
const chunk = (input: number, bytes: Buffer) =>
  Buffer.concat([createVarint(CHUNK), createVarint(input), bytes]);

describe("collectMrSignatures", () => {
  const key = Buffer.concat([Buffer.from([0x01]), Buffer.alloc(48, 0xab)]);
  const leaf = Buffer.alloc(32, 0xcd);
  const signature = Buffer.from(Array.from({ length: 600 }, (_, i) => i % 251));

  it("reassembles a signature sent in parts", () => {
    const yields = [
      begin(1, key, leaf, signature.length),
      chunk(1, signature.subarray(0, 240)),
      chunk(1, signature.subarray(240, 480)),
      chunk(1, signature.subarray(480)),
    ];
    expect(collectMrSignatures(yields)).toEqual([
      { inputIndex: 1, scriptKey: key, leafHash: leaf, signature },
    ]);
  });

  it("ignores yields for other kinds of input", () => {
    const legacy = Buffer.concat([
      createVarint(0),
      Buffer.from([33]),
      Buffer.alloc(33),
      Buffer.alloc(71),
    ]);
    const yields = [
      legacy,
      begin(0, key, leaf, 3),
      chunk(0, Buffer.from([1, 2, 3])),
    ];
    expect(collectMrSignatures(yields)).toHaveLength(1);
  });

  it("rejects incomplete or out-of-order parts", () => {
    expect(() =>
      collectMrSignatures([begin(0, key, leaf, 10), chunk(0, Buffer.alloc(4))]),
    ).toThrow(/incomplete/);
    expect(() =>
      collectMrSignatures([begin(0, key, leaf, 4), chunk(1, Buffer.alloc(4))]),
    ).toThrow(/unexpected/);
    expect(() =>
      collectMrSignatures([begin(0, key, leaf, 2), chunk(0, Buffer.alloc(3))]),
    ).toThrow(/too long/);
  });
});

describe("paths", () => {
  it("encodes the device's P2MR key paths", () => {
    expect(mrKeyPath(1, 0, 2)).toBe("m/360'/1'/0'/2'");
    expect(parsePath("m/360'/1'/0'/0'")).toEqual([
      0x80000000 + 360,
      0x80000001,
      0x80000000,
      0x80000000,
    ]);
  });
});
