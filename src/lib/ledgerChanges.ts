import { Prisma } from "@prisma/client";
import { dayOf } from "@/lib/dates";
import prisma from "@/lib/prisma";
import type { LedgerChange, SplitDetails, TradeDetails } from "@/lib/types";

const withAsset = Prisma.validator<Prisma.TransactionDefaultArgs>()({ include: { asset: true } });
const splitWithAsset = Prisma.validator<Prisma.StockSplitDefaultArgs>()({ include: { asset: true, correction: true } });

const tradeDetails = (t: Prisma.TransactionGetPayload<typeof withAsset>): TradeDetails => ({
  ticker: t.asset?.ticker ?? t.type,
  assetName: t.asset?.companyName ?? t.type,
  currency: t.asset?.currency ?? "USD",
  type: t.type,
  date: dayOf(t.date),
  quantity: t.quantity.toNumber(),
  pricePerShare: t.executionPrice.toNumber(),
  fee: t.fee.toNumber(),
});

const splitDetails = (s: Prisma.StockSplitGetPayload<typeof splitWithAsset>): SplitDetails => ({
  id: s.id,
  ticker: s.asset.ticker,
  assetName: s.asset.companyName,
  newShares: s.newShares.toNumber(),
  oldShares: s.oldShares.toNumber(),
  effectiveDate: dayOf(s.effectiveDate),
  counts: s.correction === null,
});

// What was changed after it was entered, newest first: edits with both versions, removed trades, and splits.
// Trades are shown as they were entered, in the shares of their own day.
export async function getLedgerChanges(userId: string): Promise<LedgerChange[]> {
  const [corrections, splits] = await Promise.all([
    prisma.correction.findMany({
      where: { userId, transactionId: { not: null } },
      include: { transaction: withAsset, replacement: withAsset },
    }),
    prisma.stockSplit.findMany({ where: { userId }, ...splitWithAsset }),
  ]);

  const trades = corrections.map(({ id, createdAt, transaction, replacement }): LedgerChange => {
    const change = { id, changedAt: createdAt.toISOString(), before: tradeDetails(transaction!) };
    return replacement ? { ...change, kind: "edited", after: tradeDetails(replacement) } : { ...change, kind: "removed" };
  });
  const recorded = splits.flatMap((s): LedgerChange[] => {
    const split = splitDetails(s);
    const change = { id: s.id, changedAt: s.createdAt.toISOString(), kind: "split recorded" as const, split };
    if (!s.correction) return [change];
    return [change, { id: s.correction.id, changedAt: s.correction.createdAt.toISOString(), kind: "split removed", split }];
  });

  return [...trades, ...recorded].sort((a, b) => (a.changedAt < b.changedAt ? 1 : a.changedAt > b.changedAt ? -1 : 0));
}
