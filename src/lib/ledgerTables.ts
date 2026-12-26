import type { Prisma } from "@prisma/client";
import { currencyForTicker } from "@/lib/currency";
import { getSessionUserId } from "@/lib/auth";
import { dayOf } from "@/lib/dates";
import { Decimal } from "@/lib/ledger";
import prisma from "@/lib/prisma";
import { inTodaysShares } from "@/lib/splits";

// Transaction, ImportSession, StockSplit and Correction only ever get new rows, and the database refuses
// anything else. A trade or a split counts until a correction points at it.
export const COUNTED = { correction: null };

export type WriteResult<T = object> = ({ success: true; message: string } & T) | { success: false; message: string };

export const refuse = (message: string) => ({ success: false as const, message });

export const CHANGED_MEANWHILE = refuse("This trade was changed or removed in the meantime. Reload the page.");
export const OUT_OF_DATE = refuse("This page is out of date. Reload it and try again.");

// The forms for a trade, an import and a split make an id when they open, and the row they write takes it. That is
// how a form that arrives twice is recognized, and a page from before this rule sends none.
export const isFormId = (id: unknown): id is string =>
  typeof id === "string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id);

// Answers for whoever is signed in. What went wrong is for the log, not for the page.
export async function forUser<T = object>(
  work: (userId: string) => Promise<WriteResult<T>>
): Promise<WriteResult<T>> {
  try {
    const userId = await getSessionUserId();
    return userId ? await work(userId) : refuse("Unauthorized");
  } catch (error: unknown) {
    console.error("A write to the ledger failed:", error);
    return refuse("That didn't go through. Try again, nothing is saved twice.");
  }
}

// The only way to write to the ledger. The row of the user is locked first, so the writes of one user take
// turns and each sees what the one before it did. The lock ends with the transaction, which also works through
// a connection pooler, and the timeout frees it if this server dies while holding it.
// Inside, only `tx` is used and nothing is fetched: the others are waiting.
export function writeLedger<T = object>(
  userId: string,
  work: (tx: Prisma.TransactionClient) => Promise<WriteResult<T>>
): Promise<WriteResult<T>> {
  const write = prisma.$transaction(
    async (tx) => {
      const owner = await tx.$queryRaw<unknown[]>`
        SELECT "id", set_config('idle_in_transaction_session_timeout', '10000', true)
        FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
      if (owner.length === 0) return refuse("This account no longer exists.");
      const result = await work(tx);
      if (result.success) await checkSize(tx, userId);
      return result;
    },
    { maxWait: 15_000, timeout: 30_000 }
  );
  return write.catch((error: unknown) => {
    if (error instanceof TooLarge) return refuse(error.message);
    throw error;
  });
}

// Thrown inside the transaction, so that what was just written is taken back.
class TooLarge extends Error {}

// Every trade also has to fit into its columns in today's shares: 50,000 shares and a split of 1,000,000 for 1
// don't. It doesn't matter which of the two came first, or whether another split was removed, so this looks at the
// ledger as the write left it. The way back in prisma/rollback stores the trades like that.
async function checkSize(tx: Prisma.TransactionClient, userId: string) {
  const splits = await tx.stockSplit.findMany({ where: { userId, ...COUNTED }, include: { asset: true } });
  if (splits.length === 0) return;
  const trades = await tx.transaction.findMany({
    where: { userId, assetId: { in: splits.map((s) => s.assetId) }, ...COUNTED },
  });
  for (const trade of trades) {
    const { quantity, executionPrice, fee } = inTodaysShares(trade, splits);
    if (fits({ quantity: asStored.quantity(quantity), executionPrice: asStored.money(executionPrice), fee })) continue;
    const { ticker } = splits.find((s) => s.assetId === trade.assetId)!.asset;
    throw new TooLarge(
      `With the splits recorded for ${ticker}, a trade gets too large for the ledger. Check the numbers and the dates.`
    );
  }
}

// The ids of these tickers, with rows for the new ones. Assets are shared by every user, so this happens before
// the transaction: inside it, two users with the same tickers in another order would wait for each other forever.
export async function assetIds(companyNames: Map<string, string>): Promise<Map<string, string>> {
  const known = await prisma.asset.findMany({ where: { ticker: { in: [...companyNames.keys()] } } });
  const ids = new Map<string, string>();
  for (const [ticker, name] of companyNames) {
    const placeholder = `${ticker} Inc`;
    const companyName = name.trim() || placeholder;
    // Derived here rather than taken from the browser. A row with the wrong currency heals.
    const currency = currencyForTicker(ticker);
    const existing = known.find((a) => a.ticker === ticker);
    const nameless = !existing?.companyName.trim() || existing.companyName === placeholder;
    if (existing && existing.currency === currency && !(nameless && companyName !== existing.companyName)) {
      ids.set(ticker, existing.id);
      continue;
    }
    const { id } = await prisma.asset.upsert({
      where: { ticker },
      update: nameless && companyName !== placeholder ? { companyName, currency } : { currency },
      create: { ticker, companyName, currency },
    });
    ids.set(ticker, id);
  }
  return ids;
}

export interface TradeFields {
  assetId: string;
  type: "BUY" | "SELL";
  quantity: Prisma.Decimal;
  executionPrice: Prisma.Decimal;
  fee: Prisma.Decimal;
  date: Date;
}

// As the columns will keep them, so that they can be compared with what is stored.
export const asStored = {
  quantity: (value: Prisma.Decimal.Value) => new Decimal(value).toDecimalPlaces(9),
  money: (value: Prisma.Decimal.Value) => new Decimal(value).toDecimalPlaces(4),
  date: (value: string) => new Date(dayOf(new Date(value))),
};

// Whether the columns have room: Decimal(19, 9) and Decimal(19, 4).
export const fits = ({ quantity, executionPrice, fee }: Pick<TradeFields, "quantity" | "executionPrice" | "fee">) =>
  quantity.lt(1e10) && executionPrice.lt(1e15) && fee.abs().lt(1e15);

export const sameTrade = (stored: Omit<TradeFields, "type" | "assetId"> & { type: string; assetId: string | null }, fields: TradeFields) =>
  stored.assetId === fields.assetId &&
  stored.type === fields.type &&
  stored.quantity.equals(fields.quantity) &&
  stored.executionPrice.equals(fields.executionPrice) &&
  stored.fee.equals(fields.fee) &&
  dayOf(stored.date) === dayOf(fields.date);

// The id of an edited trade: "abc", then "abc.2", "abc.3". Trades entered at the same moment replay by id, and
// this one sorts exactly where the first was. A new id could put a sale before its purchase.
export function nextVersionId({ id, replaces }: { id: string; replaces: unknown }): string {
  if (!replaces) return `${id}.2`;
  const dot = id.lastIndexOf(".");
  return `${id.slice(0, dot)}.${Number(id.slice(dot + 1)) + 1}`;
}
