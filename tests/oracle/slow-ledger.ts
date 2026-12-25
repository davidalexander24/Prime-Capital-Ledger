// A second, independent calculation of the ledger numbers, to compare the app with.
// It is slow on purpose: every day is worked out again from the first trade, with exact fractions.
// It imports nothing from src. The comments marked CHOICE are where the definitions can be read in two ways.

type Day = string; // "2026-07-06"; plain string order is date order
type Currency = "USD" | "IDR";

export interface LedgerInput {
  base: Currency;
  today: Day;
  trades: {
    id: string;
    type: "BUY" | "SELL" | "DEPOSIT" | "WITHDRAW";
    ticker: string;
    quantity: string;
    price: string;
    fee: string;
    date: Day;
    createdAt: string;
  }[];
  closes: Record<string, Record<Day, string>>;
  rates: Record<Day, string>;
  quotes: Record<string, string>;
}

export interface LedgerNumbers {
  days: {
    date: Day;
    value: number;
    cost: number;
    purchases: number;
    sales: number;
    return: number;
    cumulative: number;
  }[];
  months: { month: string; return: number; cumulative: number }[];
  cumulativeReturn: number;
  maxDrawdown: number;
  sharpe: number;
  winRate: number;
  averageMonth: number;
  holdings: {
    ticker: string;
    shares: number;
    cost: number;
    costInBase: number;
    value: number;
    valueInBase: number;
    weight: number;
  }[];
  missingPurchase: string[];
  realized: { USD: number; IDR: number };
  marketValue: number;
  costBasis: number;
  realizedInBase: number;
  unrealized: number;
  lifetimeProfit: number;
  allPurchases: number;
  allSales: number;
  totalReturn: number;
}

// ---------- Exact fractions ----------

interface Fraction {
  n: bigint;
  d: bigint; // always above 0
}

const HUNDRED_DECIMALS = BigInt(10) ** BigInt(100);

function fraction(n: bigint, d: bigint): Fraction {
  if (d === BigInt(0)) throw new Error("division by zero");
  let a = n < BigInt(0) ? -n : n;
  let b = d < BigInt(0) ? -d : d;
  while (b !== BigInt(0)) [a, b] = [b, a % b]; // a becomes the greatest common divisor
  if (d < BigInt(0)) a = -a;
  return { n: n / a, d: d / a };
}

function parse(text: string): Fraction {
  if (!/^\d+(\.\d+)?$/.test(text)) throw new Error(`not a plain decimal: "${text}"`);
  const [units, decimals = ""] = text.split(".");
  return fraction(BigInt(units + decimals), BigInt(10) ** BigInt(decimals.length));
}

const whole = (n: number) => fraction(BigInt(n), BigInt(1));
const add = (a: Fraction, b: Fraction) => fraction(a.n * b.d + b.n * a.d, a.d * b.d);
const sub = (a: Fraction, b: Fraction) => fraction(a.n * b.d - b.n * a.d, a.d * b.d);
const mul = (a: Fraction, b: Fraction) => fraction(a.n * b.n, a.d * b.d);
const div = (a: Fraction, b: Fraction) => fraction(a.n * b.d, a.d * b.n);
const less = (a: Fraction, b: Fraction) => a.n * b.d < b.n * a.d;
const sum = (list: Fraction[]) => list.reduce(add, ZERO);

const ZERO = whole(0);
const ONE = whole(1);
const DUST = parse("0.00000001");
const HALF_OF_NINTH_DECIMAL = parse("0.0000000005"); // from here on a number rounds to 0.000000001 or more

// Cuts after 100 decimals. Used only where day returns are chained or averaged, because the
// exact fraction would there grow by dozens of digits a day.
const cut = (a: Fraction) => fraction((a.n * HUNDRED_DECIMALS) / a.d, HUNDRED_DECIMALS);

// The one conversion to a number: written out with 100 decimals and read by JavaScript.
const toNumber = (a: Fraction) => Number(`${(a.n * HUNDRED_DECIMALS) / a.d}e-100`);

// Square root to 100 decimals: halve the interval until the whole number below the root is found.
function squareRoot(a: Fraction): Fraction {
  const square = (a.n * HUNDRED_DECIMALS * HUNDRED_DECIMALS) / a.d;
  let low = BigInt(0); // low * low <= square
  let high = square + BigInt(1); // high * high > square
  while (high - low > BigInt(1)) {
    const middle = (low + high) / BigInt(2);
    if (middle * middle <= square) low = middle;
    else high = middle;
  }
  return fraction(low, HUNDRED_DECIMALS);
}

// ---------- The ledger ----------

type Trade = LedgerInput["trades"][number];

// One ticker after some of its trades.
interface Position {
  shares: Fraction;
  cost: Fraction;
  costInBase: Fraction;
  realized: Fraction;
  realizedInBase: Fraction;
  missingPurchase: boolean;
  // The trades in replay order, without the sales that were ignored because nothing was held.
  // Purchases with fees and proceeds after fees, in base; for each trade one of the two is 0.
  counted: { date: Day; price: Fraction; purchase: Fraction; sale: Fraction }[];
}

export function slowLedger(input: LedgerInput): LedgerNumbers {
  const { base, today, closes, rates, quotes } = input;

  const trades = input.trades
    .filter((t) => (t.type === "BUY" || t.type === "SELL") && t.date <= today)
    .sort((a, b) => compare(a.date, b.date) || compare(a.createdAt, b.createdAt) || compare(a.id, b.id));
  const tickers = [...new Set(trades.map((t) => t.ticker))].sort(compare);

  // ----- Prices and rates -----

  function toBase(amount: Fraction, ticker: string, date: Day): Fraction {
    const currency = currencyOf(ticker);
    if (currency === base) return amount;
    const dates = Object.keys(rates).sort(compare);
    const latest = dates.filter((d) => d <= date).at(-1) ?? dates[0];
    const rate = parse(rates[latest]);
    return currency === "USD" ? mul(amount, rate) : div(amount, rate);
  }

  // CHOICE: a close or quote of "" or 0 is treated as missing.
  const isPrice = (text: string | undefined) => text !== undefined && text !== "" && less(ZERO, parse(text));

  const closeDates = (ticker: string) =>
    Object.keys(closes[ticker] ?? {}).filter((d) => isPrice(closes[ticker][d])).sort(compare);

  function priceOn(ticker: string, date: Day, position: Position): Fraction {
    if (date === today && isPrice(quotes[ticker])) return parse(quotes[ticker]);
    const latest = closeDates(ticker).filter((d) => d <= date).at(-1);
    if (latest !== undefined) return parse(closes[ticker][latest]);
    return position.counted[position.counted.length - 1].price;
  }

  // ----- Shares, cost and profit -----

  // Entry order would sell more than is held: CHOICE, "exceed" is decided with the dust rule, and
  // the dust rule needs something held. A sale of 0.000000005 with 0 held exceeds what is held.
  function exceeds(quantity: Fraction, shares: Fraction): boolean {
    if (shares.n === BigInt(0)) return true;
    return !less(sub(quantity, shares), DUST);
  }

  function apply(before: Position, trade: Trade): Position {
    const quantity = parse(trade.quantity);
    const price = parse(trade.price);
    const fee = parse(trade.fee);
    const inBase = (amount: Fraction) => toBase(amount, trade.ticker, trade.date);

    if (trade.type === "BUY") {
      const paid = add(mul(quantity, price), fee);
      return {
        ...before,
        shares: add(before.shares, quantity),
        cost: add(before.cost, paid),
        costInBase: add(before.costInBase, inBase(paid)),
        counted: [...before.counted, { date: trade.date, price, purchase: inBase(paid), sale: ZERO }],
      };
    }

    const tooMany = exceeds(quantity, before.shares);
    const missingPurchase = before.missingPurchase || tooMany;
    if (before.shares.n === BigInt(0)) return { ...before, missingPurchase };

    // The part of the shares that leaves, and the part of the proceeds that counts.
    const soldOut = tooMany || less(sub(before.shares, quantity), DUST);
    const partOfShares = soldOut ? ONE : div(quantity, before.shares);
    const partOfProceeds = tooMany ? div(before.shares, quantity) : ONE;

    const proceeds = mul(sub(mul(quantity, price), fee), partOfProceeds);
    const costOut = mul(before.cost, partOfShares);
    const costOutInBase = mul(before.costInBase, partOfShares);
    return {
      shares: soldOut ? ZERO : sub(before.shares, quantity),
      cost: sub(before.cost, costOut),
      costInBase: sub(before.costInBase, costOutInBase),
      realized: add(before.realized, sub(proceeds, costOut)),
      realizedInBase: add(before.realizedInBase, sub(inBase(proceeds), costOutInBase)),
      missingPurchase,
      counted: [...before.counted, { date: trade.date, price, purchase: ZERO, sale: inBase(proceeds) }],
    };
  }

  // Replays a ticker from its first trade, over the trades whose date passes the test.
  function replay(ticker: string, include: (date: Day) => boolean): Position {
    let position: Position = {
      shares: ZERO,
      cost: ZERO,
      costInBase: ZERO,
      realized: ZERO,
      realizedInBase: ZERO,
      missingPurchase: false,
      counted: [],
    };
    const mine = trades.filter((t) => t.ticker === ticker && include(t.date));
    for (const date of new Set(mine.map((t) => t.date))) {
      const entered = mine.filter((t) => t.date === date);

      let trial = position;
      let tooMany = false;
      for (const trade of entered) {
        if (trade.type === "SELL" && exceeds(parse(trade.quantity), trial.shares)) tooMany = true;
        trial = apply(trial, trade);
      }

      const purchasesFirst = [...entered.filter((t) => t.type === "BUY"), ...entered.filter((t) => t.type === "SELL")];
      for (const trade of tooMany ? purchasesFirst : entered) position = apply(position, trade);
    }
    return position;
  }

  const through = (ticker: string, day: Day) => replay(ticker, (date) => date <= day);
  const before = (ticker: string, day: Day) => replay(ticker, (date) => date < day);

  // In the currency of the ticker.
  function valueOf(ticker: string, day: Day): Fraction {
    const position = through(ticker, day);
    if (position.shares.n === BigInt(0)) return ZERO;
    return mul(position.shares, priceOn(ticker, day, position));
  }

  const marketValueOn = (day: Day) => sum(tickers.map((ticker) => toBase(valueOf(ticker, day), ticker, day)));

  // ----- Trading days and their returns -----

  const days: {
    date: Day;
    value: Fraction;
    cost: Fraction;
    purchases: Fraction;
    sales: Fraction;
    return: Fraction;
  }[] = [];

  for (const date of [...new Set(tickers.flatMap(closeDates))].sort(compare)) {
    const previous = days.at(-1);
    // Everything after the previous trading day has been waiting for this one.
    const counting = (ticker: string) =>
      through(ticker, date).counted.filter((t) => previous === undefined || t.date > previous.date);

    const isTradingDay = tickers.some(
      (ticker) =>
        closeDates(ticker).includes(date) &&
        (less(ZERO, before(ticker, date).shares) || counting(ticker).length > 0),
    );
    if (!isTradingDay) continue;

    const value = marketValueOn(date);
    const cost = sum(tickers.map((ticker) => through(ticker, date).costInBase));
    const purchases = sum(tickers.flatMap(counting).map((t) => t.purchase));
    const sales = sum(tickers.flatMap(counting).map((t) => t.sale));
    const change = sub(div(add(value, sales), add(previous?.value ?? ZERO, purchases)), ONE);
    const worst = sub(ZERO, ONE);
    days.push({ date, value, cost, purchases, sales, return: less(change, worst) ? worst : change });
  }

  // (1 + r1) x (1 + r2) x ...
  const growth = (list: typeof days) => list.reduce((factor, day) => cut(mul(factor, add(ONE, day.return))), ONE);
  const growthThrough = (date: Day) => growth(days.filter((day) => day.date <= date));

  const months = [...new Set(days.map((day) => day.date.slice(0, 7)))].map((month) => {
    const inMonth = days.filter((day) => day.date.slice(0, 7) === month);
    return {
      month,
      return: sub(growth(inMonth), ONE),
      cumulative: sub(growthThrough(inMonth[inMonth.length - 1].date), ONE),
    };
  });

  let peak = ONE;
  let maxDrawdown = ZERO;
  for (const day of days) {
    const factor = growthThrough(day.date);
    if (less(peak, factor)) peak = factor;
    const fall = div(sub(peak, factor), peak);
    if (less(maxDrawdown, fall)) maxDrawdown = fall;
  }

  // CHOICE: "0 to nine decimals" is what rounds to 0.000000000, so below 0.0000000005. The deviation
  // is the one of the day returns, before the multiplication by the root of 252.
  let sharpe = ZERO;
  if (days.length >= 2) {
    const returns = days.map((day) => cut(day.return));
    const mean = div(sum(returns), whole(returns.length));
    const squares = returns.map((r) => mul(sub(r, mean), sub(r, mean)));
    const deviation = squareRoot(div(sum(squares), whole(returns.length - 1)));
    if (!less(deviation, HALF_OF_NINTH_DECIMAL)) sharpe = mul(div(mean, deviation), squareRoot(whole(252)));
  }

  // CHOICE: a month wins if its return rounds to 0.000000001 or more.
  const wins = months.filter((month) => !less(month.return, HALF_OF_NINTH_DECIMAL)).length;

  // ----- Today -----

  const positions = tickers.map((ticker) => ({ ticker, ...through(ticker, today) }));
  const marketValue = marketValueOn(today);
  const costBasis = sum(positions.map((p) => p.costInBase));
  const realizedInBase = sum(positions.map((p) => p.realizedInBase));
  const realizedIn = (currency: Currency) =>
    sum(positions.filter((p) => currencyOf(p.ticker) === currency).map((p) => p.realized));
  const unrealized = sub(marketValue, costBasis);
  const lifetimeProfit = add(realizedInBase, unrealized);
  const allPurchases = sum(positions.flatMap((p) => p.counted).map((t) => t.purchase));
  const allSales = sum(positions.flatMap((p) => p.counted).map((t) => t.sale));

  const ratio = (a: Fraction, b: Fraction) => (b.n === BigInt(0) ? ZERO : div(a, b));

  return {
    days: days.map((day) => ({
      date: day.date,
      value: toNumber(day.value),
      cost: toNumber(day.cost),
      purchases: toNumber(day.purchases),
      sales: toNumber(day.sales),
      return: toNumber(day.return),
      cumulative: toNumber(sub(growthThrough(day.date), ONE)),
    })),
    months: months.map((month) => ({
      month: month.month,
      return: toNumber(month.return),
      cumulative: toNumber(month.cumulative),
    })),
    cumulativeReturn: toNumber(sub(growth(days), ONE)),
    maxDrawdown: toNumber(maxDrawdown),
    sharpe: toNumber(sharpe),
    winRate: toNumber(ratio(whole(wins), whole(months.length))),
    averageMonth: toNumber(ratio(sum(months.map((month) => month.return)), whole(months.length))),
    holdings: positions
      .filter((p) => less(ZERO, p.shares))
      .map((p) => {
        const value = valueOf(p.ticker, today);
        const valueInBase = toBase(value, p.ticker, today);
        return {
          ticker: p.ticker,
          shares: toNumber(p.shares),
          cost: toNumber(p.cost),
          costInBase: toNumber(p.costInBase),
          value: toNumber(value),
          valueInBase: toNumber(valueInBase),
          weight: toNumber(ratio(valueInBase, marketValue)),
        };
      }),
    missingPurchase: positions.filter((p) => p.missingPurchase).map((p) => p.ticker),
    realized: { USD: toNumber(realizedIn("USD")), IDR: toNumber(realizedIn("IDR")) },
    marketValue: toNumber(marketValue),
    costBasis: toNumber(costBasis),
    realizedInBase: toNumber(realizedInBase),
    unrealized: toNumber(unrealized),
    lifetimeProfit: toNumber(lifetimeProfit),
    allPurchases: toNumber(allPurchases),
    allSales: toNumber(allSales),
    totalReturn: toNumber(ratio(lifetimeProfit, allPurchases)),
  };
}

const currencyOf = (ticker: string): Currency => (ticker.endsWith(".JK") ? "IDR" : "USD");

// Plain string order, not the order of a language.
function compare(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}
