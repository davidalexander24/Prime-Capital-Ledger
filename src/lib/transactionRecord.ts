import type { Prisma } from "@prisma/client";
import { Decimal } from "@/lib/ledger";
import type { TransactionRecord } from "@/lib/types";

type StoredTransaction = Prisma.TransactionGetPayload<{
  include: { asset: { select: { ticker: true; companyName: true; currency: true } } };
}>;

// A ledger row as the tables show it: money paid for a purchase with its fee,
// money received for a sale after its fee.
export function toTransactionRecord(t: StoredTransaction): TransactionRecord {
  const gross = new Decimal(t.quantity).times(t.executionPrice);
  const net = {
    BUY: gross.plus(t.fee),
    SELL: gross.minus(t.fee),
    DEPOSIT: gross,
    WITHDRAW: gross.negated(),
  }[t.type];

  return {
    id: t.id,
    executedAt: t.date.toISOString(),
    ticker: t.asset?.ticker ?? t.type,
    assetName: t.asset?.companyName ?? t.type,
    type: t.type,
    quantity: t.quantity.toNumber(),
    pricePerShare: t.executionPrice.toNumber(),
    grossValue: gross.toNumber(),
    totalFees: t.fee.toNumber(),
    netValue: net.toNumber(),
    currency: t.asset?.currency ?? "USD",
  };
}
