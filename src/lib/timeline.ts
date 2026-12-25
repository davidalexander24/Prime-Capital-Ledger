import { createHash } from "node:crypto";
import { cache } from "react";
import type { Currency } from "@/lib/currency";
import { dayOf } from "@/lib/dates";
import { performance, valueByDay, type Close } from "@/lib/ledger";
import { getHistoricalPrices } from "@/lib/marketData";
import { firstTradeDay, getPortfolioToday } from "@/lib/portfolio";
import { redis } from "@/lib/redis";
import { getCountedTrades, getReplayedLedger, historyStart, type CountedTrades, type ReplayedLedger } from "@/lib/requestData";
import type { PortfolioValuationPoint } from "@/lib/types";

const HISTORY_TTL = 60 * 60 * 12; // 12 hours
const UNFINISHED_HISTORY_TTL = 60 * 15; // 15 minutes

// Ratios, so 0.1 is 10%.
export interface PortfolioPerformance {
  months: { month: string; return: number; cumulative: number }[];
  maxDrawdown: number;
  sharpe: number;
  winRate: number;
  averageMonth: number;
}

// Everything up to the last close. It changes only when a trade does or when
// the calendar day does.
interface PortfolioHistory {
  points: PortfolioValuationPoint[];
  performance: PortfolioPerformance;
  // Tickers Yahoo has no closes for. They count at the price of their trades.
  unpriced: string[];
}

export interface PortfolioTimeline {
  baseCurrency: Currency;
  // One point per trading day, then today at live prices.
  valuationSeries: PortfolioValuationPoint[];
  performance: PortfolioPerformance;
  realizedByCurrency: Record<Currency, number>;
  finalHoldings: { ticker: string; shares: number }[];
  // What Yahoo has no answer for, in words for the user.
  unavailable: string[];
}

export const buildPortfolioTimeline = cache(async (userId: string): Promise<PortfolioTimeline> => {
  const [portfolio, { points, performance, unpriced }] = await Promise.all([
    getPortfolioToday(userId),
    getHistory(userId),
  ]);
  const { baseCurrency, replay, totals, today } = portfolio;

  const valuationSeries = replay.steps.length
    ? [
        ...points,
        {
          date: today,
          totalMarketValue: totals.marketValue.toNumber(),
          totalCostBasis: totals.cost.toNumber(),
          unrealizedPnL: totals.unrealized.toNumber(),
          purchasesToDate: replay.purchases.toNumber(),
          proceedsToDate: replay.proceeds.toNumber(),
        },
      ]
    : [];

  return {
    baseCurrency,
    valuationSeries,
    performance,
    realizedByCurrency: { USD: replay.realized.USD.toNumber(), IDR: replay.realized.IDR.toNumber() },
    finalHoldings: totals.holdings.map((h) => ({ ticker: h.ticker, shares: h.shares.toNumber() })),
    unavailable: [...new Set([...portfolio.unavailable, ...unpriced])],
  };
});

// The history is kept in Redis, so a page load doesn't fetch every ticker's
// closes and value every day again.
async function getHistory(userId: string): Promise<PortfolioHistory> {
  const cacheKey = `history:${userId}:${signature(await getCountedTrades(userId))}`;
  try {
    const cached = await redis.get<PortfolioHistory>(cacheKey);
    if (cached) return cached;
  } catch (error) {
    console.warn(`[CACHE WARNING] history read failed for ${userId}:`, error);
  }

  const ledger = await getReplayedLedger(userId);
  const tickers = ledger.replay.positions.map((p) => p.ticker);
  const histories = await Promise.all(
    tickers.map((ticker) => getHistoricalPrices(ticker, historyStart(firstTradeDay(ledger, ticker))))
  );
  const history = summarize(ledger, new Map(tickers.map((ticker, i) => [ticker, histories[i]?.closes ?? []])));

  // The result of a failed request would stay on the page for hours.
  if (histories.every((h) => h !== null) && ledger.unavailable.length === 0) {
    const finished = ledger.ratesComplete && histories.every((h) => h.complete);
    try {
      await redis.set(cacheKey, history, { ex: finished ? HISTORY_TTL : UNFINISHED_HISTORY_TTL });
    } catch (error) {
      console.warn(`[CACHE WARNING] history write failed for ${userId}:`, error);
    }
  }
  return history;
}

// Changes with anything the history is made of: every field of every trade,
// the base currency and the day (UTC, because that is when a close counts).
function signature({ baseCurrency, trades }: CountedTrades): string {
  const parts = [dayOf(new Date()), baseCurrency, trades];
  return createHash("sha256").update(JSON.stringify(parts)).digest("base64url");
}

function summarize({ replay, toBase }: ReplayedLedger, closes: Map<string, Close[]>): PortfolioHistory {
  const utcToday = dayOf(new Date());
  const days = valueByDay(replay.steps, closes, toBase);
  const { months, maxDrawdown, sharpe, winRate, averageMonth } = performance(days);

  let purchases = replay.purchases.times(0);
  let proceeds = purchases;
  return {
    points: days.map((day) => {
      purchases = purchases.plus(day.purchases);
      proceeds = proceeds.plus(day.proceeds);
      return {
        date: day.date,
        totalMarketValue: day.value.toNumber(),
        totalCostBasis: day.cost.toNumber(),
        unrealizedPnL: day.value.minus(day.cost).toNumber(),
        purchasesToDate: purchases.toNumber(),
        proceedsToDate: proceeds.toNumber(),
      };
    }),
    performance: {
      months: months.map((m) => ({ month: m.month, return: m.return.toNumber(), cumulative: m.cumulative.toNumber() })),
      maxDrawdown: maxDrawdown.toNumber(),
      sharpe: sharpe.toNumber(),
      winRate: winRate.toNumber(),
      averageMonth: averageMonth.toNumber(),
    },
    unpriced: replay.positions
      .map((p) => p.ticker)
      // A trade of today has no close yet, which is nothing to report.
      .filter((ticker) => !closes.get(ticker)?.length && replay.steps.some((s) => s.after.ticker === ticker && s.date < utcToday)),
  };
}
