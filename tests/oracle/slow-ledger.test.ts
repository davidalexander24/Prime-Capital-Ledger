import { describe, expect, it } from "vitest";
import { slowLedger, type LedgerInput, type LedgerNumbers } from "./slow-ledger";

// Every expected number below was worked out by hand; the arithmetic is written next to it.
// 2026-07-06 is a Monday.

type Trade = LedgerInput["trades"][number];

let entry = 0;

// Trades are entered in the order they are written down, unless `extra` says otherwise.
function trade(
  type: Trade["type"],
  ticker: string,
  quantity: string,
  price: string,
  fee: string,
  date: string,
  extra: Partial<Trade> = {},
): Trade {
  entry += 1;
  const createdAt = new Date(Date.UTC(2026, 0, 1) + entry * 1000).toISOString();
  return { id: `t${entry}`, type, ticker, quantity, price, fee, date, createdAt, ...extra };
}

const buy = (ticker: string, q: string, p: string, fee: string, date: string, extra?: Partial<Trade>) =>
  trade("BUY", ticker, q, p, fee, date, extra);
const sell = (ticker: string, q: string, p: string, fee: string, date: string, extra?: Partial<Trade>) =>
  trade("SELL", ticker, q, p, fee, date, extra);

function checkAlwaysTrue(result: LedgerNumbers) {
  expect(result.lifetimeProfit).toBeCloseTo(result.marketValue + result.allSales - result.allPurchases, 6);
  expect(result.lifetimeProfit).toBeCloseTo(result.realizedInBase + result.unrealized, 6);
  for (const holding of result.holdings) expect(holding.shares).toBeGreaterThan(0);
  for (const day of result.days) {
    expect(day.value).toBeGreaterThanOrEqual(0);
    expect(day.return).toBeGreaterThanOrEqual(-1);
  }
}

// Calculates the ledger, and checks the two rules as if today were each of its dates too.
function run(input: Omit<LedgerInput, "base" | "rates" | "quotes"> & Partial<LedgerInput>): LedgerNumbers {
  const full: LedgerInput = { base: "USD", rates: {}, quotes: {}, ...input };
  const dates = [...full.trades.map((t) => t.date), ...Object.values(full.closes).flatMap((c) => Object.keys(c))];
  for (const today of new Set(dates.filter((d) => d <= full.today))) {
    const closes = Object.fromEntries(
      Object.entries(full.closes).map(([ticker, list]) => [
        ticker,
        Object.fromEntries(Object.entries(list).filter(([date]) => date < today)),
      ]),
    );
    checkAlwaysTrue(slowLedger({ ...full, today, closes, quotes: {} }));
  }
  const result = slowLedger(full);
  checkAlwaysTrue(result);
  return result;
}

// Same shape and texts, numbers equal to nine decimals.
function expectNumbers(actual: unknown, expected: unknown, path = "result") {
  if (typeof expected === "number") {
    expect(actual, path).toBeTypeOf("number");
    expect(Math.abs((actual as number) - expected), `${path}: ${actual} instead of ${expected}`).toBeLessThan(5e-10);
  } else if (expected !== null && typeof expected === "object") {
    const [a, e] = [actual as Record<string, unknown>, expected as Record<string, unknown>];
    if (Array.isArray(expected)) expect(a, path).toHaveLength(expected.length);
    for (const key of Object.keys(e)) expectNumbers(a[key], e[key], `${path}.${key}`);
  } else {
    expect(actual, path).toBe(expected);
  }
}

describe("slow ledger, against ledgers worked out by hand", () => {
  it("1. follows the example of the definitions", () => {
    const result = run({
      today: "2026-07-09",
      trades: [
        buy("AAA", "10", "100", "0", "2026-07-06"),
        buy("AAA", "10", "110", "0", "2026-07-07"),
        sell("AAA", "15", "121", "0", "2026-07-08"),
      ],
      closes: { AAA: { "2026-07-06": "110", "2026-07-07": "121", "2026-07-08": "110" } },
    });
    // Wednesday: (550 + 1815) / 2420 - 1 = -55 / 2420 = -1/44.
    // Cumulative: 1.21 x 43/44 - 1 = 52.03 / 44 - 1 = 0.1825.
    // Sharpe, in units of 1/44: returns 4.4, 4.4, -1; mean 2.6; squares 3.24 + 3.24 + 12.96 = 19.44; / 2 = 9.72.
    expectNumbers(result, {
      days: [
        { date: "2026-07-06", value: 1100, cost: 1000, purchases: 1000, sales: 0, return: 0.1, cumulative: 0.1 },
        { date: "2026-07-07", value: 2420, cost: 2100, purchases: 1100, sales: 0, return: 0.1, cumulative: 0.21 },
        { date: "2026-07-08", value: 550, cost: 525, purchases: 0, sales: 1815, return: -1 / 44, cumulative: 0.1825 },
      ],
      months: [{ month: "2026-07", return: 0.1825, cumulative: 0.1825 }],
      cumulativeReturn: 0.1825,
      maxDrawdown: 1 / 44,
      sharpe: (2.6 / Math.sqrt(9.72)) * Math.sqrt(252),
      winRate: 1,
      averageMonth: 0.1825,
      holdings: [{ ticker: "AAA", shares: 5, cost: 525, costInBase: 525, value: 550, valueInBase: 550, weight: 1 }],
      missingPurchase: [],
      realized: { USD: 240, IDR: 0 },
      marketValue: 550,
      costBasis: 525,
      realizedInBase: 240,
      unrealized: 25,
      lifetimeProfit: 265,
      allPurchases: 2100,
      allSales: 1815,
      totalReturn: 265 / 2100,
    });
  });

  it("2. sells everything, waits with nothing held, and buys again (with fees)", () => {
    const result = run({
      today: "2026-07-10",
      trades: [
        buy("AAA", "10", "50", "5", "2026-07-06"), // costs 505
        sell("AAA", "10", "60", "4", "2026-07-07"), // brings 596, profit 91
        buy("AAA", "2", "70", "1", "2026-07-09"), // costs 141
      ],
      closes: { AAA: { "2026-07-06": "50", "2026-07-07": "61", "2026-07-08": "62", "2026-07-09": "71" } },
      quotes: { AAA: "72" },
    });
    // 500 / 505 = 100/101; 596 / 500 = 1.192; Wednesday has a close but nothing held; 142 / 141.
    const cumulative = (100 / 101) * 1.192 * (142 / 141) - 1;
    expectNumbers(result, {
      days: [
        { date: "2026-07-06", value: 500, cost: 505, purchases: 505, sales: 0, return: -1 / 101 },
        { date: "2026-07-07", value: 0, cost: 0, purchases: 0, sales: 596, return: 0.192 },
        { date: "2026-07-09", value: 142, cost: 141, purchases: 141, sales: 0, return: 1 / 141, cumulative },
      ],
      cumulativeReturn: cumulative,
      maxDrawdown: 1 / 101, // from the factor 1 before the first trade
      holdings: [{ ticker: "AAA", shares: 2, cost: 141, value: 144, weight: 1 }],
      realized: { USD: 91, IDR: 0 },
      marketValue: 144,
      costBasis: 141,
      unrealized: 3,
      lifetimeProfit: 94, // 144 + 596 - 646
      allPurchases: 646,
      allSales: 596,
      totalReturn: 94 / 646,
    });
  });

  it("3. puts the purchases of a day first when the sale would exceed what is held", () => {
    const result = run({
      today: "2026-07-08",
      trades: [
        buy("AAA", "5", "100", "0", "2026-07-06"),
        sell("AAA", "8", "120", "0", "2026-07-07"),
        buy("AAA", "5", "110", "0", "2026-07-07"),
      ],
      closes: { AAA: { "2026-07-06": "100", "2026-07-07": "115" } },
    });
    // 10 shares cost 500 + 550 = 1050, so 105 each. 8 of them: 960 - 840 = 120.
    // Day: (2 x 115 + 960) / (500 + 550) = 1190 / 1050 = 1 + 2/15.
    expectNumbers(result, {
      days: [{ return: 0 }, { value: 230, cost: 210, purchases: 550, sales: 960, return: 2 / 15 }],
      holdings: [{ shares: 2, cost: 210 }],
      missingPurchase: [],
      realized: { USD: 120, IDR: 0 },
      lifetimeProfit: 140, // 230 + 960 - 1050
    });
  });

  it("4. keeps the entry order of a day when the sale fits, and lets the id decide a tie", () => {
    const tie = { createdAt: "2026-07-07T09:00:00.000Z" };
    const result = run({
      today: "2026-07-08",
      trades: [
        buy("AAA", "5", "110", "0", "2026-07-07", { ...tie, id: "9" }),
        sell("AAA", "3", "120", "0", "2026-07-07", { ...tie, id: "10" }), // "10" comes before "9"
        buy("AAA", "5", "100", "0", "2026-07-06"),
      ],
      closes: { AAA: { "2026-07-06": "100", "2026-07-07": "115" } },
    });
    // The sale takes 3 of the shares of 100: 360 - 300 = 60 (after the purchase it would be 45).
    // Left: 200 + 550 = 750. Day: (7 x 115 + 360) / (500 + 550) = 1165 / 1050.
    expectNumbers(result, {
      days: [{ return: 0 }, { value: 805, cost: 750, purchases: 550, sales: 360, return: 115 / 1050 }],
      holdings: [{ shares: 7, cost: 750 }],
      realized: { USD: 60, IDR: 0 },
    });
  });

  it("5. lets weekend trades wait for Monday", () => {
    const result = run({
      today: "2026-07-14",
      trades: [
        buy("AAA", "10", "100", "0", "2026-07-10"), // Friday
        buy("AAA", "10", "90", "0", "2026-07-11"), // Saturday; 20 shares cost 1900, 95 each
        sell("AAA", "5", "96", "0", "2026-07-12"), // Sunday; 480 - 475 = 5
      ],
      closes: { AAA: { "2026-07-09": "98", "2026-07-10": "100", "2026-07-13": "95" } },
      quotes: { AAA: "100" },
    });
    // Thursday: nothing held. Monday: (15 x 95 + 480) / (1000 + 900) = 1905 / 1900.
    expectNumbers(result, {
      days: [
        { date: "2026-07-10", value: 1000, cost: 1000, purchases: 1000, sales: 0, return: 0 },
        { date: "2026-07-13", value: 1425, cost: 1425, purchases: 900, sales: 480, return: 1 / 380 },
      ],
      marketValue: 1500,
      unrealized: 75,
      realizedInBase: 5,
      lifetimeProfit: 80,
      totalReturn: 80 / 1900,
    });
  });

  // Rates: 16,000 on Monday, none on Tuesday and Thursday, 12,500 on Wednesday, live 10,000 on Friday.
  const twoCurrencies = () => ({
    today: "2026-07-10",
    trades: [
      buy("BBCA.JK", "100", "8000", "0", "2026-07-06"), // Rp800,000 = $50
      buy("AAPL", "1", "200", "1", "2026-07-06"), // $201 = Rp3,216,000
      sell("BBCA.JK", "50", "9000", "10000", "2026-07-09"), // Rp440,000 / 12,500 = $35.20
    ],
    closes: {
      "BBCA.JK": { "2026-07-06": "8000", "2026-07-07": "8800", "2026-07-08": "8750" },
      AAPL: { "2026-07-06": "200", "2026-07-07": "210" },
    },
    rates: { "2026-07-06": "16000", "2026-07-08": "12500", "2026-07-10": "10000" },
    quotes: { "BBCA.JK": "9000" },
  });

  it("6. holds two currencies, counted in dollars", () => {
    const result = run({ base: "USD", ...twoCurrencies() });
    // Monday 50 + 200; Tuesday 55 + 210; Wednesday 875,000 / 12,500 = 70, + 210.
    expectNumbers(result, {
      days: [
        { value: 250, cost: 251, purchases: 251, return: -1 / 251 },
        { value: 265, cost: 251, purchases: 0, return: 0.06 },
        { value: 280, cost: 251, purchases: 0, sales: 0, return: 3 / 53 },
      ],
      holdings: [
        { ticker: "AAPL", shares: 1, cost: 201, costInBase: 201, value: 210, valueInBase: 210, weight: 210 / 255 },
        {
          ticker: "BBCA.JK",
          shares: 50,
          cost: 400000,
          costInBase: 25,
          value: 450000,
          valueInBase: 45,
          weight: 45 / 255,
        },
      ],
      realized: { USD: 0, IDR: 40000 },
      realizedInBase: 10.2, // 35.20 - 25
      marketValue: 255,
      costBasis: 226,
      unrealized: 29,
      lifetimeProfit: 39.2, // 255 + 35.20 - 251
      totalReturn: 39.2 / 251,
    });
  });

  it("7. holds two currencies, counted in rupiah", () => {
    const result = run({ base: "IDR", ...twoCurrencies() });
    expectNumbers(result, {
      days: [
        { value: 4000000, cost: 4016000, purchases: 4016000, return: -1 / 251 },
        { value: 4240000, return: 0.06 }, // 880,000 + 210 x 16,000
        { value: 3500000, return: 3500000 / 4240000 - 1 }, // 875,000 + 210 x 12,500
      ],
      realized: { USD: 0, IDR: 40000 },
      realizedInBase: 40000,
      marketValue: 2550000, // 450,000 + 210 x 10,000
      costBasis: 3616000, // 400,000 + 3,216,000
      unrealized: -1066000,
      lifetimeProfit: -1026000, // 2,550,000 + 440,000 - 4,016,000
      allPurchases: 4016000,
      allSales: 440000,
    });
  });

  it("8. never returns less than -100%, even if a fee is larger than the proceeds", () => {
    const result = run({
      today: "2026-07-09",
      trades: [
        buy("AAA", "1", "10", "1", "2026-07-06"), // costs 11
        sell("AAA", "1", "1", "5", "2026-07-07"), // brings -4, profit -15
        buy("AAA", "1", "10", "0", "2026-07-08"),
      ],
      closes: { AAA: { "2026-07-06": "10", "2026-07-07": "1", "2026-07-08": "20" } },
    });
    expectNumbers(result, {
      days: [
        { return: -1 / 11, cumulative: -1 / 11 },
        { value: 0, sales: -4, return: -1, cumulative: -1 },
        { value: 20, purchases: 10, return: 1, cumulative: -1 },
      ],
      months: [{ return: -1, cumulative: -1 }],
      cumulativeReturn: -1,
      maxDrawdown: 1,
      winRate: 0,
      averageMonth: -1,
      realizedInBase: -15,
      unrealized: 10,
      lifetimeProfit: -5, // 20 - 4 - 21
    });
  });

  it("9. sells only what is held and marks the ticker", () => {
    const result = run({
      today: "2026-07-09",
      trades: [
        buy("AAA", "4", "10", "2", "2026-07-06"), // costs 42
        sell("AAA", "10", "12", "5", "2026-07-07"), // 4/10 of (120 - 5) = 46, profit 4
        sell("AAA", "1", "12", "0", "2026-07-08"), // nothing held: ignored
        sell("ZZZ", "3", "7", "0", "2026-07-06"), // never bought: ignored
      ],
      closes: {
        AAA: { "2026-07-06": "10", "2026-07-07": "12", "2026-07-08": "12" },
        ZZZ: { "2026-07-03": "7", "2026-07-08": "7" },
      },
    });
    expectNumbers(result, {
      days: [
        { date: "2026-07-06", value: 40, purchases: 42, sales: 0, return: -1 / 21 },
        { date: "2026-07-07", value: 0, purchases: 0, sales: 46, return: 0.15 },
      ],
      holdings: [],
      missingPurchase: ["AAA", "ZZZ"],
      realized: { USD: 4, IDR: 0 },
      allSales: 46,
      lifetimeProfit: 4,
      totalReturn: 4 / 42,
    });
  });

  it("10. treats a difference of less than 0.00000001 share as a sale of everything", () => {
    const sold = (bought: string, quantity: string) =>
      run({
        today: "2026-07-08",
        trades: [buy("AAA", bought, "100", "0", "2026-07-06"), sell("AAA", quantity, "110", "0", "2026-07-07")],
        closes: { AAA: { "2026-07-06": "100", "2026-07-07": "110" } },
      });
    // 0.000000005 share stays behind: all of the cost leaves with the sale.
    expectNumbers(sold("1.000000005", "1"), { holdings: [], missingPurchase: [], realizedInBase: 110 - 100.0000005 });
    // 0.000000009 share too many: all of the proceeds count, nothing is missing.
    expectNumbers(sold("1", "1.000000009"), { holdings: [], missingPurchase: [], allSales: 110.00000099 });
    // Exactly 0.00000001 is not less than 0.00000001, on both sides.
    expectNumbers(sold("1.00000001", "1"), { holdings: [{ shares: 0.00000001, cost: 0.000001 }], realizedInBase: 10 });
    expectNumbers(sold("1", "1.00000001"), { holdings: [], missingPurchase: ["AAA"], allSales: 110 });
  });

  it("11. copes with a day without prices and a ticker without any close", () => {
    const result = run({
      today: "2026-07-09",
      trades: [
        buy("OLD", "1", "100", "0", "2026-07-06"),
        buy("NEW", "2", "50", "0", "2026-07-06"),
        buy("NEW", "1", "60", "0", "2026-07-07"), // waits: no close of OLD or NEW on Tuesday
      ],
      closes: { OLD: { "2026-07-06": "100", "2026-07-07": "", "2026-07-08": "110" }, XXX: { "2026-07-07": "1" } },
    });
    // Monday 100 + 2 x 50. Wednesday 110 + 3 x 60 = 290, over 200 + 60.
    expectNumbers(result, {
      days: [
        { date: "2026-07-06", value: 200, purchases: 200, return: 0 },
        { date: "2026-07-08", value: 290, cost: 260, purchases: 60, return: 3 / 26 },
      ],
      marketValue: 290,
      lifetimeProfit: 30,
    });
  });

  it("12. counts only months with a trading day, and no deposits or trades of tomorrow", () => {
    const result = run({
      today: "2026-09-02",
      trades: [
        trade("DEPOSIT", "", "1", "5000", "0", "2026-06-29"),
        buy("AAA", "1", "100", "0", "2026-06-30"),
        trade("WITHDRAW", "", "1", "50", "0", "2026-07-01"),
        buy("AAA", "9", "100", "0", "2026-09-03"),
      ],
      closes: { AAA: { "2026-06-30": "110", "2026-07-01": "99", "2026-07-31": "99", "2026-09-01": "108.9" } },
    });
    // Day returns 0.1, -0.1, 0, 0.1: mean 0.025, squares 0.005625 + 0.015625 + 0.000625 + 0.005625 = 0.0275.
    expectNumbers(result, {
      days: [{ return: 0.1 }, { return: -0.1 }, { return: 0 }, { return: 0.1 }],
      months: [
        { month: "2026-06", return: 0.1, cumulative: 0.1 },
        { month: "2026-07", return: -0.1, cumulative: -0.01 },
        { month: "2026-09", return: 0.1, cumulative: 0.089 },
      ],
      cumulativeReturn: 0.089,
      maxDrawdown: 0.1,
      sharpe: (0.025 / Math.sqrt(0.0275 / 3)) * Math.sqrt(252),
      winRate: 2 / 3,
      averageMonth: 0.1 / 3,
      allPurchases: 100,
      lifetimeProfit: 8.9,
    });
  });

  it("13. uses the earliest rate for a trade that is older than all rates, and an old close over the trade price", () => {
    const result = run({
      today: "2026-07-09",
      trades: [buy("XYZ.JK", "2", "10000", "0", "2026-07-06")], // Rp20,000 at the 10,000 of Wednesday = $2
      closes: { "XYZ.JK": { "2026-07-03": "9000" } },
      rates: { "2026-07-08": "10000", "2026-07-09": "12000" },
    });
    // No close since the purchase, so no trading day. Today 18,000 / 12,000 = 1.50.
    expectNumbers(result, {
      days: [],
      holdings: [{ cost: 20000, costInBase: 2, value: 18000, valueInBase: 1.5, weight: 1 }],
      lifetimeProfit: -0.5,
      totalReturn: -0.25,
    });
  });

  it("14. has a Sharpe ratio of 0 with one trading day or with returns that are all the same", () => {
    const trades = [buy("AAA", "1", "100", "0", "2026-07-06")];
    const one = run({ today: "2026-07-07", trades, closes: { AAA: { "2026-07-06": "110" } } });
    expectNumbers(one, { days: [{ return: 0.1 }], sharpe: 0 });
    const same = run({ today: "2026-07-08", trades, closes: { AAA: { "2026-07-06": "110", "2026-07-07": "121" } } });
    expectNumbers(same, { days: [{ return: 0.1 }, { return: 0.1 }], sharpe: 0, cumulativeReturn: 0.21 });
  });

  it("15. returns empty lists and zeros without trades", () => {
    expect(run({ today: "2026-07-07", trades: [], closes: { AAA: { "2026-07-06": "110" } } })).toEqual({
      days: [],
      months: [],
      cumulativeReturn: 0,
      maxDrawdown: 0,
      sharpe: 0,
      winRate: 0,
      averageMonth: 0,
      holdings: [],
      missingPurchase: [],
      realized: { USD: 0, IDR: 0 },
      marketValue: 0,
      costBasis: 0,
      realizedInBase: 0,
      unrealized: 0,
      lifetimeProfit: 0,
      allPurchases: 0,
      allSales: 0,
      totalReturn: 0,
    });
  });
});
