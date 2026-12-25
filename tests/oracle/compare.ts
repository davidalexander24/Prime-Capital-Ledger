import { converter, performance, replay, valueByDay, valueToday, type Close } from "@/lib/ledger";
import type { LedgerInput, LedgerNumbers } from "./slow-ledger";

// The numbers of src/lib/ledger.ts, in the shape of the slow calculation.
export function appLedger({ base, today, trades, closes, rates, quotes }: LedgerInput): LedgerNumbers {
  // The app drops a close of 0 where it reads Yahoo's answer. pages.test.ts goes through that code.
  const series = (byDate: Record<string, string>): Close[] =>
    Object.entries(byDate)
      .map(([date, close]) => ({ date, close }))
      .filter(({ close }) => Number(close) > 0)
      .sort((a, b) => (a.date < b.date ? -1 : 1));
  const prices = new Map(Object.entries(closes).map(([ticker, byDate]) => [ticker, series(byDate)]));
  const latest = [...prices].flatMap(([ticker, list]) => (list.length ? [[ticker, list.at(-1)!.close] as const] : []));

  const live = Object.entries(quotes).filter(([, price]) => Number(price) > 0);

  const toBase = converter(base, series(rates));
  const done = replay(trades.map((t) => ({ ...t, createdAt: new Date(t.createdAt) })), today, toBase);
  const values = valueByDay(done.steps, prices, toBase);
  const result = performance(values);
  const now = valueToday(done, new Map([...latest, ...live]), today, toBase);

  return {
    days: values.map((day, i) => ({
      date: day.date,
      value: day.value.toNumber(),
      cost: day.cost.toNumber(),
      purchases: day.purchases.toNumber(),
      sales: day.proceeds.toNumber(),
      return: result.days[i].return.toNumber(),
      cumulative: result.days[i].cumulative.toNumber(),
    })),
    months: result.months.map((m) => ({ month: m.month, return: m.return.toNumber(), cumulative: m.cumulative.toNumber() })),
    cumulativeReturn: result.cumulativeReturn.toNumber(),
    maxDrawdown: result.maxDrawdown.toNumber(),
    sharpe: result.sharpe.toNumber(),
    winRate: result.winRate.toNumber(),
    averageMonth: result.averageMonth.toNumber(),
    holdings: now.holdings
      .map((h) => ({
        ticker: h.ticker,
        shares: h.shares.toNumber(),
        cost: h.cost.toNumber(),
        costInBase: h.costInBase.toNumber(),
        value: h.value.toNumber(),
        valueInBase: h.valueInBase.toNumber(),
        weight: h.weight.toNumber(),
      }))
      .sort((a, b) => (a.ticker < b.ticker ? -1 : 1)),
    missingPurchase: done.positions.filter((p) => p.missingPurchase).map((p) => p.ticker).sort(),
    realized: { USD: done.realized.USD.toNumber(), IDR: done.realized.IDR.toNumber() },
    marketValue: now.marketValue.toNumber(),
    costBasis: now.cost.toNumber(),
    realizedInBase: now.realized.toNumber(),
    unrealized: now.unrealized.toNumber(),
    lifetimeProfit: now.lifetimeProfit.toNumber(),
    allPurchases: done.purchases.toNumber(),
    allSales: done.proceeds.toNumber(),
    totalReturn: now.totalReturn.toNumber(),
  };
}

const RATIOS = new Set([
  "return",
  "cumulative",
  "cumulativeReturn",
  "maxDrawdown",
  "sharpe",
  "winRate",
  "averageMonth",
  "weight",
  "totalReturn",
  "shares",
]);

// Where two results differ. Money has to agree to the cent and everything else to nine decimals.
// A number holds about 16 digits, so a ratio in the millions is compared to 12 of them.
export function differences(actual: unknown, expected: unknown, path = ""): string[] {
  if (typeof actual === "number" && typeof expected === "number") {
    const isRatio = RATIOS.has(path.split(".").at(-1)!);
    const allowed = isRatio ? Math.max(5e-10, Math.abs(expected) * 1e-12) : 0.005;
    return Math.abs(actual - expected) < allowed ? [] : [`${path}: ${actual}, slow ${expected}`];
  }
  if (Array.isArray(actual) && Array.isArray(expected) && actual.length !== expected.length) {
    return [`${path}: ${JSON.stringify(actual)}, slow ${JSON.stringify(expected)}`];
  }
  if (typeof actual === "object" && typeof expected === "object" && actual && expected) {
    const [a, e] = [actual as Record<string, unknown>, expected as Record<string, unknown>];
    return [...new Set([...Object.keys(a), ...Object.keys(e)])].flatMap((key) =>
      differences(a[key], e[key], path ? `${path}.${key}` : key)
    );
  }
  return actual === expected ? [] : [`${path}: ${actual}, slow ${expected}`];
}
