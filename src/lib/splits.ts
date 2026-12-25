import type { Prisma } from "@prisma/client";
import { Decimal } from "@/lib/ledger";

export interface Split {
  assetId: string;
  newShares: Prisma.Decimal;
  oldShares: Prisma.Decimal;
  effectiveDate: Date;
}

interface StoredTrade {
  assetId: string | null;
  date: Date;
  quantity: Prisma.Decimal;
  executionPrice: Prisma.Decimal;
}

// The ledger keeps a trade in the shares of its own day. Yahoo's old prices are already in today's
// shares, so every split after the trade is counted in here, and nothing stored changes.
export function inTodaysShares<T extends StoredTrade>(trade: T, splits: Split[]) {
  const asTraded = { quantity: trade.quantity, executionPrice: trade.executionPrice };
  const later = splits.filter((s) => s.assetId === trade.assetId && s.effectiveDate > trade.date);
  if (later.length === 0) return { ...trade, asTraded };

  // Multiplied first and divided once, so that a 3-for-1 and a 1-for-3 cancel out exactly.
  const product = (pick: (s: Split) => Prisma.Decimal) =>
    later.reduce((all, split) => all.times(pick(split)), new Decimal(1));
  const newShares = product((s) => s.newShares);
  const oldShares = product((s) => s.oldShares);
  return {
    ...trade,
    quantity: new Decimal(trade.quantity).times(newShares).div(oldShares),
    executionPrice: new Decimal(trade.executionPrice).times(oldShares).div(newShares),
    asTraded,
  };
}
