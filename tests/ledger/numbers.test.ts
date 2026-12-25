import { randomUUID } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  breakYahoo,
  closes,
  edit,
  quote,
  rates,
  repairYahoo,
  resetLedger,
  storedTrades,
  trade,
  USER,
  weekdays,
} from "../support/ledger";
import { getAnalyticsData } from "@/app/actions/analytics";
import { getHistoricalValuations } from "@/app/actions/dashboard";
import { commitParsedTransactions, type ParsedRow } from "@/app/actions/import";
import { createManualTransaction, type LogTransactionInput } from "@/app/actions/logTransaction";
import { getPortfolioHoldings } from "@/app/actions/portfolio";
import { ValuationChart } from "@/components/charts/valuation-chart";
import { buildPortfolioTimeline } from "@/lib/timeline";

vi.mock("@/lib/prisma", async () => ({ default: (await import("../support/ledger")).prisma }));
vi.mock("@/lib/redis", async () => ({ redis: (await import("../support/ledger")).redis }));
vi.mock("yahoo-finance2", async () => ({ default: (await import("../support/ledger")).YahooFinance }));
vi.mock("@/lib/auth", async () => {
  const { USER } = await import("../support/ledger");
  return { authOptions: {}, getSessionUserId: async () => USER };
});
vi.mock("next-auth", async () => {
  const { USER } = await import("../support/ledger");
  return { getServerSession: async () => ({ user: { id: USER } }) };
});

// The definitions are in the README under "How the numbers are computed". Each
// expected number is worked out by hand.
//
// Prices are per share, TEST trades in dollars, and days without a close are
// weekends unless a test says otherwise. 6 July 2026 is a Monday.

const now = (iso: string) => vi.setSystemTime(new Date(iso));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  for (const method of ["log", "warn", "error"] as const) vi.spyOn(console, method).mockImplementation(() => {});
  resetLedger("USD");
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function analytics() {
  const { data } = await getAnalyticsData();
  const metric = (label: string) => data!.metrics.find((m) => m.label === label)!.value;
  return {
    months: data!.monthlyReturns,
    cumulative: data!.monthlyReturns.at(-1)!.cumulative,
    sharpe: metric("Sharpe Ratio"),
    drawdown: metric("Max Drawdown"),
    winRate: metric("Win Rate"),
    average: metric("Avg Return"),
  };
}

const portfolio = async () => (await getPortfolioHoldings()).data!;

const pointOn = async (date: string) =>
  (await buildPortfolioTimeline(USER)).valuationSeries.find((p) => p.date === date)!;

// Every form has an id of its own.
const log = (input: LogTransactionInput) => createManualTransaction(input, randomUUID());
const importRows = (rows: ParsedRow[]) => commitParsedTransactions(rows, "statement.pdf", randomUUID());

const row = (type: "BUY" | "SELL", quantity: number, price: number, date: string): ParsedRow => ({
  type,
  ticker: "TEST",
  companyName: "Test Inc",
  quantity,
  price,
  fee: 0,
  date: `${date}T00:00:00.000Z`,
  currency: "USD",
});

const manual = (date: string): LogTransactionInput => ({
  ticker: "TEST",
  companyName: "Test Inc",
  type: "BUY",
  inputMode: "shares",
  amount: 1,
  pricePerShare: 100,
  fee: 0,
  date,
});

describe("the simplest ledger", () => {
  beforeEach(() => {
    now("2026-07-08T06:00:00Z");
    trade("BUY", 10, "TEST", 100, "2026-07-06");
    closes("TEST", { "2026-07-06": 100, "2026-07-07": 110 });
  });

  test("10 shares bought at 100 are worth 1,100 at 110, a gain of 100", async () => {
    const { holdings } = await portfolio();
    expect(holdings).toHaveLength(1);
    expect(holdings[0]).toMatchObject({ shares: 10, costBasis: 1000, marketValue: 1100, pnl: 100, weight: 100 });
  });

  test("and the return is 10%", async () => {
    expect((await analytics()).cumulative).toBe(10);
  });
});

test("the example in the README", async () => {
  now("2026-07-09T06:00:00Z");
  closes("TEST", { "2026-07-06": 110, "2026-07-07": 121, "2026-07-08": 110 });
  trade("BUY", 10, "TEST", 100, "2026-07-06");
  trade("BUY", 10, "TEST", 110, "2026-07-07");
  trade("SELL", 15, "TEST", 121, "2026-07-08");
  const { cumulative, drawdown } = await analytics();
  const { realizedByCurrency, totalPnl } = await portfolio();
  expect({ cumulative, drawdown, realized: realizedByCurrency.USD, unrealized: totalPnl }).toEqual({
    cumulative: 18.25,
    drawdown: "2.27%",
    realized: 240,
    unrealized: 25,
  });
});

describe("a. money put in or taken out is not performance", () => {
  test("a price that never moves gives 0% return, 0 Sharpe and 0% drawdown, whatever is bought and sold", async () => {
    now("2026-10-31T06:00:00Z");
    closes("TEST", weekdays("2026-07-06", "2026-10-30", 100));
    trade("BUY", 10, "TEST", 100, "2026-07-06");
    trade("BUY", 10, "TEST", 100, "2026-08-12");
    trade("BUY", 20, "TEST", 100, "2026-09-15");
    trade("SELL", 20, "TEST", 100, "2026-10-14");
    const { months, sharpe, drawdown } = await analytics();
    expect({ monthly: months.map((m) => m.monthly), sharpe, drawdown }).toEqual({
      monthly: [0, 0, 0, 0],
      sharpe: "0.00",
      drawdown: "0.00%",
    });
  });

  // The same in both base currencies, with a share that is sold out and bought
  // again, trades on a weekend and amounts that don't divide evenly.
  test.each(["USD", "IDR"] as const)("the same for two flat shares and a flat dollar, in %s", async (base) => {
    resetLedger(base);
    now("2026-10-31T06:00:00Z");
    rates(weekdays("2026-07-06", "2026-10-30", 16_333));
    closes("TEST", weekdays("2026-07-06", "2026-10-30", 33.37));
    closes("BBCA.JK", weekdays("2026-07-06", "2026-10-30", 7_325));
    trade("BUY", 0.123456789, "TEST", 33.37, "2026-07-06");
    trade("BUY", 700, "BBCA.JK", 7_325, "2026-07-11");
    trade("SELL", 300, "BBCA.JK", 7_325, "2026-08-04");
    trade("BUY", 7, "TEST", 33.37, "2026-08-04");
    trade("SELL", 400, "BBCA.JK", 7_325, "2026-08-23");
    trade("BUY", 1_100, "BBCA.JK", 7_325, "2026-09-15");
    trade("SELL", 3, "TEST", 33.37, "2026-09-15");
    const { months, sharpe, drawdown, winRate, average } = await analytics();
    expect({ months: months.map((m) => [m.monthly, m.cumulative]), sharpe, drawdown, winRate, average }).toEqual({
      months: [[0, 0], [0, 0], [0, 0], [0, 0]],
      sharpe: "0.00",
      drawdown: "0.00%",
      winRate: "0.0%",
      average: "0.00%",
    });
    const { lifetimePnl, lifetimeReturnPct } = await portfolio();
    expect(lifetimePnl).toBeCloseTo(0, 6);
    expect(lifetimeReturnPct).toBeCloseTo(0, 9);
  });

  // Tuesday 1,100 / 1,000 = +10%. Wednesday 2,200 / (1,100 + 1,100 bought) = 0%.
  test("a purchase after a 10% rise leaves the return at 10%", async () => {
    now("2026-07-09T06:00:00Z");
    closes("TEST", { "2026-07-06": 100, "2026-07-07": 110, "2026-07-08": 110 });
    trade("BUY", 10, "TEST", 100, "2026-07-06");
    trade("BUY", 10, "TEST", 110, "2026-07-08");
    expect((await analytics()).cumulative).toBe(10);
  });

  // Tuesday (110 left + 990 received) / 1,000 = +10%.
  test("selling 90% of a position that rose 10% gives 10%", async () => {
    now("2026-07-08T06:00:00Z");
    closes("TEST", { "2026-07-06": 100, "2026-07-07": 110 });
    trade("BUY", 10, "TEST", 100, "2026-07-06");
    trade("SELL", 9, "TEST", 110, "2026-07-07");
    const { cumulative, drawdown } = await analytics();
    expect({ cumulative, drawdown }).toEqual({ cumulative: 10, drawdown: "0.00%" });
  });

  // Paid 10 x 99 + 10 fee = 1,000, worth 800 at the close: 20% below the start.
  test("a loss on the day of the purchase counts, fee included", async () => {
    now("2026-07-07T06:00:00Z");
    closes("TEST", { "2026-07-06": 80 });
    trade("BUY", 10, "TEST", 99, "2026-07-06", 10);
    const { cumulative, drawdown } = await analytics();
    expect({ cumulative, drawdown }).toEqual({ cumulative: -20, drawdown: "20.00%" });
  });
});

describe("b. a weekend is not two trading days", () => {
  // Thursday 0%, Friday +1%, Monday +2%: mean 1%, standard deviation 1%,
  // so Sharpe is the square root of 252 = 15.87.
  test("three trading days of 0%, 1% and 2% give a Sharpe ratio of 15.87", async () => {
    now("2026-07-14T06:00:00Z");
    closes("TEST", { "2026-07-09": 100, "2026-07-10": 101, "2026-07-13": 103.02 });
    trade("BUY", 10, "TEST", 100, "2026-07-09");
    expect((await analytics()).sharpe).toBe("15.87");
  });
});

describe("c. months are multiplied, and nothing falls between them", () => {
  // The price goes 100 (31 Aug), 110 (1 Sep), 121 (30 Sep), 133.1 (1 Oct).
  // August 0%, September 121 / 100 = +21%, October 133.1 / 121 = +10%.
  beforeEach(() => {
    now("2026-10-02T06:00:00Z");
    closes("TEST", { "2026-08-31": 100, "2026-09-01": 110, "2026-09-30": 121, "2026-10-01": 133.1 });
    trade("BUY", 10, "TEST", 100, "2026-08-31");
  });

  test("0%, 21% and 10% make 1.21 x 1.10 = 33.1%", async () => {
    const { months } = await analytics();
    expect(months.map((m) => [m.month, m.monthly, m.cumulative])).toEqual([
      ["Aug 26", 0, 0],
      ["Sep 26", 21, 21],
      ["Oct 26", 10, 33.1],
    ]);
  });

  test("2 of the 3 months gained, and the average month is 31 / 3 = 10.33%", async () => {
    const { winRate, average } = await analytics();
    expect({ winRate, average }).toEqual({ winRate: "66.7%", average: "10.33%" });
  });
});

describe("d. trades of one day replay in the order they were entered", () => {
  beforeEach(() => {
    now("2026-07-08T06:00:00Z");
    closes("TEST", { "2026-07-06": 100, "2026-07-07": 110 });
  });

  // 10 x 110 - 10 x 100 = 100. The database hands back the sale first.
  test("buying 10 at 100 and selling them at 110 earns 100 and leaves nothing", async () => {
    trade("BUY", 10, "TEST", 100, "2026-07-06");
    trade("SELL", 10, "TEST", 110, "2026-07-06");
    const { holdings, realizedByCurrency } = await portfolio();
    expect({ realized: realizedByCurrency.USD, open: holdings.map((h) => h.shares) }).toEqual({ realized: 100, open: [] });
  });

  test("the valuation history agrees", async () => {
    trade("BUY", 10, "TEST", 100, "2026-07-06");
    trade("SELL", 10, "TEST", 110, "2026-07-06");
    const { finalHoldings, realizedByCurrency } = await buildPortfolioTimeline(USER);
    expect({ realized: realizedByCurrency.USD, open: finalHoldings.map((h) => h.shares) }).toEqual({ realized: 100, open: [] });
  });

  // Main gets this one right only because the database happens to return the
  // purchase first. It is here so that sorting by entry alone cannot pass.
  test("the same when the sale was entered first, because the shares have to come from somewhere", async () => {
    trade("SELL", 10, "TEST", 110, "2026-07-06");
    trade("BUY", 10, "TEST", 100, "2026-07-06");
    const { holdings, realizedByCurrency } = await portfolio();
    expect({ realized: realizedByCurrency.USD, open: holdings.map((h) => h.shares) }).toEqual({ realized: 100, open: [] });
  });

  // Average cost after the purchase (1,000 + 2,000) / 20 = 150, so the sale
  // earns 10 x (200 - 150) = 500. The other order would earn 1,000.
  test("the rows of one statement keep the order of the statement", async () => {
    trade("BUY", 10, "TEST", 100, "2026-07-06");
    await importRows([row("BUY", 10, 200, "2026-07-07"), row("SELL", 10, 200, "2026-07-07")]);
    expect((await portfolio()).realizedByCurrency.USD).toBe(500);
  });

  // 15 are sold but only 10 were ever bought: 10 x 110 - 10 x 100 = 100.
  test("shares that were never bought earn nothing", async () => {
    trade("BUY", 10, "TEST", 100, "2026-07-06");
    trade("SELL", 15, "TEST", 110, "2026-07-07");
    expect((await portfolio()).realizedByCurrency.USD).toBe(100);
  });
});

describe("e. an edited trade shows at once", () => {
  let first: ReturnType<typeof trade>;
  beforeEach(async () => {
    now("2026-07-08T06:00:00Z");
    closes("TEST", { "2026-07-06": 100, "2026-07-07": 100 });
    closes("OTHER", { "2026-07-06": 5, "2026-07-07": 5 });
    first = trade("BUY", 10, "TEST", 100, "2026-07-06");
    await buildPortfolioTimeline(USER);
  });

  test("a fee changed from 0 to 250 makes the cost 1,250", async () => {
    edit(first, { fee: 250 });
    expect((await pointOn("2026-07-07")).totalCostBasis).toBe(1250);
  });

  test("a ticker changed from TEST to OTHER is valued at 10 x 5 = 50", async () => {
    edit(first, { ticker: "OTHER" });
    expect((await pointOn("2026-07-07")).totalMarketValue).toBe(50);
  });
});

describe("f. a failed request is not a price of 0", () => {
  beforeEach(() => {
    now("2026-07-08T06:00:00Z");
    closes("TEST", { "2026-07-06": 100, "2026-07-07": 110 });
    trade("BUY", 10, "TEST", 100, "2026-07-06");
  });

  test("after one failed load the next one shows 10 x 110 = 1,100", async () => {
    breakYahoo("TEST");
    await buildPortfolioTimeline(USER);
    repairYahoo();
    expect((await pointOn("2026-07-07")).totalMarketValue).toBe(1100);
  });

  test("a close and a live price of 0 are missing ones: the 100 of Monday counts", async () => {
    resetLedger("USD");
    closes("TEST", { "2026-07-06": 100, "2026-07-07": 0 });
    quote("TEST", 0);
    trade("BUY", 10, "TEST", 90, "2026-07-06");
    expect((await portfolio()).totalMarketValue).toBe(1000);
    expect((await buildPortfolioTimeline(USER)).valuationSeries.map((p) => p.date)).toEqual(["2026-07-06", "2026-07-08"]);
  });

  test("without a live quote the last close stands in: 1,100 and a gain of 100, not a loss of 1,000", async () => {
    await buildPortfolioTimeline(USER);
    breakYahoo("TEST");
    const [holding] = (await portfolio()).holdings;
    expect({ value: holding.marketValue, pnl: holding.pnl }).toEqual({ value: 1100, pnl: 100 });
  });
});

// Found by the random ledgers in tests/oracle. The exchange in Jakarta was
// closed from 28 March to 7 April 2025, so the close of 27 March is the latest
// one on the 7th: 100 shares are worth 900,000, not the 1,000,000 paid.
test("after a holiday of 11 days the close before it still counts", async () => {
  resetLedger("IDR");
  now("2025-04-08T06:00:00Z");
  closes("BBCA.JK", { "2025-03-27": 9000 });
  quote("BBCA.JK", 0);
  trade("BUY", 100, "BBCA.JK", 10000, "2025-04-07");
  expect((await portfolio()).totalMarketValue).toBe(900_000);
});

describe("g. dollars and rupiah are never added", () => {
  // At 16,000 the US holding is worth 16,000,000 and the IDX one 1,000,000,
  // so the weights are 16 / 17 = 94.12% and 1 / 17 = 5.88%.
  beforeEach(() => {
    resetLedger("IDR");
    now("2026-07-07T06:00:00Z");
    rates({ "2026-07-06": 16000 });
    closes("TEST", { "2026-07-06": 100 });
    closes("BBCA.JK", { "2026-07-06": 10000 });
    trade("BUY", 10, "TEST", 100, "2026-07-06");
    trade("BUY", 100, "BBCA.JK", 10000, "2026-07-06");
  });

  test("weights are shares of the converted total", async () => {
    const { holdings } = await portfolio();
    expect(holdings.map((h) => [h.ticker, h.weight.toFixed(2)])).toEqual([
      ["TEST", "94.12"],
      ["BBCA.JK", "5.88"],
    ]);
  });

  test("the total is 17,000,000 rupiah", async () => {
    expect((await portfolio()).totalMarketValue).toBe(17_000_000);
  });
});

describe("h. two identical fills are two trades", () => {
  const statement = [row("BUY", 5, 100, "2026-07-06"), row("BUY", 5, 100, "2026-07-06")];
  beforeEach(() => now("2026-07-08T06:00:00Z"));

  test("a statement with the same fill twice adds both", async () => {
    expect(await importRows(statement)).toMatchObject({ imported: 2, skipped: 0 });
  });

  test("importing that statement again adds none, so the ledger holds 2", async () => {
    await importRows(statement);
    await importRows(statement);
    expect(storedTrades()).toBe(2);
  });
});

describe("i. the past keeps its own exchange rate and its own price", () => {
  // One share bought at 100 and still at 100. The dollar goes from 15,000 to
  // 16,500 rupiah, so the share goes from 1,500,000 to 1,650,000: +10%.
  describe("a US share in rupiah", () => {
    beforeEach(() => {
      resetLedger("IDR");
      now("2026-07-09T06:00:00Z");
      rates({ "2026-07-06": 15000, "2026-07-07": 16000, "2026-07-08": 16500 });
      closes("TEST", { "2026-07-06": 100, "2026-07-07": 100, "2026-07-08": 100 });
      trade("BUY", 1, "TEST", 100, "2026-07-06");
    });

    test("each day is valued at that day's rate", async () => {
      const { valuationSeries } = await buildPortfolioTimeline(USER);
      const value = (date: string) => valuationSeries.find((p) => p.date === date)?.totalMarketValue;
      expect(["2026-07-06", "2026-07-07", "2026-07-08"].map(value)).toEqual([1_500_000, 1_600_000, 1_650_000]);
    });

    test("the return includes the currency: 1,650,000 / 1,500,000 = +10%", async () => {
      expect((await analytics()).cumulative).toBe(10);
    });

    test("the cost stays the 1,500,000 that was paid, so the gain is 150,000", async () => {
      const { totalCostBasis, totalPnl } = await portfolio();
      expect({ totalCostBasis, totalPnl }).toEqual({ totalCostBasis: 1_500_000, totalPnl: 150_000 });
    });
  });

  // A dividend paid later lowers every earlier adjclose, here by 2%. The close
  // that day was 100, and 10 shares were worth 1,000.
  test("a later dividend does not lower what the shares were worth", async () => {
    now("2026-07-08T06:00:00Z");
    closes("TEST", { "2026-07-06": 100, "2026-07-07": 100 }, 0.98);
    trade("BUY", 10, "TEST", 100, "2026-07-06");
    expect((await pointOn("2026-07-06")).totalMarketValue).toBe(1000);
  });
});

describe("j. a trade has a possible date", () => {
  beforeEach(() => {
    now("2026-07-08T06:00:00Z");
    closes("TEST", { "2026-07-06": 100, "2026-07-07": 100 });
  });

  test.each(["0100-01-01", "1969-12-31", "2026-07-09", "2099-01-01", "+020226-07-06"])("%s is refused in the form", async (date) => {
    const { success } = await log(manual(date));
    expect({ success, stored: storedTrades() }).toEqual({ success: false, stored: 0 });
  });

  test("today and 1 January 1970 are accepted", async () => {
    await log(manual("2026-07-08"));
    await log(manual("1970-01-01"));
    expect(storedTrades()).toBe(2);
  });

  test("the date is the one in Jakarta, where 9 July starts at 17:00 UTC on the 8th", async () => {
    now("2026-07-08T17:00:00Z");
    expect((await log(manual("2026-07-09"))).success).toBe(true);
  });

  test("a statement with one impossible date is refused as a whole", async () => {
    const rows = [row("BUY", 1, 100, "2026-07-06"), row("BUY", 1, 100, "0100-01-01")];
    const { success } = await importRows(rows);
    expect({ success, stored: storedTrades() }).toEqual({ success: false, stored: 0 });
  });

  test("one that is already stored costs nothing: a point per trading day, not 703,000", { timeout: 60_000 }, async () => {
    trade("BUY", 1, "TEST", 100, "0100-01-01");
    expect((await buildPortfolioTimeline(USER)).valuationSeries.length).toBeLessThan(5);
  });

  // Worth 2 x 100 on Tuesday and bought for 100 + 50: +33.33%.
  test("and it still counts everywhere, as the oldest trade", async () => {
    trade("BUY", 1, "TEST", 100, "2026-07-06");
    trade("BUY", 1, "TEST", 50, "0100-01-01");
    expect((await analytics()).cumulative).toBe(33.33);
    expect(await portfolio()).toMatchObject({ totalMarketValue: 200, totalCostBasis: 150, lifetimePnl: 50 });
  });

  // As text "+020226-07-06" comes before "2026-07-08".
  test.each(["2027-06-01", "+020226-07-06"])("a trade dated %s is not a holding yet", async (date) => {
    trade("BUY", 1, "TEST", 100, "2026-07-06");
    trade("BUY", 5, "TEST", 100, date);
    expect((await portfolio()).holdings[0].shares).toBe(1);
    expect((await pointOn("2026-07-07")).totalMarketValue).toBe(100);
  });
});

describe("k. the change above the valuation chart", () => {
  // Bought for 1,000, sold for 1,100, nothing left: +100, or 100 / 1,000 = 10%.
  test("a gain that was taken stays a gain", async () => {
    now("2026-07-08T06:00:00Z");
    closes("TEST", { "2026-07-06": 100, "2026-07-07": 110 });
    trade("BUY", 10, "TEST", 100, "2026-07-06");
    trade("SELL", 10, "TEST", 110, "2026-07-07");
    const { data } = await getHistoricalValuations();
    const text = renderToStaticMarkup(createElement(ValuationChart, { data: data!, currency: "USD" })).replace(/<[^>]*>/g, "");
    expect(text).toContain("+$100.00 (+10.00%)");
  });

  // The last point is today: 10 x 120 = 1,200, a gain of 200 on 1,000.
  test("today's point uses the live price", async () => {
    now("2026-07-08T06:00:00Z");
    closes("TEST", { "2026-07-06": 100, "2026-07-07": 110 });
    quote("TEST", 120);
    trade("BUY", 10, "TEST", 100, "2026-07-06");
    expect((await getHistoricalValuations()).data!.at(-1)).toMatchObject({ totalMarketValue: 1200, unrealizedPnL: 200 });
  });
});
