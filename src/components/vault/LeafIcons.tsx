import {
  SCHEME_P521,
  SCHEME_SECP256K1,
  SCHEME_SHRINCS,
  type LeafInfo,
} from "@/lib/p2mr/policy";

/** The player's item art for each signature scheme. */
export const SCHEME_ICONS: Record<number, { src: string; name: string }> = {
  [SCHEME_SHRINCS]: { src: "/assets/keys/shrincs.png", name: "SHRINCS" },
  [SCHEME_P521]: { src: "/assets/keys/p521.png", name: "P-521" },
  [SCHEME_SECP256K1]: { src: "/assets/keys/secp256k1.png", name: "secp256k1" },
};

/** An icon for each signature scheme the leaf's keys use. */
export function LeafIcons({
  leaf,
  height = 28,
}: {
  leaf: LeafInfo;
  height?: number;
}) {
  return (
    <>
      {[SCHEME_SHRINCS, SCHEME_P521, SCHEME_SECP256K1]
        .filter((scheme) => leaf.leaf.keys.some((k) => k.schemes & scheme))
        .map((scheme) => (
          <img
            key={scheme}
            src={SCHEME_ICONS[scheme].src}
            alt={SCHEME_ICONS[scheme].name}
            title={SCHEME_ICONS[scheme].name}
            style={{ height: `${height}px`, width: "auto" }}
          />
        ))}
    </>
  );
}
