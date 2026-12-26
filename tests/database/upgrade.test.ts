import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { random } from "../oracle/random-ledger";
import { as, createDatabase, dropDatabase, prisma, prismaCli, serverUrl } from "../support/postgres";
import { commitParsedTransactions, type ParsedRow } from "@/app/actions/import";
import { createManualTransaction, removeTransaction, updateTransaction } from "@/app/actions/logTransaction";
import { applyStockSplit, removeStockSplit } from "@/app/actions/portfolio";
import { Decimal } from "@/lib/ledger";
import { getLedger } from "@/lib/requestData";

vi.mock("@/lib/prisma", async () => ({ default: (await import("../support/postgres")).prisma }));
vi.mock("@/lib/redis", () => ({ redis: {} }));
vi.mock("@/lib/auth", async () => {
  const { signedInUser } = await import("../support/postgres");
  return { authOptions: {}, getSessionUserId: signedInUser };
});

// The way a database that already has trades goes: from the tables of before append-only to the new ones and
// back, with the commands of the rollout. SEED=2 npx vitest run tests/database/upgrade.test.ts
const SEED = Number(process.env.SEED ?? 1);
const TRADES = 1500;

describe.skipIf(!serverUrl)("a database from before append-only", () => {
  const next = random(SEED);
  const between = (low: number, high: number) => low + Math.floor(next() * (high - low + 1));
  const pick = <T>(items: readonly T[]) => items[between(0, items.length - 1)];
  const day = () => new Date(Date.UTC(2026, 0, 5 + between(0, 180)));

  const users = ["ann", "bob", "cem"];
  const tickers = ["AAA", "BBB", "CCC.JK", "DDD.JK"];

  // How main read a ledger: every row there is.
  const everyRow = (userId: string) =>
    prisma.transaction.findMany({
      where: { userId },
      include: { asset: true },
      orderBy: [{ date: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    });
  const rawRows = async () => JSON.stringify(await prisma.$queryRaw`SELECT * FROM "Transaction" ORDER BY "id"`);
  const upgrade = () => {
    prismaCli("migrate", "resolve", "--applied", "0_init");
    prismaCli("migrate", "deploy");
  };
  const rollback = () =>
    prismaCli("db", "execute", "--file", "prisma/rollback/append_only_ledger.sql", "--schema", "prisma/schema.prisma");
  const expectOldRows = async (userId: string, before: unknown) => {
    const ledger = await getLedger(userId);
    for (const { asTraded, quantity, executionPrice } of ledger) expect(asTraded).toEqual({ quantity, executionPrice });
    // asTraded is new, everything else is what main read.
    expect(JSON.stringify(ledger, (key, value) => (key === "asTraded" ? undefined : value))).toBe(JSON.stringify(before));
  };

  beforeAll(async () => {
    await createDatabase("template0");
    prismaCli("db", "execute", "--file", "prisma/migrations/0_init/migration.sql", "--schema", "prisma/schema.prisma");
    await prisma.asset.createMany({
      data: tickers.map((ticker) => ({ id: ticker, ticker, companyName: ticker, currency: ticker.endsWith(".JK") ? "IDR" : "USD" })),
    });
    for (const userId of users) {
      await prisma.user.create({ data: { id: userId, email: userId } });
      await prisma.importSession.create({ data: { id: `${userId}-import`, userId, filename: "statement.pdf" } });
      const trades = Array.from({ length: TRADES }, () => {
        // Main wrote old splits into the trades, so some prices are thirds.
        const split = pick([1, 1, 1, 3]);
        return {
          id: randomUUID(),
          userId,
          assetId: pick(tickers),
          type: pick(["BUY", "BUY", "SELL"] as const),
          quantity: new Decimal(between(1, 5_000_000)).div(pick([1000, 1000, 1_000_000_000])).times(split),
          executionPrice: new Decimal(between(100, 900_000)).div(100).div(split),
          fee: pick([0, new Decimal(between(1, 99_999)).div(10_000)]),
          date: day(),
          // Only 50 moments, so many trades of a day tie.
          createdAt: new Date(Date.UTC(2026, 6, 10) + between(0, 50) * 1000),
          importSessionId: pick([null, `${userId}-import`]),
        };
      });
      // The same fill twice, and money without a share.
      const copies = trades.slice(0, 20).map((t) => ({ ...t, id: randomUUID() }));
      const cash = { ...trades[0], id: randomUUID(), assetId: null, type: "DEPOSIT" as const };
      await prisma.transaction.createMany({ data: [...trades, ...copies, cash] });
    }
  }, 120_000);
  afterAll(dropDatabase);

  test("shows the same after the upgrade and has the same rows after a rollback", { timeout: 120_000 }, async () => {
    const rows = await rawRows();
    const before = await Promise.all(users.map(everyRow));
    upgrade();
    expect(await rawRows()).toBe(rows);
    for (const [i, userId] of users.entries()) await expectOldRows(userId, before[i]);

    rollback();
    expect(await rawRows()).toBe(rows);
    const [left] = await prisma.$queryRaw<unknown[]>`
      SELECT (SELECT count(*)::int FROM pg_trigger WHERE NOT tgisinternal) AS triggers,
             (SELECT count(*)::int FROM pg_proc WHERE pronamespace = 'public'::regnamespace) AS functions,
             (SELECT count(*)::int FROM pg_tables WHERE tablename IN ('Correction', 'StockSplit')) AS tables`;
    expect(left).toEqual({ triggers: 0, functions: 0, tables: 0 });
  });

  test("after edits, removals, splits and imports, a rollback keeps what was shown", { timeout: 120_000 }, async () => {
    upgrade();
    const trade = () => ({
      ticker: pick(tickers),
      type: pick(["BUY", "SELL"] as const),
      pricePerShare: between(100, 900_000) / 100,
      date: day().toISOString().slice(0, 10),
    });
    const counted = (userId: string) =>
      prisma.transaction.findMany({
        where: { userId, assetId: { not: null }, correction: null },
        orderBy: { createdAt: "asc" },
        select: { id: true },
      });
    const refused: unknown[] = [];
    const change = async (userId: string) => {
      const { id } = pick(await counted(userId));
      const input = { ...trade(), companyName: "", inputMode: "shares" as const, amount: between(1, 9000) / 10, fee: between(0, 9) };
      const fill = () => {
        const { ticker, type, pricePerShare, date } = trade();
        return { ticker, type, price: pricePerShare, date, companyName: "", quantity: between(1, 50), fee: 1, currency: "" };
      };
      const statement: ParsedRow[] = [fill(), fill()];
      const splits = await prisma.stockSplit.findMany({ where: { userId, correction: null } });
      const { ticker, date: effectiveDate } = trade();
      const [newShares, oldShares] = pick([[2, 1], [3, 1], [1, 10], [7, 2]]);
      const result = await pick([
        ...Array(8).fill(() => updateTransaction(id, input)),
        ...Array(4).fill(() => removeTransaction(id)),
        ...Array(2).fill(() => createManualTransaction(input, randomUUID())),
        () => commitParsedTransactions(statement, "statement.pdf", randomUUID()),
        () => applyStockSplit({ ticker, newShares, oldShares, effectiveDate }, randomUUID()),
        () => (splits.length > 6 ? removeStockSplit(pick(splits).id) : { success: true }),
      ])();
      if (!result.success) refused.push(result);
    };
    for (let i = 0; i < 100; i++) for (const userId of users) await as(userId, () => change(userId));
    expect(refused).toEqual([]);

    const shown = await Promise.all(users.map(getLedger));
    const edited = await prisma.correction.findMany({ where: { replacementId: { not: null } } });
    expect(await prisma.stockSplit.count({ where: { correction: null } })).toBeGreaterThan(5);
    expect(edited.length).toBeGreaterThan(80);
    const versions = new Set(edited.map((c) => c.replacementId));

    // The app refuses a split that makes a trade larger than its columns. One that got in another way must not keep
    // everybody from going back: that stock of that person stays as it was entered, and nothing else changes.
    await prisma.user.create({ data: { id: "eve", email: "eve" } });
    for (const [n, assetId] of ["AAA", "AAA", "BBB"].entries()) {
      const amounts = { quantity: n === 0 ? 50_000 : 10, executionPrice: 300 };
      await prisma.transaction.create({
        data: { id: `eve-${n}`, userId: "eve", assetId, type: "BUY", ...amounts, date: new Date("2026-02-01") },
      });
    }
    for (const [assetId, newShares] of [["AAA", 1_000_000], ["AAA", 2], ["BBB", 2]] as const) {
      const effectiveDate = new Date(newShares === 2 ? "2026-02-03" : "2026-02-02");
      await prisma.stockSplit.create({ data: { userId: "eve", assetId, newShares, oldShares: 1, effectiveDate } });
    }

    rollback();
    expect((await everyRow("eve")).map((t) => `${t.id}: ${t.quantity} at ${t.executionPrice}`).sort()).toEqual([
      "eve-0: 50000 at 300",
      "eve-1: 10 at 300",
      "eve-2: 20 at 150",
    ]);
    for (const [i, userId] of users.entries()) {
      expect((await everyRow(userId)).map(asText)).toEqual(
        shown[i].map((t) => asText({ ...t, id: versions.has(t.id) ? t.id.replace(/\.\d+$/, "") : t.id }))
      );
    }

    // And forward again.
    const before = await Promise.all(users.map(everyRow));
    upgrade();
    for (const [i, userId] of users.entries()) await expectOldRows(userId, before[i]);
  });
});

// A trade with the digits its columns keep.
type Row = Awaited<ReturnType<typeof getLedger>>[number];
const asText = ({ id, type, assetId, quantity, executionPrice, fee, date, createdAt, importSessionId }: Omit<Row, "asTraded">) =>
  [id, type, assetId, quantity.toFixed(9), executionPrice.toFixed(4), fee.toFixed(4), +date, +createdAt, importSessionId].join(" ");
