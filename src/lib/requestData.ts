import { cache } from "react";
import prisma from "@/lib/prisma";
import { currencyForTicker, type Currency } from "@/lib/currency";
import { addDays, dayOf, FIRST_TRADE_DAY, todayInJakarta } from "@/lib/dates";
import { converter, replay, type Replay, type ToBase, type Trade } from "@/lib/ledger";
import { getHistoricalPrices, getUsdIdrRate } from "@/lib/marketData";

// Request-scoped memoization. React's cache() dedupes these across every
// server function invoked during a single page render, so the dashboard's
// parallel actions share one DB query, one replay and one quote batch instead
// of repeating them. Only valid for server-side use within a render pass.

// Used only when neither a live rate nor any past one can be loaded.
const FALLBACK_USD_IDR = 16000;

// Prices are asked for from a month before the first trade, so that a trade on
// a weekend or a holiday finds the close before it. The Indonesian exchange has
// closed for 11 days in a row (28 March to 7 April 2025).
const LOOKBACK_DAYS = 30;

export function historyStart(firstTrade: string): string {
  const day = firstTrade > FIRST_TRADE_DAY ? addDays(firstTrade, -LOOKBACK_DAYS) : FIRST_TRADE_DAY;
  return day > FIRST_TRADE_DAY ? day : FIRST_TRADE_DAY;
}

// Full transaction ledger with asset relation, in the order the trades were
// made and entered. Dates have no time, so the entry order decides within one.
export const getLedger = cache(async (userId: string) => {
  return prisma.transaction.findMany({
    where: { userId },
    include: { asset: true },
    orderBy: [{ date: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  });
});

export const getCompanyNames = cache(async (userId: string): Promise<Map<string, string>> => {
  const ledger = await getLedger(userId);
  return new Map(ledger.flatMap((t) => (t.asset ? [[t.asset.ticker, t.asset.companyName]] : [])));
});

// User's base currency, defaulting to IDR.
export const getUserBaseCurrency = cache(async (userId: string): Promise<Currency> => {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { baseCurrency: true },
  });
  return user?.baseCurrency === "USD" ? "USD" : "IDR";
});

// Live USD/IDR rate, deduped to one Redis read per request.
export const getCachedUsdIdrRate = cache(async () => {
  return getUsdIdrRate();
});

export interface ReplayedLedger {
  baseCurrency: Currency;
  today: string;
  trades: Trade[];
  replay: Replay;
  toBase: ToBase;
  // Rupiah for one dollar today, or null when nothing has to be converted.
  fxRate: number | null;
  // What Yahoo has no answer for, in words for the user.
  unavailable: string[];
}

// The ledger turned into positions, cost and realized profit. Every page
// starts from this one replay.
export const getReplayedLedger = cache(async (userId: string): Promise<ReplayedLedger> => {
  const [transactions, baseCurrency, liveRate] = await Promise.all([
    getLedger(userId),
    getUserBaseCurrency(userId),
    getCachedUsdIdrRate(),
  ]);
  const today = todayInJakarta();
  // Compared as dates: as text, a year of five digits ("+020226-07-06") comes
  // before today, and the form used to accept one.
  const trades: Trade[] = transactions.flatMap((t) =>
    t.asset && t.date.getTime() <= Date.parse(today)
      ? [
          {
            id: t.id,
            type: t.type,
            ticker: t.asset.ticker,
            quantity: t.quantity,
            price: t.executionPrice,
            fee: t.fee,
            date: dayOf(t.date),
            createdAt: t.createdAt,
          },
        ]
      : []
  );

  const converted = trades.find((t) => currencyForTicker(t.ticker) !== baseCurrency);
  const history = converted ? await getHistoricalPrices("USDIDR=X", historyStart(converted.date)) : null;
  const pastRates = history?.closes ?? [];
  const fxRate = liveRate ?? pastRates.at(-1)?.close ?? FALLBACK_USD_IDR;
  const toBase = converter(baseCurrency, [...pastRates, { date: today, close: fxRate }]);

  return {
    baseCurrency,
    today,
    trades,
    replay: replay(trades, today, toBase),
    toBase,
    fxRate: converted ? fxRate : null,
    unavailable: converted && pastRates.length === 0 ? ["USD/IDR"] : [],
  };
});
