import { Prisma } from "@prisma/client";

// Everything the ledger reads from outside, in memory: the database, Yahoo
// Finance and Redis. Tests fill the tables with trade(), closes() and rates()
// and then call the same functions the pages call.

type Row = Record<string, unknown> & { id: string };
type Fields = Record<string, unknown>;

export const USER = "user-1";

const tables: Record<"user" | "asset" | "transaction" | "importSession" | "stockSplit" | "correction", Row[]> = {
  user: [],
  asset: [],
  transaction: [],
  importSession: [],
  stockSplit: [],
  correction: [],
};
const history = new Map<string, Map<string, { close: number; adjclose: number }>>();
const live = new Map<string, { price: number; change: number }>();
const broken = new Set<string>();
const cached = new Map<string, string>();
let created = 0;

export function resetLedger(baseCurrency: "USD" | "IDR" = "USD") {
  for (const table of Object.values(tables)) table.length = 0;
  tables.user.push({ id: USER, baseCurrency });
  history.clear();
  live.clear();
  broken.clear();
  cached.clear();
  created = 0;
}

// ---- filling it -----------------------------------------------------------

// Ids count down, so sorting by id alone never happens to be the entry order.
const newId = (table: string) => `${table}-${String(999_999 - created++)}`;

const utcDay = (value: unknown) => new Date(`${new Date(value as string).toISOString().slice(0, -14)}T00:00:00.000Z`);

function assetFor(ticker: string): Row {
  let asset = tables.asset.find((row) => row.ticker === ticker);
  if (!asset) {
    asset = { id: newId("asset"), ticker, companyName: ticker, currency: ticker.endsWith(".JK") ? "IDR" : "USD" };
    tables.asset.push(asset);
  }
  return asset;
}

// Trades are entered in the order of the calls, one second apart.
export function trade(
  type: "BUY" | "SELL",
  quantity: number | string,
  ticker: string,
  price: number | string,
  date: string,
  fee: number | string = 0
): Row {
  const enteredAt = new Date(Date.UTC(2026, 0, 1) + created * 1000);
  return insert("transaction", {
    userId: USER,
    assetId: assetFor(ticker).id,
    type,
    quantity,
    executionPrice: price,
    fee,
    date: new Date(date),
    createdAt: enteredAt,
  });
}

// Changes a trade the way an edit in the app does: a new version, and a correction for the old one.
export function edit(row: Row, data: Fields) {
  const { ticker, ...rest } = data;
  const assetId = ticker ? assetFor(ticker as string).id : row.assetId;
  const replacement = insert("transaction", { ...row, ...rest, assetId, id: `${row.id}.2` });
  insert("correction", { userId: row.userId, transactionId: row.id, replacementId: replacement.id });
}

export const storedTrades = () => tables.transaction.length;

// Yahoo's daily bars. adjclose is lower than close when a dividend came later.
export function closes(ticker: string, byDate: Record<string, number>, dividendFactor = 1) {
  const bars = history.get(ticker) ?? new Map();
  for (const [date, close] of Object.entries(byDate)) bars.set(date, { close, adjclose: close * dividendFactor });
  history.set(ticker, bars);
}

export const rates = (byDate: Record<string, number>) => closes("USDIDR=X", byDate);

// The live price, which is the last close unless a test sets another one, and
// its change since the session before, in percent.
export const quote = (ticker: string, price: number, change = 0) => live.set(ticker, { price, change });

// The same close on every weekday from the first date to the last.
export function weekdays(from: string, to: string, close: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (let t = Date.parse(from); t <= Date.parse(to); t += 86_400_000) {
    const day = new Date(t);
    if (day.getUTCDay() % 6 !== 0) out[day.toISOString().slice(0, 10)] = close;
  }
  return out;
}

export const breakYahoo = (ticker: string) => broken.add(ticker);
export const repairYahoo = () => broken.clear();

// ---- Prisma ---------------------------------------------------------------

const SCALE: Record<string, number> = { quantity: 9, executionPrice: 4, fee: 4, newShares: 9, oldShares: 9 };

// What the columns of schema.prisma keep: Decimal(19, 9), Decimal(19, 4), Date.
function stored(table: string, data: Fields): Fields {
  if (table !== "transaction" && table !== "stockSplit") return { ...data };
  return Object.fromEntries(
    Object.entries(data).map(([key, value]) => {
      if (key in SCALE) return [key, new Prisma.Decimal(value as string).toDecimalPlaces(SCALE[key], Prisma.Decimal.ROUND_HALF_UP)];
      if (key === "date" || key === "effectiveDate") return [key, utcDay(value)];
      return [key, value];
    })
  );
}

function insert(table: keyof typeof tables, data: Fields): Row {
  const defaults = {
    transaction: { fee: 0, assetId: null, importSessionId: null },
    correction: { transactionId: null, splitId: null, replacementId: null },
  }[table as string];
  const taken = (key: string) => data[key] != null && tables[table].some((row) => row[key] === data[key]);
  if (taken("id") || (table === "correction" && ["transactionId", "splitId", "replacementId"].some(taken))) {
    throw new Error(`Unique constraint failed on "${table}"`);
  }
  const row = { id: newId(table), createdAt: new Date(), ...stored(table, { ...defaults, ...data }) } as Row;
  tables[table].push(row);
  return row;
}

const find = (table: keyof typeof tables, id: unknown) => tables[table].find((row) => row.id === id)!;

function compare(a: unknown, b: unknown): number {
  if (Prisma.Decimal.isDecimal(a)) return (a as Prisma.Decimal).comparedTo(new Prisma.Decimal(b as string));
  const [x, y] = [a, b].map((v) => (v instanceof Date ? v.getTime() : v)) as [string, string];
  return x === y ? 0 : x < y ? -1 : 1;
}

const isFilter = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !(value instanceof Date) && !Prisma.Decimal.isDecimal(value);

// The correction that takes a trade or a split out of the count.
const correctionOf = ({ id }: Row) => tables.correction.find((c) => c.transactionId === id || c.splitId === id) ?? null;

function matches(row: Row, where: Fields = {}): boolean {
  return Object.entries(where).every(([key, want]) => {
    if (want === undefined) return true;
    if (key === "OR") return (want as Fields[]).some((part) => matches(row, part));
    if (key === "AND") return [want].flat().every((part) => matches(row, part as Fields));
    if (key === "correction" && want === null) return correctionOf(row) === null;
    if (key === "asset") return matches(find("asset", row.assetId), want as Fields);
    const have = row[key];
    if (!isFilter(want)) return want === null || have === null ? have === want : compare(have, want) === 0;
    return Object.entries(want).every(([op, value]) => {
      if (op === "in") return (value as unknown[]).some((v) => compare(have, v) === 0);
      if (op === "not") return value === null ? have !== null : compare(have, value) !== 0;
      const order = compare(have, value);
      if (op === "equals") return order === 0;
      if (op === "lt") return order < 0;
      if (op === "lte") return order <= 0;
      if (op === "gt") return order > 0;
      if (op === "gte") return order >= 0;
      throw new Error(`The test database does not know the filter "${op}"`);
    });
  });
}

const relations: Record<string, (row: Row) => Row | null | undefined> = {
  asset: (row) => find("asset", row.assetId),
  correction: correctionOf,
  replaces: (row) => tables.correction.find((c) => c.replacementId === row.id),
  transaction: (row) => find("transaction", row.transactionId),
  replacement: (row) => find("transaction", row.replacementId),
};

function withRelations(row: Row, include: Fields = {}): Row {
  const included = Object.entries(include).map(([key, nested]) => {
    const related = relations[key](row);
    return [key, related ? withRelations(related, (nested as Query).include) : null];
  });
  return { ...row, ...Object.fromEntries(included) };
}

type Query = { where?: Fields; orderBy?: Fields | Fields[]; take?: number; include?: Fields };

function select(table: keyof typeof tables, { where, orderBy, take, include }: Query = {}): Row[] {
  const keys = [orderBy ?? []].flat().flatMap((part) => Object.entries(part));
  // Postgres promises no order among rows that tie. This returns the newest
  // first, the order that exposes code relying on a promise it never got.
  const rows = tables[table]
    .filter((row) => matches(row, where))
    .reverse()
    .sort((a, b) => {
      for (const [key, direction] of keys) {
        const order = compare(a[key], b[key]);
        if (order !== 0) return direction === "desc" ? -order : order;
      }
      return 0;
    });
  return rows.slice(0, take).map((row) => withRelations(row, include));
}

// All that the triggers in the database leave of a table of the ledger.
const appendOnly = (table: keyof typeof tables) => ({
  findMany: async (query?: Query) => select(table, query),
  findFirst: async (query?: Query) => select(table, query)[0] ?? null,
  findUnique: async (query: Query) => select(table, query)[0] ?? null,
  count: async (query?: Query) => select(table, query).length,
  create: async ({ data }: { data: Fields }) => ({ ...insert(table, data) }),
  createMany: async ({ data }: { data: Fields[] }) => {
    data.forEach((row) => insert(table, row));
    return { count: data.length };
  },
});

const model = (table: keyof typeof tables) => ({
  ...appendOnly(table),
  update: async ({ where, data }: { where: Fields; data: Fields }) => {
    const row = tables[table].find((r) => matches(r, where));
    if (!row) throw new Error("Record to update not found");
    return { ...Object.assign(row, stored(table, data)) };
  },
  upsert: async ({ where, update, create }: { where: Fields; update: Fields; create: Fields }) => {
    const row = tables[table].find((r) => matches(r, where));
    return { ...(row ? Object.assign(row, stored(table, update)) : insert(table, create)) };
  },
});

const models = {
  user: model("user"),
  asset: model("asset"),
  transaction: appendOnly("transaction"),
  importSession: appendOnly("importSession"),
  stockSplit: appendOnly("stockSplit"),
  correction: appendOnly("correction"),
  // The one raw query: locking the row of the user. Nothing here runs at the same time, so finding it is enough.
  $queryRaw: async (_: TemplateStringsArray, userId: string) => select("user", { where: { id: userId } }),
};

export const prisma = {
  ...models,
  // Takes everything back when the callback throws, like the real one.
  async $transaction<T>(work: (tx: typeof models) => Promise<T>): Promise<T> {
    const before = Object.entries(tables).map(([name, rows]) => [name, rows.map((row) => ({ ...row }))] as const);
    try {
      return await work(models);
    } catch (error) {
      for (const [name, rows] of before) tables[name as keyof typeof tables].splice(0, Infinity, ...rows);
      throw error;
    }
  },
};

// ---- Yahoo Finance --------------------------------------------------------

// A daily bar carries the moment its session opened. Seen on 25 December 2026:
// New York 13:30 UTC in summer, Jakarta 02:00 UTC, and USD/IDR midnight in
// London, which in summer is 23:00 UTC on the date before.
function exchange(ticker: string, date: string) {
  const midnight = Date.parse(date);
  if (ticker === "USDIDR=X") {
    const noon = new Date(midnight + 43_200_000);
    const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "2-digit", hour12: false }).format(noon));
    return { zone: "Europe/London", opened: midnight - (hour - 12) * 3_600_000 };
  }
  if (ticker.endsWith(".JK")) return { zone: "Asia/Jakarta", opened: midnight + 2 * 3_600_000 };
  return { zone: "America/New_York", opened: midnight + 13.5 * 3_600_000 };
}

export class YahooFinance {
  async quote(ticker: string) {
    if (broken.has(ticker)) throw new Error(`Yahoo is down for ${ticker}`);
    const bars = [...(history.get(ticker) ?? [])].sort(([a], [b]) => (a < b ? -1 : 1));
    const { price, change } = live.get(ticker) ?? { price: bars.at(-1)?.[1].close, change: 0 };
    return { symbol: ticker, regularMarketPrice: price, regularMarketChangePercent: change, longName: ticker };
  }

  async chart(ticker: string, { period1, period2 }: { period1: Date | string; period2?: Date | string }) {
    if (broken.has(ticker)) throw new Error(`Yahoo is down for ${ticker}`);
    const from = new Date(period1).getTime();
    const to = period2 ? new Date(period2).getTime() : Date.now();
    const quotes = [...(history.get(ticker) ?? [])]
      .map(([date, bar]) => ({ date: new Date(exchange(ticker, date).opened), ...bar }))
      .filter((bar) => bar.date.getTime() >= from && bar.date.getTime() < to)
      .sort((a, b) => a.date.getTime() - b.date.getTime());
    return { meta: { symbol: ticker, exchangeTimezoneName: exchange(ticker, "2026-07-01").zone }, quotes };
  }
}

// ---- Redis ----------------------------------------------------------------

const read = (key: string) => (cached.has(key) ? JSON.parse(cached.get(key)!) : null);
const write = (key: string, value: unknown) => void cached.set(key, JSON.stringify(value));

export const redis = {
  get: async (key: string) => read(key),
  mget: async (...keys: (string | string[])[]) => keys.flat().map(read),
  set: async (key: string, value: unknown) => write(key, value),
  del: async (...keys: string[]) => keys.filter((key) => cached.delete(key)).length,
  pipeline() {
    const writes: (() => void)[] = [];
    return {
      set: (key: string, value: unknown) => void writes.push(() => write(key, value)),
      exec: async () => writes.map((run) => run()),
    };
  },
};
