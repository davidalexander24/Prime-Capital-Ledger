import { Decimal } from "@/lib/ledger";
import type { LedgerTrade } from "@/lib/requestData";
import type { TransactionRecord } from "@/lib/types";

// A trade as the tables show it, in today's shares: money paid for a purchase
// with its fee, money received for a sale after its fee.
export function toTransactionRecord(t: LedgerTrade): TransactionRecord {
  // A split changes shares and price, never the money.
  const gross = new Decimal(t.asTraded.quantity).times(t.asTraded.executionPrice);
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
    asTraded: { quantity: t.asTraded.quantity.toNumber(), pricePerShare: t.asTraded.executionPrice.toNumber() },
    grossValue: gross.toNumber(),
    totalFees: t.fee.toNumber(),
    netValue: net.toNumber(),
    currency: t.asset?.currency ?? "USD",
  };
}
