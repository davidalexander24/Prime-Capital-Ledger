import { cache } from "react";
import { valueToday, type Totals } from "@/lib/ledger";
import { getHistoricalPrices, getMarketQuotes } from "@/lib/marketData";
import { getReplayedLedger, historyStart, type ReplayedLedger } from "@/lib/requestData";

export interface PortfolioToday extends ReplayedLedger {
  totals: Totals;
  // Live quotes, or the latest close where there is none.
  prices: Map<string, number>;
  // Today's price change in percent, for tickers with a live quote.
  changePercent: Map<string, number>;
}

// What the portfolio is worth now. The dashboard, the Portfolio page and the
// allocation chart all read these numbers, so they cannot disagree.
export const getPortfolioToday = cache(async (userId: string): Promise<PortfolioToday> => {
  const ledger = await getReplayedLedger(userId);
  // The Portfolio page also lists a ticker that was sold without a purchase.
  const listed = ledger.replay.positions.filter((p) => p.shares.gt(0) || p.missingPurchase);
  const quotes = await getMarketQuotes(listed.map((p) => p.ticker));

  const prices = new Map<string, number>();
  const changePercent = new Map<string, number>();
  const unavailable = [...ledger.unavailable];

  await Promise.all(
    listed.map(async ({ ticker, shares }) => {
      const quote = quotes.get(ticker);
      if (quote) {
        prices.set(ticker, quote.price);
        changePercent.set(ticker, quote.changePercent);
        return;
      }
      // The latest close stands in. Without one, valueToday() takes the price
      // of the latest trade.
      const history = await getHistoricalPrices(ticker, historyStart(firstTradeDay(ledger, ticker)));
      const last = history?.closes.at(-1);
      if (last) prices.set(ticker, last.close);
      else if (shares.gt(0)) unavailable.push(ticker);
    })
  );

  return {
    ...ledger,
    unavailable,
    prices,
    changePercent,
    totals: valueToday(ledger.replay, prices, ledger.today, ledger.toBase),
  };
});

export const firstTradeDay = (ledger: ReplayedLedger, ticker: string) =>
  ledger.trades.find((t) => t.ticker === ticker && t.type !== "DEPOSIT" && t.type !== "WITHDRAW")!.date;
