import { randomUUID } from "node:crypto";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { breakYahoo, closes, quote, rates, redis, repairYahoo, resetLedger, trade, USER } from "../support/ledger";
import { getAnalyticsData } from "@/app/actions/analytics";
import { getHoldingsDailyChange } from "@/app/actions/dashboard";
import { createManualTransaction, updateTransaction, type LogTransactionInput } from "@/app/actions/logTransaction";
import { commitParsedTransactions, type ParsedRow } from "@/app/actions/import";
import { applyStockSplit, getPortfolioHoldings } from "@/app/actions/portfolio";
import AnalyticsPage from "@/app/dashboard/analytics/page";
import DashboardPage from "@/app/dashboard/page";
import PortfolioPage from "@/app/dashboard/portfolio/page";
import TransactionsPage from "@/app/dashboard/transactions/page";
import { changeBetween, sliceByPeriod } from "@/lib/period";
import { buildPortfolioTimeline } from "@/lib/timeline";
import type { PortfolioValuationPoint } from "@/lib/types";

vi.mock("@/lib/prisma", async () => ({ default: (await import("../support/ledger")).prisma }));
vi.mock("@/lib/redis", async () => ({ redis: (await import("../support/ledger")).redis }));
vi.mock("yahoo-finance2", async () => ({ default: (await import("../support/ledger")).YahooFinance }));
vi.mock("@/lib/auth", async () => {
  const { USER } = await import("../support/ledger");
  return { authOptions: {}, getSessionUserId: async () => USER };
});
vi.mock("next-auth", async () => {
  const { USER } = await import("../support/ledger");
  return { getServerSession: async () => ({ user: { id: USER, name: "Test" } }) };
});
vi.mock("next/navigation", () => ({ redirect: vi.fn(), useRouter: () => ({ refresh: vi.fn() }) }));

const now = (iso: string) => vi.setSystemTime(new Date(iso));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  for (const method of ["log", "warn", "error"] as const) vi.spyOn(console, method).mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// Every form has an id of its own.
const log = (input: LogTransactionInput) => createManualTransaction(input, randomUUID());
const importRows = (rows: ParsedRow[]) => commitParsedTransactions(rows, "statement.pdf", randomUUID());

// What a reader sees, without the markup.
async function text(page: () => Promise<ReactElement>) {
  return renderToStaticMarkup(await page()).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
}

// Every number on every page, for a ledger with fees, a sale, two currencies and
// live prices that differ from the last closes.
//
// Bought: 10 TEST at 100 + 20 = $1,020, at 15,000 is 15,300,000. 100 BBCA at
// 10,000 + 5,000 = 1,005,000. Together 16,305,000.
// Sold: 4 TEST at 110 - 10 = $430, at 16,000 is 6,880,000. Their cost was 4/10 of
// 15,300,000 = 6,120,000, so 760,000 is realized.
// Left: 6 TEST that cost $612 or 9,180,000, and BBCA: 10,185,000 of cost.
// Worth: 6 x 125 = $750, at 17,000 is 12,750,000. BBCA 900,000. Together
// 13,650,000, so 3,465,000 is unrealized, 34.02% of the cost.
// Lifetime 4,225,000 = 13,650,000 + 6,880,000 - 16,305,000, 25.91% of purchases.
describe("a ledger worked out by hand, page by page", () => {
  beforeEach(() => {
    resetLedger("IDR");
    now("2026-07-09T06:00:00Z");
    rates({ "2026-07-06": 15000, "2026-07-07": 16000, "2026-07-08": 16000 });
    quote("USDIDR=X", 17000);
    closes("TEST", { "2026-07-06": 100, "2026-07-07": 110, "2026-07-08": 120 });
    quote("TEST", 125, 4.17);
    closes("BBCA.JK", { "2026-07-06": 10000, "2026-07-07": 10000, "2026-07-08": 9900 });
    quote("BBCA.JK", 9000, -9.09);
    trade("BUY", 10, "TEST", 100, "2026-07-06", 20);
    trade("BUY", 100, "BBCA.JK", 10000, "2026-07-06", 5000);
    trade("SELL", 4, "TEST", 110, "2026-07-07", 10);
  });

  const newestFirst =
    "TEST TEST SELL 07 Jul 2026 4 × $110.00 $430.00 " +
    "BBCA BBCA.JK BUY 06 Jul 2026 100 × Rp10.000 Rp1.005.000 " +
    "TEST TEST BUY 06 Jul 2026 10 × $100.00 $1,020.00";

  test("the dashboard", async () => {
    const page = await text(DashboardPage);
    expect(page).toContain("Portfolio Value Rp13.650.000 Cost basis: Rp10.185.000 Converted at 1 USD = Rp17.000");
    expect(page).toContain("Lifetime P&amp;L + Rp4.225.000 Realized +Rp760.000 · Unrealized +Rp3.465.000");
    expect(page).toContain("Total Return + 25.91%");
    expect(page).toContain("Holdings 2 Active positions");
    expect(page).toContain("Rp13.650.000 +Rp4.225.000 (+25.91%) All time");
    expect(page).toContain("1 BBCA BBCA.JK Rp9.000 -9.09% Holding 100 shares 2 TEST TEST $125.00 +4.17% Holding 6 shares");
    expect(page).toContain(newestFirst);
  });

  test("the largest daily move comes first, up or down", async () => {
    closes("KO", { "2026-07-08": 70 });
    quote("KO", 70, 0.5);
    trade("BUY", 1, "KO", 70, "2026-07-08");
    expect((await getHoldingsDailyChange()).data!.map((row) => row.changePercent)).toEqual([-9.09, 4.17, 0.5]);
  });

  // TEST: 612 / 6 = 102, and 138 / 612 = 22.55%. BBCA: 1,005,000 / 100 = 10,050,
  // and -105,000 / 1,005,000 = -10.45%. Weights: 12.75 / 13.65 and 0.9 / 13.65.
  test("the Portfolio page", async () => {
    const page = await text(PortfolioPage);
    expect(page).toContain("Total Market Value Rp13.650.000 Converted at 1 USD = Rp17.000");
    expect(page).toContain("Total Cost Basis Rp10.185.000");
    expect(page).toContain("+Rp3.465.000 (+34.02%) Includes the change in USD/IDR");
    expect(page).toContain("$750.00 +22.55% Shares 6 Avg $102.00 Last $125.00 93.41%");
    expect(page).toContain("6 $102.00 $125.00 $750.00 +$138.00 +22.55% 93.41%");
    expect(page).toContain("Rp900.000 -10.45% Shares 100 Avg Rp10.050 Last Rp9.000 6.59%");
    expect(page).toContain("100 Rp10.050 Rp9.000 Rp900.000 -Rp105.000 -10.45% 6.59%");
  });

  // 15,300,000 + 1,005,000 + 6,880,000 = 23,185,000.
  test("the Transactions page", async () => {
    const page = await text(TransactionsPage);
    expect(page).toContain("Total Transactions 3 Buy / Sell 2 Buy / 1 Sell Total Volume Rp23.185.000");
    expect(page).toContain(newestFirst);
  });

  // Monday: (15,000,000 + 1,000,000) / 16,305,000.
  // Tuesday: (6 x 110 x 16,000 + 1,000,000 + 6,880,000) / 16,000,000.
  // Wednesday: (6 x 120 x 16,000 + 990,000) / 11,560,000.
  // 0.98129 x 1.1525 x 1.08218 = 1.22388. The peak is the end, the fall is Monday's.
  test("the Analytics page", async () => {
    const page = await text(AnalyticsPage);
    expect(page).toContain("Max Drawdown 1.87%");
    expect(page).toContain("Win Rate 100.0%");
    expect(page).toContain("Avg Return 22.39%");
    expect(page).toContain("Realized P&amp;L +Rp760.000");
    expect(page).toContain("Cumulative +22.39%");
    expect(page).toContain("2 holdings TEST 93.4% BBCA 6.6%");
  });
});

describe("a US and an IDX holding in rupiah", () => {
  // TEST: 10 x 100 at 15,000 = 15,000,000 paid. Now 10 x 110 at 16,000 =
  // 17,600,000. BBCA: 1,000,000 paid, now 1,100,000.
  // Together 16,000,000 paid, 18,700,000 now: +2,700,000, or 16.88%.
  beforeEach(() => {
    resetLedger("IDR");
    now("2026-07-08T06:00:00Z");
    rates({ "2026-07-06": 15000, "2026-07-07": 16000 });
    closes("TEST", { "2026-07-06": 100, "2026-07-07": 100 });
    closes("BBCA.JK", { "2026-07-06": 10000, "2026-07-07": 10000 });
    quote("TEST", 110);
    quote("BBCA.JK", 11000);
    trade("BUY", 10, "TEST", 100, "2026-07-06");
    trade("BUY", 100, "BBCA.JK", 10000, "2026-07-06");
  });

  test("the dashboard and the Portfolio page show the same value, cost and gain", async () => {
    const dashboard = await text(DashboardPage);
    expect(dashboard).toContain("Rp18.700.000 Cost basis: Rp16.000.000");
    expect(dashboard).toContain("Unrealized +Rp2.700.000");
    expect(dashboard).toContain("+Rp2.700.000 (+16.88%) All time");

    const portfolio = await text(PortfolioPage);
    expect(portfolio).toContain("Total Market Value Rp18.700.000 Converted at 1 USD = Rp16.000");
    expect(portfolio).toContain("Total Cost Basis Rp16.000.000");
    expect(portfolio).toContain("+Rp2.700.000 (+16.88%)");
  });

  // 17,600,000 / 18,700,000 = 94.1%, with live prices and not the last closes.
  test("the allocation chart has the weights of the Portfolio page", async () => {
    const weights = (await getPortfolioHoldings()).data!.holdings.map((h) => [h.ticker, h.weight]);
    expect((await getAnalyticsData()).data!.sectorAllocation.map((s) => [s.name, s.value])).toEqual(weights);
    expect(await text(AnalyticsPage)).toContain("TEST 94.1% BBCA 5.9%");
    expect(await text(PortfolioPage)).toMatch(/TEST .* 94\.12% .*BBCA .* 5\.88%/);
  });

  // 20 more holdings of 1,000 rupiah each make 18,720,000. One of them is 0.005%
  // of that, and the 16 that share the last slice are 0.09%.
  test("holdings too small to see are still counted and add up", async () => {
    for (let i = 10; i < 30; i++) {
      closes(`TINY${i}.JK`, { "2026-07-06": 1000, "2026-07-07": 1000 });
      trade("BUY", 1, `TINY${i}.JK`, 1000, "2026-07-06");
    }
    const analytics = await text(AnalyticsPage);
    expect(analytics).toContain("22 holdings");
    expect(analytics).toMatch(/TINY10 &lt;0\.1% .*Other \(16\) 0\.1%/);
    expect(await text(PortfolioPage)).toContain("22 positions");
  });

  test("a ticker that was only sold is listed, but is not a position", async () => {
    closes("KO", { "2026-07-06": 70, "2026-07-07": 70 });
    trade("SELL", 5, "KO", 70, "2026-07-07");
    const portfolio = await text(PortfolioPage);
    expect(portfolio).toContain("2 positions");
    expect(portfolio).toContain("KO Missing buy");
    expect(await text(DashboardPage)).toContain("Holdings 2 Active positions");
  });

  test("the volume on the Transactions page uses the rate of each trade's day", async () => {
    expect(await text(TransactionsPage)).toContain("Total Volume Rp16.000.000");
  });

  test("a failed exchange rate is said on the page and not kept", async () => {
    breakYahoo("USDIDR=X");
    expect(await text(PortfolioPage)).toContain("Yahoo Finance has no prices for USD/IDR right now");
    expect(await text(DashboardPage)).toContain("Yahoo Finance has no prices for USD/IDR right now");
    repairYahoo();
    expect(await text(PortfolioPage)).toContain("Total Cost Basis Rp16.000.000");
    expect((await buildPortfolioTimeline(USER)).valuationSeries[0].totalMarketValue).toBe(16_000_000);
  });
});

// Each wait for Redis adds to the loading time, so they should not queue up.
test("prices and history are read at the same time", async () => {
  resetLedger("USD");
  now("2026-07-08T06:00:00Z");
  closes("TEST", { "2026-07-06": 100, "2026-07-07": 110 });
  trade("BUY", 10, "TEST", 100, "2026-07-06");
  await buildPortfolioTimeline(USER);

  const asked: string[] = [];
  let release = () => {};
  vi.spyOn(redis, "mget").mockImplementation(async (...keys) => {
    asked.push("quotes");
    await new Promise<void>((resolve) => (release = resolve));
    return keys.map(() => ({ price: 110, changePercent: 0 }));
  });
  const get = redis.get;
  vi.spyOn(redis, "get").mockImplementation(async (key) => {
    if (key.startsWith("history:")) asked.push("history");
    return get(key);
  });
  const page = buildPortfolioTimeline(USER);
  await vi.waitFor(() => expect(asked.sort()).toEqual(["history", "quotes"]));
  release();
  expect((await page).valuationSeries.at(-1)!.totalMarketValue).toBe(1100);
});

describe("what Yahoo does not answer", () => {
  beforeEach(() => {
    resetLedger("USD");
    now("2026-07-08T06:00:00Z");
    trade("BUY", 10, "TEST", 100, "2026-07-06");
  });

  // Without any price the holding counts at the 100 that was paid.
  test("a ticker without prices is named on every page that needs it", async () => {
    breakYahoo("TEST");
    for (const page of [DashboardPage, PortfolioPage, AnalyticsPage]) {
      expect(await text(page)).toContain("Yahoo Finance has no prices for TEST right now");
    }
    expect((await getPortfolioHoldings()).data).toMatchObject({ totalMarketValue: 1000, totalPnl: 0 });
  });

  test("nothing is said when all prices are there", async () => {
    closes("TEST", { "2026-07-06": 100, "2026-07-07": 110 });
    for (const page of [DashboardPage, PortfolioPage, AnalyticsPage]) {
      expect(await text(page)).not.toContain("Yahoo Finance has no prices");
    }
  });

  // Yahoo lists a session before it fills in the close, for up to some hours.
  test("a history without its last close is asked for again after 15 minutes, a finished one after hours", async () => {
    const kept = vi.spyOn(redis, "set");
    const secondsKept = () => kept.mock.calls.map((call) => (call as unknown[])[2] as { ex: number }).map((o) => o.ex);

    closes("TEST", { "2026-07-06": 100, "2026-07-07": null as unknown as number });
    await buildPortfolioTimeline(USER);
    expect(Math.max(...secondsKept())).toBe(15 * 60);

    kept.mockClear();
    now("2026-07-09T06:00:00Z");
    closes("TEST", { "2026-07-07": 110, "2026-07-08": 110 });
    await buildPortfolioTimeline(USER);
    expect(Math.min(...secondsKept())).toBeGreaterThanOrEqual(6 * 60 * 60);
  });

  test("the same when only the exchange rate still lacks its last close", async () => {
    resetLedger("IDR");
    trade("BUY", 1, "TEST", 100, "2026-07-06");
    closes("TEST", { "2026-07-06": 100, "2026-07-07": 100 });
    rates({ "2026-07-06": 15000, "2026-07-07": null as unknown as number });
    quote("USDIDR=X", 16000);
    const kept = vi.spyOn(redis, "set");
    await buildPortfolioTimeline(USER);
    const [, , { ex }] = kept.mock.calls.find(([key]) => key.startsWith("history:")) as unknown as [string, unknown, { ex: number }];
    expect(ex).toBe(15 * 60);
  });
});

test("an edit can't move a trade to an impossible date either", async () => {
  resetLedger("USD");
  now("2026-07-08T06:00:00Z");
  const { id } = trade("BUY", 1, "TEST", 100, "2026-07-06");
  const input: LogTransactionInput = {
    ticker: "TEST",
    companyName: "Test Inc",
    type: "BUY",
    inputMode: "shares",
    amount: 1,
    pricePerShare: 100,
    fee: 0,
    date: "2026-07-07",
  };
  expect((await updateTransaction(id, input)).success).toBe(true);
  for (const date of ["0100-01-01", "2026-07-09", "not a date"]) {
    expect((await updateTransaction(id, { ...input, date })).success).toBe(false);
    expect((await log({ ...input, date })).success).toBe(false);
  }
});

describe("what is written to the ledger", () => {
  beforeEach(() => {
    resetLedger("USD");
    now("2026-07-09T06:00:00Z");
    closes("TEST", { "2026-07-06": 100, "2026-07-07": 100, "2026-07-08": 100 });
  });
  const position = async () => {
    const { shares, costBasis } = (await getPortfolioHoldings()).data!.holdings[0];
    return { shares, costBasis };
  };

  // 100 / 3 = 33.333333333 shares, the 9 decimals the column keeps.
  test("an amount of money becomes shares", async () => {
    const input = { ticker: "TEST", companyName: "", type: "BUY", inputMode: "dollars", amount: 100, pricePerShare: 3, fee: 0, date: "2026-07-06" } as const;
    expect((await log(input)).success).toBe(true);
    expect((await position()).shares).toBe(33.333333333);
  });

  // 10 at 300 become 30 at 100. The share bought on the day of the split was
  // already a new one.
  test("a split changes the trades before its date and not the cost", async () => {
    trade("BUY", 10, "TEST", 300, "2026-07-06");
    trade("BUY", 1, "TEST", 100, "2026-07-08");
    expect((await applyStockSplit({ ticker: "TEST", newShares: 3, oldShares: 1, effectiveDate: "2026-07-08" }, randomUUID())).success).toBe(true);
    expect(await position()).toEqual({ shares: 31, costBasis: 3100 });
  });

  const row = { type: "BUY", ticker: "TEST", companyName: "", quantity: 2, price: 100, fee: 1.2, feeRaw: "1.25", date: "2026-07-06", currency: "USD" } satisfies ParsedRow;

  test("a statement counts with the fee that is printed on it", async () => {
    await importRows([row]);
    expect(await position()).toEqual({ shares: 2, costBasis: 201.25 });
  });

  test("a statement with a price or a quantity of 0 is refused", async () => {
    for (const wrong of [{ price: 0 }, { quantity: 0 }, { quantity: -1 }]) {
      expect((await importRows([row, { ...row, ...wrong }])).success).toBe(false);
    }
    expect((await getPortfolioHoldings()).data!.holdings).toEqual([]);
  });
});

describe("the change above the valuation chart, for a period", () => {
  const point = (date: string, value: number, purchases: number, proceeds: number): PortfolioValuationPoint => ({
    date,
    totalMarketValue: value,
    totalCostBasis: 0,
    unrealizedPnL: 0,
    purchasesToDate: purchases,
    proceedsToDate: proceeds,
  });
  // 1,000 bought in December and worth 1,200 at the end of the year. Then 800
  // bought and 500 sold, and 1,600 is left.
  const data = [
    point("2025-12-01", 1000, 1000, 0),
    point("2025-12-30", 1200, 1000, 0),
    point("2026-01-02", 1250, 1000, 0),
    point("2026-02-27", 2100, 1800, 0),
    point("2026-03-31", 1600, 1800, 500),
  ];
  const change = (period: Parameters<typeof sliceByPeriod>[1]) => {
    const { points, opening } = sliceByPeriod(data, period);
    return changeBetween(opening, points.at(-1));
  };

  test.each([
    ["1W", "2026-03-24"],
    ["1M", "2026-02-28"],
    ["3M", "2025-12-31"],
    ["YTD", "2025-12-31"],
    ["1Y", "2025-03-31"],
  ] as const)("%s before 31 March 2026 is counted from the close of %s", (period, day) => {
    const daily: PortfolioValuationPoint[] = [];
    for (let t = Date.parse("2025-01-01"); t <= Date.parse("2026-03-31"); t += 86_400_000) {
      daily.push(point(new Date(t).toISOString().slice(0, 10), 1000, 1000, 0));
    }
    const { points, opening } = sliceByPeriod(daily, period);
    expect([opening!.date, points[0].date, points.at(-1)!.date]).toEqual([day, day, "2026-03-31"]);
  });

  // 1,600 + 500 - (1,200 + 800) = 100, of 2,000.
  test("the year to date starts from the last close of the old year", () => {
    expect(sliceByPeriod(data, "YTD").opening!.date).toBe("2025-12-30");
    expect(change("YTD")).toEqual({ amount: 100, percent: 5 });
  });

  // 1,600 + 500 - 1,800 = 300, of 1,800.
  test("a year of a younger ledger is its whole life", () => {
    expect(change("1Y")).toEqual(change("ALL"));
    expect(change("ALL").amount).toBe(300);
    expect(change("ALL").percent).toBeCloseTo(16.667, 3);
  });

  // A month before 31 March is 28 February, so the close of the 27th counts.
  test("a month ago is never a date in the same month", () => {
    expect(sliceByPeriod(data, "1M").opening!.date).toBe("2026-02-27");
    expect(change("1M")).toEqual({ amount: 0, percent: 0 });
  });
});
