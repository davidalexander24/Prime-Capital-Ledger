import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { breakYahoo, closes, quote, rates, redis, repairYahoo, resetLedger, trade, USER } from "../support/ledger";
import { getAnalyticsData } from "@/app/actions/analytics";
import { createManualTransaction, updateTransaction, type LogTransactionInput } from "@/app/actions/logTransaction";
import { getPortfolioHoldings } from "@/app/actions/portfolio";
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

// What a reader sees, without the markup.
async function text(page: () => Promise<ReactElement>) {
  return renderToStaticMarkup(await page()).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
}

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
    expect((await createManualTransaction({ ...input, date })).success).toBe(false);
  }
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
