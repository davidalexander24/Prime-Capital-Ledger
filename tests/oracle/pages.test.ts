import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { breakYahoo, closes, prisma, quote, rates, repairYahoo, resetLedger, USER } from "../support/ledger";
import { differences } from "./compare";
import { randomLedger, shrink } from "./random-ledger";
import { slowLedger, type LedgerInput } from "./slow-ledger";
import { getAnalyticsData } from "@/app/actions/analytics";
import { updateTransaction } from "@/app/actions/logTransaction";
import { getPortfolioHoldings } from "@/app/actions/portfolio";
import { changeBetween } from "@/lib/period";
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

// The functions the pages call against the slow calculation: the same random ledgers, but stored in
// the test database, with Yahoo's bars and the caches in between. Each ledger is loaded while a
// request fails, again when Yahoo is back, and once more after a fee was edited.
//   LEDGERS=2000 SEED=1 npx vitest run tests/oracle/pages.test.ts
const LEDGERS = Number(process.env.LEDGERS ?? 200);
const SEED = Number(process.env.SEED ?? 1);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  for (const method of ["log", "warn", "error"] as const) vi.spyOn(console, method).mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const numbers = (byDate: Record<string, string>) =>
  Object.fromEntries(Object.entries(byDate).map(([date, close]) => [date, Number(close)]));

// The definitions count closes and rates from 30 days before the first trade that needs them, up to
// yesterday in UTC. Today's rate is the live one.
function inReach(ledger: LedgerInput): LedgerInput {
  const utcDay = new Date().toISOString().slice(0, 10);
  const traded = ledger.trades.filter((t) => t.ticker !== "" && t.date <= ledger.today);
  const since = (needs: (ticker: string) => boolean, byDate: Record<string, string>) => {
    const first = traded.filter((t) => needs(t.ticker)).map((t) => t.date).sort()[0] ?? ledger.today;
    const start = new Date(Date.parse(first) - 30 * 86_400_000).toISOString().slice(0, 10);
    return Object.fromEntries(Object.entries(byDate).filter(([date]) => (date >= start && date < utcDay) || date === ledger.today));
  };
  return {
    ...ledger,
    closes: Object.fromEntries(
      Object.entries(ledger.closes).map(([ticker, byDate]) => [ticker, since((t) => t === ticker, byDate)])
    ),
    rates: since((t) => t.endsWith(".JK") !== (ledger.base === "IDR"), ledger.rates),
  };
}

async function store(ledger: LedgerInput, night: boolean) {
  // From midnight to 7:00 in Jakarta it is still the day before in UTC.
  vi.setSystemTime(new Date(`${ledger.today}T${night ? "02" : "13"}:00:00+07:00`));
  resetLedger(ledger.base);
  for (const { ticker, date, createdAt, price, ...trade } of ledger.trades) {
    const asset = ticker
      ? await prisma.asset.upsert({ where: { ticker }, update: {}, create: { ticker, companyName: ticker, currency: "USD" } })
      : null;
    await prisma.transaction.create({
      data: {
        ...trade,
        userId: USER,
        assetId: asset?.id ?? null,
        executionPrice: price,
        date: new Date(date),
        createdAt: new Date(createdAt),
      },
    });
  }
  for (const [ticker, byDate] of Object.entries(ledger.closes)) closes(ticker, numbers(byDate));
  // A live price of 0 is how Yahoo answers without one.
  for (const { ticker } of ledger.trades) quote(ticker, Number(ledger.quotes[ticker] ?? 0));
  const { [ledger.today]: live, ...past } = ledger.rates;
  rates(numbers(past));
  quote("USDIDR=X", Number(live));
}

// What the pages show, in the names of the slow calculation, next to what they should show.
async function check(ledger: LedgerInput): Promise<string[]> {
  const slow = slowLedger(inReach(ledger));
  const { valuationSeries, performance, finalHoldings } = await buildPortfolioTimeline(USER);
  const portfolio = (await getPortfolioHoldings()).data!;
  const analytics = (await getAnalyticsData()).data!;

  const traded = slow.allPurchases > 0;
  const sumThrough = (key: "purchases" | "sales", i: number) =>
    slow.days.slice(0, i + 1).reduce((sum, day) => sum + day[key], 0);
  const change = changeBetween(null, valuationSeries.at(-1));
  const metric = (label: string) => Number(analytics.metrics.find((m) => m.label === label)!.value.replace("%", ""));
  // Shown with 2 decimals, or with 1 for the win rate.
  const rounds = (shown: number, exact: number, digits = 2) =>
    Math.abs(shown - exact) <= 0.500001 * 10 ** -digits + Math.abs(exact) * 1e-12;

  const days = slow.days.map((day, i) => ({
    date: day.date,
    value: day.value,
    cost: day.cost,
    purchases: sumThrough("purchases", i),
    sales: sumThrough("sales", i),
  }));
  const today = {
    date: ledger.today,
    value: slow.marketValue,
    cost: slow.costBasis,
    purchases: slow.allPurchases,
    sales: slow.allSales,
  };
  const byTicker = <T extends { ticker: string }>(rows: T[]) => [...rows].sort((a, b) => (a.ticker < b.ticker ? -1 : 1));

  return [
    ...differences(
      {
        days: valuationSeries.map((p) => ({
          date: p.date,
          value: p.totalMarketValue,
          cost: p.totalCostBasis,
          purchases: p.purchasesToDate,
          sales: p.proceedsToDate,
        })),
        ...performance,
        holdings: byTicker(portfolio.holdings.filter((h) => h.shares > 0)).map((h) => ({
          ticker: h.ticker,
          shares: h.shares,
          cost: h.costBasis,
          value: h.marketValue,
          weight: h.weight / 100,
        })),
        atTheEnd: byTicker(finalHoldings),
        missingPurchase: byTicker(portfolio.holdings.filter((h) => h.hasMissingBuy)).map((h) => h.ticker),
        realized: portfolio.realizedByCurrency,
        marketValue: portfolio.totalMarketValue,
        costBasis: portfolio.totalCostBasis,
        realizedInBase: portfolio.realizedPnl,
        unrealized: portfolio.totalPnl,
        lifetimeProfit: portfolio.lifetimePnl,
        totalReturn: portfolio.lifetimeReturnPct / 100,
        aboveTheChart: { amount: change.amount, totalReturn: change.percent / 100 },
      },
      {
        days: traded ? [...days, today] : [],
        months: slow.months,
        maxDrawdown: slow.maxDrawdown,
        sharpe: slow.sharpe,
        winRate: slow.winRate,
        averageMonth: slow.averageMonth,
        holdings: slow.holdings.map(({ ticker, shares, cost, value, weight }) => ({ ticker, shares, cost, value, weight })),
        atTheEnd: slow.holdings.map(({ ticker, shares }) => ({ ticker, shares })),
        missingPurchase: slow.missingPurchase,
        realized: slow.realized,
        marketValue: slow.marketValue,
        costBasis: slow.costBasis,
        realizedInBase: slow.realizedInBase,
        unrealized: slow.unrealized,
        lifetimeProfit: slow.lifetimeProfit,
        totalReturn: slow.totalReturn,
        aboveTheChart: { amount: slow.lifetimeProfit, totalReturn: slow.totalReturn },
      }
    ),
    ...slow.months.flatMap(({ month, ...exact }, i) => {
      const shown = analytics.monthlyReturns[i];
      return shown && rounds(shown.monthly, exact.return * 100) && rounds(shown.cumulative, exact.cumulative * 100)
        ? []
        : [`Analytics ${month}: ${JSON.stringify(shown)}, slow ${JSON.stringify(exact)}`];
    }),
    ...(
      [
        ["Sharpe Ratio", slow.sharpe, 2],
        ["Max Drawdown", slow.maxDrawdown * 100, 2],
        ["Win Rate", slow.winRate * 100, 1],
        ["Avg Return", slow.averageMonth * 100, 2],
      ] as const
    ).flatMap(([label, exact, digits]) =>
      rounds(metric(label), exact, digits) ? [] : [`${label}: ${metric(label)}, slow ${exact}`]
    ),
  ];
}

// The three loads of one ledger.
async function problems(ledger: LedgerInput, seed: number): Promise<string[]> {
  await store(ledger, seed % 2 === 0);
  const say = (when: string, found: string[]) => found.map((line) => `${when}: ${line}`);
  const traded = ledger.trades.filter((t) => t.ticker !== "" && t.date <= ledger.today);
  if (traded.length === 0) return [];

  // A ticker nobody answers for counts at the price of its trades, and without any rate a dollar is 16,000.
  const broken = seed % 3 === 0 ? "USDIDR=X" : traded[seed % traded.length].ticker;
  breakYahoo(broken);
  const known =
    broken === "USDIDR=X"
      ? { ...ledger, rates: { [ledger.today]: "16000" } }
      : { ...ledger, closes: { ...ledger.closes, [broken]: {} }, quotes: { ...ledger.quotes, [broken]: "" } };
  const during = say(`while ${broken} fails`, await check(known));
  repairYahoo();
  const after = say("when Yahoo is back", await check(ledger));

  const trade = traded[(seed * 7) % traded.length];
  const fee = String((seed % 40) + 0.25);
  const { success } = await updateTransaction(trade.id, {
    ticker: trade.ticker,
    companyName: "",
    type: trade.type as "BUY" | "SELL",
    inputMode: "shares",
    amount: Number(trade.quantity),
    pricePerShare: Number(trade.price),
    fee: Number(fee),
    date: trade.date,
  });
  const trades = ledger.trades.map((t) => (t === trade ? { ...t, fee } : t));
  return [
    ...during,
    ...after,
    ...(success ? [] : ["the edit was refused"]),
    ...say("after the edit of a fee", await check({ ...ledger, trades })),
  ];
}

test(`the pages on ${LEDGERS} random ledgers from seed ${SEED}`, { timeout: 600_000 }, async () => {
  for (let seed = SEED; seed < SEED + LEDGERS; seed++) {
    const ledger = randomLedger(seed);
    if ((await problems(ledger, seed)).length) {
      const smallest = await shrink(ledger, async (candidate) => (await problems(candidate, seed)).length > 0);
      const found = await problems(smallest, seed);
      expect.fail(`seed ${seed}\n${found.join("\n")}\n${JSON.stringify(smallest, null, 1)}`);
    }
  }
});
