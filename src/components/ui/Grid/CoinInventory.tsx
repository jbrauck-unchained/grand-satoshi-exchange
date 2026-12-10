import type { Utxo } from "@/lib/types";
import { Tooltip } from "../Display/Tooltip";
import { InventoryGrid } from "./InventoryGrid";
import { InventorySlot } from "./InventorySlot";
import { ItemStack } from "./ItemStack";

/** A 7-wide grid of at least 28 slots, as in game; more coins add rows. */
const MIN_SLOTS = 28;
const COLUMNS = 7;

export const outpoint = (u: { txid: string; vout: number }) =>
  `${u.txid}:${u.vout}`;

function describe(coin: Utxo, reserved: boolean) {
  const status =
    coin.confirmations === 0
      ? "unconfirmed"
      : `${coin.confirmations} confirmation${coin.confirmations === 1 ? "" : "s"}`;
  return `${coin.valueSats.toLocaleString()} sats (${status})${
    reserved ? " - held by an offer" : ""
  }`;
}

export function CoinInventory({
  title,
  coins,
  selected,
  reserved,
  onToggle,
}: {
  title: string;
  coins: Utxo[];
  selected: ReadonlySet<string>;
  /** Coins an open offer is already spending; shown but not selectable. */
  reserved?: ReadonlySet<string>;
  onToggle: (coin: Utxo) => void;
}) {
  const slots = Math.max(
    MIN_SLOTS,
    Math.ceil(coins.length / COLUMNS) * COLUMNS,
  );
  return (
    <InventoryGrid title={title} itemCount={coins.length}>
      {Array.from({ length: slots }, (_, i) => {
        const coin = coins[i];
        if (!coin) return <InventorySlot key={`empty-${i}`} />;
        const id = outpoint(coin);
        const held = reserved?.has(id) ?? false;
        return (
          <InventorySlot
            key={id}
            selected={selected.has(id)}
            disabled={held}
            onClick={() => onToggle(coin)}
          >
            <Tooltip content={describe(coin, held)}>
              <ItemStack icon="" quantity={coin.valueSats} isUTXO />
            </Tooltip>
          </InventorySlot>
        );
      })}
    </InventoryGrid>
  );
}
