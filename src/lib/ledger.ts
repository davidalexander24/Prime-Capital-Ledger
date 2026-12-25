import { Prisma } from "@prisma/client";
import { currencyForTicker, type Currency } from "@/lib/currency";

// Every number the app shows about a portfolio comes from here, by the
// definitions in the README ("How the numbers are computed"). Pure functions:
// trades, closes and rates in, numbers out. No database, network or clock.

// The default of 20 significant digits is too few for long chains of
// multiplications and divisions.
export const Decimal = Prisma.Decimal.clone({ precision: 40 });
export type Decimal = Prisma.Decimal;
type Amount = Prisma.Decimal.Value;

const ZERO = new Decimal(0);
const ONE = new Decimal(1);
const DUST = new Decimal("0.00000001");
const TRADING_DAYS_PER_YEAR = 252;

// A calendar date, "2026-07-06". Days compare as strings.
export type Day = string;

export interface Trade {
  id: string;
  type: "BUY" | "SELL" | "DEPOSIT" | "WITHDRAW";
  ticker: string;
  quantity: Amount;
  price: Amount;
  fee: Amount;
  date: Day;
  createdAt: Date;
}

// A closing price of a ticker, or a USD/IDR rate. Always above 0: a missing price
// is left out before it gets here.
export interface Close {
  date: Day;
  close: Amount;
}

// Money in the currency of a ticker, turned into the base currency at the rate
// of a day.
export type ToBase = (amount: Decimal, currency: Currency, day: Day) => Decimal;

export function converter(base: Currency, rates: Close[]): ToBase {
  const sorted = [...rates].sort(byDate).map(({ date, close }) => ({ date, rate: new Decimal(close) }));

  // The latest rate dated on or before the day, or the earliest one there is.
  const rateOn = (day: Day): Decimal => {
    let low = 0;
    let high = sorted.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (sorted[middle].date <= day) low = middle + 1;
      else high = middle;
    }
    const found = sorted[Math.max(low - 1, 0)];
    if (!found) throw new Error("There is no USD/IDR rate to convert with.");
    return found.rate;
  };

  return (amount, currency, day) => {
    if (currency === base) return amount;
    return base === "IDR" ? amount.times(rateOn(day)) : amount.div(rateOn(day));
  };
}

// ---- Shares, cost and profit ----------------------------------------------

export interface Position {
  ticker: string;
  currency: Currency;
  shares: Decimal;
  cost: Decimal;
  costInBase: Decimal;
  // The price of the latest trade, for a ticker without a close.
  tradePrice: Decimal;
  // More was sold than was held, so a purchase is not in the ledger.
  missingPurchase: boolean;
}

// What one trade did: the money that moved, in base, and the position after it.
export interface Step {
  date: Day;
  purchase: Decimal;
  proceeds: Decimal;
  after: Position;
}

export interface Replay {
  // Trades that moved shares, oldest first.
  steps: Step[];
  // Every ticker ever traded, sold out ones included.
  positions: Position[];
  realized: Record<Currency, Decimal>;
  realizedInBase: Decimal;
  purchases: Decimal;
  proceeds: Decimal;
}

export function replay(trades: Trade[], today: Day, toBase: ToBase): Replay {
  const result: Replay = {
    steps: [],
    positions: [],
    realized: { USD: ZERO, IDR: ZERO },
    realizedInBase: ZERO,
    purchases: ZERO,
    proceeds: ZERO,
  };

  const counted = trades.filter((t) => (t.type === "BUY" || t.type === "SELL") && t.date <= today);
  for (const [ticker, own] of groupBy(counted, (t) => t.ticker)) {
    const currency = currencyForTicker(ticker);
    let position: Position = {
      ticker,
      currency,
      shares: ZERO,
      cost: ZERO,
      costInBase: ZERO,
      tradePrice: ZERO,
      missingPurchase: false,
    };

    for (const trade of inReplayOrder(own)) {
      const quantity = new Decimal(trade.quantity);
      const price = new Decimal(trade.price);
      const gross = quantity.times(price);
      const { shares, cost, costInBase } = position;

      if (trade.type === "BUY") {
        const paid = gross.plus(trade.fee);
        const paidInBase = toBase(paid, currency, trade.date);
        position = {
          ...position,
          shares: shares.plus(quantity),
          cost: cost.plus(paid),
          costInBase: costInBase.plus(paidInBase),
          tradePrice: price,
        };
        result.purchases = result.purchases.plus(paidInBase);
        result.steps.push({ date: trade.date, purchase: paidInBase, proceeds: ZERO, after: position });
        continue;
      }

      if (shares.isZero()) {
        position = { ...position, missingPurchase: true };
        continue;
      }

      const all = sellsEverything(quantity, shares);
      const exceeds = !all && quantity.gt(shares);
      const leaving = all || exceeds ? ONE : quantity.div(shares);
      let received = gross.minus(trade.fee);
      if (exceeds) received = received.times(shares).div(quantity);
      const receivedInBase = toBase(received, currency, trade.date);
      const soldCost = cost.times(leaving);
      const soldCostInBase = costInBase.times(leaving);

      position = {
        ...position,
        shares: leaving === ONE ? ZERO : shares.minus(quantity),
        cost: cost.minus(soldCost),
        costInBase: costInBase.minus(soldCostInBase),
        tradePrice: price,
        missingPurchase: position.missingPurchase || exceeds,
      };
      result.realized[currency] = result.realized[currency].plus(received).minus(soldCost);
      result.realizedInBase = result.realizedInBase.plus(receivedInBase).minus(soldCostInBase);
      result.proceeds = result.proceeds.plus(receivedInBase);
      result.steps.push({ date: trade.date, purchase: ZERO, proceeds: receivedInBase, after: position });
    }
    result.positions.push(position);
  }

  // Stable, so the trades of one ticker keep their order within a date.
  result.steps.sort(byDate);
  return result;
}

const sellsEverything = (quantity: Decimal, held: Decimal) => quantity.minus(held).abs().lt(DUST);

// By date, then in the order they were entered. When a sale would exceed the
// shares held at that moment, the purchases of that date go first.
function inReplayOrder(trades: Trade[]): Trade[] {
  const entered = [...trades].sort(
    (a, b) =>
      compare(a.date, b.date) ||
      a.createdAt.getTime() - b.createdAt.getTime() ||
      compare(a.id, b.id)
  );

  const ordered: Trade[] = [];
  let held = ZERO;
  for (const sameDay of groupBy(entered, (t) => t.date).values()) {
    let { shares, exceeded } = sharesAfter(held, sameDay);
    if (exceeded) {
      sameDay.sort((a, b) => Number(a.type === "SELL") - Number(b.type === "SELL"));
      ({ shares, exceeded } = sharesAfter(held, sameDay));
    }
    ordered.push(...sameDay);
    held = shares;
  }
  return ordered;
}

function sharesAfter(held: Decimal, trades: Trade[]): { shares: Decimal; exceeded: boolean } {
  let shares = held;
  let exceeded = false;
  for (const trade of trades) {
    const quantity = new Decimal(trade.quantity);
    if (trade.type === "BUY") shares = shares.plus(quantity);
    else if (shares.gt(0) && sellsEverything(quantity, shares)) shares = ZERO;
    else if (quantity.gt(shares)) [shares, exceeded] = [ZERO, true];
    else shares = shares.minus(quantity);
  }
  return { shares, exceeded };
}

// ---- One value per trading day --------------------------------------------

export interface DayValue {
  date: Day;
  value: Decimal;
  cost: Decimal;
  // Money that went in and came out on this trading day.
  purchases: Decimal;
  proceeds: Decimal;
}

// A date is a trading day when a ticker that is held, or that has a trade
// waiting, has a close. Waiting trades count on that day.
export function valueByDay(steps: Step[], closes: Map<string, Close[]>, toBase: ToBase): DayValue[] {
  const closesByDate = new Map<Day, { ticker: string; price: Decimal }[]>();
  for (const [ticker, series] of closes) {
    for (const { date, close } of series) {
      const sameDate = closesByDate.get(date);
      const entry = { ticker, price: new Decimal(close) };
      if (sameDate) sameDate.push(entry);
      else closesByDate.set(date, [entry]);
    }
  }

  const days: DayValue[] = [];
  const lastClose = new Map<string, Decimal>();
  const held = new Map<string, Position>();
  let waiting: Step[] = [];
  let next = 0;

  for (const date of [...closesByDate.keys()].sort()) {
    const today = closesByDate.get(date)!;
    for (const { ticker, price } of today) lastClose.set(ticker, price);
    while (next < steps.length && steps[next].date <= date) waiting.push(steps[next++]);

    const traded = new Set(waiting.map((step) => step.after.ticker));
    if (!today.some(({ ticker }) => held.has(ticker) || traded.has(ticker))) continue;

    let purchases = ZERO;
    let proceeds = ZERO;
    for (const step of waiting) {
      purchases = purchases.plus(step.purchase);
      proceeds = proceeds.plus(step.proceeds);
      held.set(step.after.ticker, step.after);
    }
    for (const ticker of traded) if (held.get(ticker)!.shares.isZero()) held.delete(ticker);
    waiting = [];

    const worth: Record<Currency, Decimal> = { USD: ZERO, IDR: ZERO };
    let cost = ZERO;
    for (const position of held.values()) {
      const price = lastClose.get(position.ticker) ?? position.tradePrice;
      worth[position.currency] = worth[position.currency].plus(position.shares.times(price));
      cost = cost.plus(position.costInBase);
    }
    days.push({ date, value: inBase(worth, date, toBase), cost, purchases, proceeds });
  }
  return days;
}

function inBase(amounts: Record<Currency, Decimal>, day: Day, toBase: ToBase): Decimal {
  return (["USD", "IDR"] as const).reduce(
    // An empty side needs no rate, and there may be none to convert it with.
    (sum, currency) => (amounts[currency].isZero() ? sum : sum.plus(toBase(amounts[currency], currency, day))),
    ZERO
  );
}

// ---- Returns ---------------------------------------------------------------

export interface MonthReturn {
  month: string; // "2026-07"
  return: Decimal;
  cumulative: Decimal;
}

// Ratios, so 0.1 is 10%.
export interface Performance {
  days: { date: Day; return: Decimal; cumulative: Decimal }[];
  months: MonthReturn[];
  cumulativeReturn: Decimal;
  maxDrawdown: Decimal;
  sharpe: Decimal;
  winRate: Decimal;
  averageMonth: Decimal;
}

export function performance(values: DayValue[]): Performance {
  const days: Performance["days"] = [];
  const months: MonthReturn[] = [];
  let previous = ZERO;
  let growth = ONE;
  let peak = ONE;
  let maxDrawdown = ZERO;

  for (const day of values) {
    const before = previous.plus(day.purchases);
    // Not below 0: a fee can be larger than the proceeds.
    const after = Decimal.max(day.value.plus(day.proceeds), 0);
    const factor = before.gt(0) ? after.div(before) : ONE;

    const month = day.date.slice(0, 7);
    if (months.at(-1)?.month !== month) months.push({ month, return: ZERO, cumulative: ZERO });
    growth = growth.times(factor);
    const current = months.at(-1)!;
    current.return = current.return.plus(1).times(factor).minus(1);
    current.cumulative = growth.minus(1);

    peak = Decimal.max(peak, growth);
    maxDrawdown = Decimal.max(maxDrawdown, ONE.minus(growth.div(peak)));
    days.push({ date: day.date, return: factor.minus(1), cumulative: growth.minus(1) });
    previous = day.value;
  }

  return {
    days,
    months,
    cumulativeReturn: growth.minus(1),
    maxDrawdown,
    sharpe: sharpeRatio(days.map((d) => d.return)),
    winRate: ratio(new Decimal(months.filter((m) => m.return.toDecimalPlaces(9).gt(0)).length), new Decimal(months.length)),
    averageMonth: mean(months.map((m) => m.return)),
  };
}

// A year has 252 trading days, and the risk-free rate is taken as 0.
function sharpeRatio(returns: Decimal[]): Decimal {
  if (returns.length < 2) return ZERO;
  const average = mean(returns);
  const squares = returns.reduce((sum, r) => sum.plus(r.minus(average).pow(2)), ZERO);
  const deviation = squares.div(returns.length - 1).sqrt();
  if (deviation.toDecimalPlaces(9).isZero()) return ZERO;
  return average.div(deviation).times(new Decimal(TRADING_DAYS_PER_YEAR).sqrt());
}

// ---- Today -----------------------------------------------------------------

export interface Holding extends Position {
  price: Decimal;
  value: Decimal;
  valueInBase: Decimal;
  // Part of the market value, 0.25 is a quarter.
  weight: Decimal;
}

export interface Totals {
  holdings: Holding[]; // largest first
  marketValue: Decimal;
  cost: Decimal;
  unrealized: Decimal;
  realized: Decimal;
  lifetimeProfit: Decimal;
  totalReturn: Decimal;
}

// Prices are live quotes, or the latest close where there is none.
export function valueToday(
  { positions, realizedInBase, purchases }: Replay,
  prices: Map<string, Amount>,
  today: Day,
  toBase: ToBase
): Totals {
  const open = positions
    .filter((p) => p.shares.gt(0))
    .map((position) => {
      const price = new Decimal(prices.get(position.ticker) ?? position.tradePrice);
      const value = position.shares.times(price);
      return { ...position, price, value, valueInBase: toBase(value, position.currency, today) };
    });
  const marketValue = sum(open.map((h) => h.valueInBase));
  const cost = sum(open.map((h) => h.costInBase));
  const unrealized = marketValue.minus(cost);
  const lifetimeProfit = realizedInBase.plus(unrealized);

  return {
    holdings: open
      .map((h) => ({ ...h, weight: ratio(h.valueInBase, marketValue) }))
      .sort((a, b) => b.valueInBase.comparedTo(a.valueInBase) || compare(a.ticker, b.ticker)),
    marketValue,
    cost,
    unrealized,
    realized: realizedInBase,
    lifetimeProfit,
    totalReturn: ratio(lifetimeProfit, purchases),
  };
}

// ---- Small helpers ---------------------------------------------------------

const sum = (values: Decimal[]) => values.reduce((total, v) => total.plus(v), ZERO);
const mean = (values: Decimal[]) => (values.length ? sum(values).div(values.length) : ZERO);
export const ratio = (part: Decimal, whole: Decimal) => (whole.gt(0) ? part.div(whole) : ZERO);

function compare(a: string, b: string): number {
  return a === b ? 0 : a < b ? -1 : 1;
}

function byDate(a: { date: Day }, b: { date: Day }): number {
  return compare(a.date, b.date);
}

function groupBy<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const group = groups.get(key(item));
    if (group) group.push(item);
    else groups.set(key(item), [item]);
  }
  return groups;
}
