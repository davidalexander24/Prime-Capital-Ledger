import type { LedgerInput } from "./slow-ledger";

// Random ledgers for the comparison. The same seed always makes the same ledger, so every failure
// can be repeated. Prices, days and trades are drawn to hit the rules that are easy to get wrong:
// days with several trades, weekend trades, sales of everything, dust, sales of too much, gaps.

type Trade = LedgerInput["trades"][number];

const addDays = (day: string, days: number) => new Date(Date.parse(day) + days * 86_400_000).toISOString().slice(0, 10);
export const isWeekend = (day: string) => new Date(day).getUTCDay() % 6 === 0;

// mulberry32: small, and the same on every machine.
export function random(seed: number): () => number {
  let state = seed | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Shares are counted in whole units of 0.000000001, the smallest amount the database keeps.
const SHARE = 1_000_000_000;
const shares = (units: number) => (units / SHARE).toFixed(9).replace(/\.?0+$/, "");

export function randomLedger(seed: number): LedgerInput {
  const next = random(seed);
  const chance = (p: number) => next() < p;
  const between = (low: number, high: number) => low + Math.floor(next() * (high - low + 1));
  const pick = <T>(items: T[]) => items[between(0, items.length - 1)];
  const logBetween = (low: number, high: number) => low * (high / low) ** next();

  const first = addDays("2019-12-20", between(0, 2500));
  const length = chance(0.1) ? between(40, 75) : between(2, 30);
  const today = addDays(first, length);
  const calendar = Array.from({ length: length + 13 }, (_, i) => addDays(first, i - 12)); // up to today

  // Some ledgers have no fees, and prices and a dollar that never move: every return is exactly 0.
  const flat = chance(0.05);

  // ----- Prices -----

  // A walk with a step per day. Days fall out on their own, and whole stretches do too.
  function series(start: number, step: number, decimals: number, missing: number): Record<string, string> {
    const out: Record<string, string> = {};
    let value = start;
    let gap = 0;
    for (const day of calendar) {
      if (day >= today) break;
      value = Math.max(value * (1 + step * (2 * next() - 1)), 0.01);
      if (gap === 0 && chance(0.02)) gap = between(3, 12);
      if (gap > 0) gap -= 1;
      else if ((!isWeekend(day) || chance(0.01)) && !chance(missing)) out[day] = value.toFixed(decimals);
    }
    return out;
  }

  const tickers = ["AAA", "BBB", "CCC.JK", "DDD.JK"].sort(() => next() - 0.5).slice(0, between(1, 4));
  const closes: LedgerInput["closes"] = {};
  const quotes: LedgerInput["quotes"] = {};
  const level: Record<string, number> = {};
  for (const ticker of tickers) {
    const rupiah = ticker.endsWith(".JK");
    level[ticker] = rupiah ? logBetween(50, 40_000) : logBetween(0.5, 900);
    const step = flat ? 0 : pick([0, 0.01, 0.03, 0.03, 0.4]);
    let own = Object.entries(series(level[ticker], step, rupiah ? 0 : 4, pick([0, 0.1, 0.3, 0.9])));
    if (chance(0.1)) own = own.slice(between(0, own.length)); // listed late
    if (chance(0.1)) own = own.slice(0, between(0, own.length)); // no longer listed
    if (!chance(0.07)) closes[ticker] = Object.fromEntries(own);
    if (chance(0.7)) quotes[ticker] = (level[ticker] * (0.8 + 0.4 * next())).toFixed(rupiah ? 0 : 2);
  }

  const dollar = between(13_000, 17_000);
  let rates = series(dollar, flat ? 0 : pick([0, 0.005, 0.02]), pick([0, 2, 4]), pick([0, 0.2, 0.8]));
  if (chance(0.1)) rates = Object.fromEntries(Object.entries(rates).slice(between(0, 20)));
  rates[today] = String(flat ? dollar : between(13_000, 17_000));

  // ----- Trades -----

  const count = between(1, chance(0.2) ? 22 : 10);
  const busyDays = Array.from({ length: between(1, 5) }, () => between(0, length));
  const tradeDays = Array.from({ length: count }, () => (chance(0.6) ? pick(busyDays) : between(0, length)));
  const held: Record<string, number> = {};
  const trades: Trade[] = [];
  const entered = Date.parse("2026-01-01T00:00:00.000Z");

  tradeDays.sort((a, b) => a - b).forEach((offset, i) => {
    const ticker = pick(tickers);
    const have = held[ticker] ?? 0;
    const selling = chance(have > 0 ? 0.55 : 0.05);

    let units: number;
    if (!selling) {
      units = pick([
        () => between(1, 500) * SHARE,
        () => between(1, 20) * 100 * SHARE,
        () => between(1, 30_000_000_000), // a part of a share, to the last decimal
        () => between(1, 300) * 100_000_000,
      ])();
    } else {
      units = pick([
        () => have,
        () => have,
        () => have + between(-12, 12), // around the limit for dust, 10 units
        () => Math.floor(have * next()),
        () => Math.floor(have * next()),
        () => Math.floor(have / 2),
        () => Math.floor(have * (0.9 + 0.2 * next())),
        () => have + between(1, 50) * SHARE, // more than there is
      ])();
    }
    units = Math.max(units, 1);
    held[ticker] = selling ? Math.max(have - units, 0) : have + units;

    const date = addDays(first, offset);
    const near = Number(closes[ticker]?.[date] ?? level[ticker]);
    const price = Math.max(flat || chance(0.4) ? near : near * (0.85 + 0.3 * next()), 0.0001);
    const amount = (units / SHARE) * price;
    const fee = flat ? 0 : pick([0, 0, amount * 0.0015, amount * 0.0025, logBetween(0.01, 20), chance(0.1) ? amount * 1.5 : 0]);
    trades.push({
      id: `${between(0, 99_999)}-${i}`,
      type: selling ? "SELL" : "BUY",
      ticker,
      quantity: shares(units),
      price: price.toFixed(ticker.endsWith(".JK") && (flat || chance(0.8)) ? 0 : 4),
      fee: fee.toFixed(4),
      date,
      createdAt: new Date(entered + i * 1000).toISOString(),
    });
  });

  // Entered in another order than they were made: a sale before its purchase, or all in one moment.
  if (chance(0.35)) for (const t of trades) t.createdAt = new Date(entered + between(0, 4) * 1000).toISOString();
  if (chance(0.1)) {
    trades.push({ ...trades[0], id: "later", type: "BUY", date: addDays(today, between(1, 400)) });
  }
  if (chance(0.1)) {
    const cash = { ticker: "", quantity: "1", price: "5000", fee: "0", createdAt: new Date(entered).toISOString() };
    trades.push({ ...cash, id: "cash-in", type: "DEPOSIT", date: first });
    trades.push({ ...cash, id: "cash-out", type: "WITHDRAW", date: today });
  }

  return {
    base: chance(0.5) ? "USD" : "IDR",
    today,
    trades: trades.sort(() => next() - 0.5),
    closes,
    rates,
    quotes,
  };
}

// What a ledger contains, to see that the generator reaches every rule.
export function traits({ trades, today, closes }: LedgerInput): string[] {
  const found = new Set<string>();
  const counted = trades.filter((t) => t.ticker !== "" && t.date <= today);
  const perDay = new Map<string, Trade[]>();
  for (const t of counted) {
    const key = `${t.ticker} ${t.date}`;
    perDay.set(key, [...(perDay.get(key) ?? []), t]);
    if (isWeekend(t.date)) found.add("weekend trade");
    if (t.date === today) found.add("trade of today");
    if (Number(t.fee) > 0) found.add("fee");
    if (Object.keys(closes[t.ticker] ?? {}).length === 0) found.add("ticker without closes");
    else if (!closes[t.ticker][t.date] && !isWeekend(t.date)) found.add("trade on a weekday without a close");
  }
  for (const group of perDay.values()) {
    if (group.length > 1) found.add("several trades of a ticker in a day");
    if (new Set(group.map((t) => t.type)).size > 1) found.add("bought and sold in a day");
    if (new Set(group.map((t) => t.createdAt)).size < group.length) found.add("trades entered at the same moment");
    const entered = [...group].sort((a, b) => (`${a.createdAt} ${a.id}` < `${b.createdAt} ${b.id}` ? -1 : 1));
    const firstSale = entered.findIndex((t) => t.type === "SELL");
    if (firstSale !== -1 && entered.slice(firstSale).some((t) => t.type === "BUY")) {
      found.add("a sale entered before a purchase of its day");
    }
  }
  if (new Set(counted.map((t) => t.ticker.endsWith(".JK"))).size > 1) found.add("both currencies");
  return [...found];
}

// Takes away trades, prices and digits for as long as the ledger keeps failing.
export async function shrink(
  input: LedgerInput,
  fails: (candidate: LedgerInput) => boolean | Promise<boolean>
): Promise<LedgerInput> {
  const without = <T>(record: Record<string, T>, key: string) =>
    Object.fromEntries(Object.entries(record).filter(([k]) => k !== key));

  function* smaller(l: LedgerInput): Generator<LedgerInput> {
    for (const t of l.trades) yield { ...l, trades: l.trades.filter((other) => other !== t) };
    for (const ticker of Object.keys(l.closes)) {
      yield { ...l, closes: without(l.closes, ticker) };
      for (const day of Object.keys(l.closes[ticker])) {
        yield { ...l, closes: { ...l.closes, [ticker]: without(l.closes[ticker], day) } };
      }
    }
    for (const day of Object.keys(l.rates)) if (day !== l.today) yield { ...l, rates: without(l.rates, day) };
    for (const ticker of Object.keys(l.quotes)) yield { ...l, quotes: without(l.quotes, ticker) };
    for (const t of l.trades) {
      const simpler: Partial<Trade>[] = [{ fee: "0" }, { quantity: "1" }, { price: "100" }];
      for (const change of simpler) {
        const [[key, value]] = Object.entries(change);
        if (t[key as keyof Trade] === value) continue;
        yield { ...l, trades: l.trades.map((other) => (other === t ? { ...t, ...change } : other)) };
      }
    }
  }

  let smallest = input;
  for (let found = true; found; ) {
    found = false;
    for (const candidate of smaller(smallest)) {
      if (!(await fails(candidate))) continue;
      smallest = candidate;
      found = true;
      break;
    }
  }
  return smallest;
}
