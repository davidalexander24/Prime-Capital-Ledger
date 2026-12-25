import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { as, createDatabase, dropDatabase, prisma, serverUrl } from "../support/postgres";
import { commitParsedTransactions, type ParsedRow } from "@/app/actions/import";
import {
  createManualTransaction,
  removeTransaction,
  updateTransaction,
  type LogTransactionInput,
} from "@/app/actions/logTransaction";
import { applyStockSplit, removeStockSplit } from "@/app/actions/portfolio";
import { getTransactions } from "@/app/actions/transactions";

vi.mock("@/lib/prisma", async () => ({ default: (await import("../support/postgres")).prisma }));
vi.mock("@/lib/redis", () => ({ redis: {} }));
vi.mock("@/lib/auth", async () => {
  const { signedInUser } = await import("../support/postgres");
  return { authOptions: {}, getSessionUserId: signedInUser };
});

// Requests that arrive together, through the functions the pages call and with several connections.

describe.skipIf(!serverUrl)("at the same moment", () => {
  let user: string;

  beforeAll(async () => {
    await createDatabase();
    // Opens every connection of the pool. Otherwise the first request is done before the others have one.
    await Promise.all(Array.from({ length: 20 }, () => prisma.$queryRaw`SELECT pg_sleep(0.2)::text`));
  }, 60_000);
  afterAll(dropDatabase);
  beforeEach(async () => {
    user = randomUUID();
    await prisma.user.create({ data: { id: user, email: user } });
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  const together = <T>(times: number, work: (i: number) => Promise<T>) =>
    Promise.all(Array.from({ length: times }, (_, i) => as(user, () => work(i))));
  const succeeded = (results: { success: boolean }[]) => results.filter((r) => r.success).length;
  const messages = (results: { success: boolean; message: string }[]) => [
    ...new Set(results.filter((r) => !r.success).map((r) => r.message)),
  ];
  const stored = async (userId = user) => ({
    trades: await prisma.transaction.count({ where: { userId } }),
    counted: await prisma.transaction.count({ where: { userId, correction: null } }),
    corrections: await prisma.correction.count({ where: { userId } }),
    splits: await prisma.stockSplit.count({ where: { userId, correction: null } }),
    imports: await prisma.importSession.count({ where: { userId } }),
  });
  const none = { trades: 0, counted: 0, corrections: 0, splits: 0, imports: 0 };

  const buy: LogTransactionInput = {
    ticker: "TEST",
    companyName: "Test Inc",
    type: "BUY",
    inputMode: "shares",
    amount: 10,
    pricePerShare: 300,
    fee: 0,
    date: "2026-07-06",
  };
  const row = (ticker: string, quantity: number): ParsedRow => ({
    type: "BUY",
    ticker,
    companyName: "",
    quantity,
    price: 100,
    fee: 1,
    date: "2026-07-06",
    currency: "USD",
  });
  // The first two are the same fill twice, as a statement can have it.
  const statement = [row("TEST", 2), row("TEST", 2), row("TEST", 3)];
  const logged = async () => {
    const formId = randomUUID();
    await as(user, () => createManualTransaction(buy, formId));
    return formId;
  };
  const CHANGED = "This trade was changed or removed in the meantime. Reload the page.";

  test("twenty identical imports are one import", async () => {
    const results = await together(20, () => commitParsedTransactions(statement, "statement.pdf", randomUUID()));
    expect(succeeded(results)).toBe(20);
    expect(results.flatMap((r) => (r.success ? [r.imported] : [])).sort()).toEqual([...Array(19).fill(0), 3]);
    expect(await stored()).toEqual({ ...none, trades: 3, counted: 3, imports: 1 });
  });

  test("the same confirmation twenty times is one import", async () => {
    const formId = randomUUID();
    expect(succeeded(await together(20, () => commitParsedTransactions(statement, "statement.pdf", formId)))).toBe(20);
    expect(await stored()).toEqual({ ...none, trades: 3, counted: 3, imports: 1 });
  });

  test("twenty different imports are all kept", async () => {
    await together(20, (i) => commitParsedTransactions([row("TEST", 100 + i)], "statement.pdf", randomUUID()));
    expect(await stored()).toEqual({ ...none, trades: 20, counted: 20, imports: 20 });
  });

  test("a new trade sent twenty times is saved once", async () => {
    const formId = randomUUID();
    expect(succeeded(await together(20, () => createManualTransaction(buy, formId)))).toBe(20);
    expect(await stored()).toEqual({ ...none, trades: 1, counted: 1 });
  });

  test("two trades that only look the same are both saved", async () => {
    await together(2, () => createManualTransaction(buy, randomUUID()));
    expect(await stored()).toEqual({ ...none, trades: 2, counted: 2 });
  });

  test("an edit sent ten times happens once", async () => {
    const id = await logged();
    expect(succeeded(await together(10, () => updateTransaction(id, { ...buy, fee: 1 })))).toBe(10);
    expect(await stored()).toEqual({ ...none, trades: 2, counted: 1, corrections: 1 });
  });

  test("of ten different edits one wins, and the others are told", async () => {
    const id = await logged();
    const results = await together(10, (i) => updateTransaction(id, { ...buy, fee: 1 + i }));
    expect(succeeded(results)).toBe(1);
    expect(messages(results)).toEqual([CHANGED]);
    expect(await stored()).toEqual({ ...none, trades: 2, counted: 1, corrections: 1 });
    const [shown] = (await as(user, getTransactions)).data!;
    expect(shown.totalFees).toBe(1 + results.findIndex((r) => r.success));
  });

  test("a trade removed ten times is removed once", async () => {
    const id = await logged();
    expect(succeeded(await together(10, () => removeTransaction(id)))).toBe(10);
    expect(await stored()).toEqual({ ...none, trades: 1, corrections: 1 });
  });

  test("of an edit and a removal one wins, and the other is told", async () => {
    for (let i = 0; i < 5; i++) {
      const id = await logged();
      const results = await together(2, (n) => (n ? removeTransaction(id) : updateTransaction(id, { ...buy, fee: 1 })));
      expect(succeeded(results)).toBe(1);
      expect(messages(results)).toEqual([CHANGED]);
    }
    expect((await stored()).corrections).toBe(5);
  });

  test("a split recorded ten times counts once, and so does its removal", async () => {
    await logged();
    const split = { ticker: "TEST", newShares: 3, oldShares: 1, effectiveDate: "2026-07-08" };
    const formId = randomUUID();
    expect(succeeded(await together(10, (i) => applyStockSplit(split, i % 2 ? formId : randomUUID())))).toBe(10);
    expect(await stored()).toEqual({ ...none, trades: 1, counted: 1, splits: 1 });
    expect((await as(user, getTransactions)).data).toMatchObject([{ quantity: 30, pricePerShare: 100 }]);

    const { id } = (await prisma.stockSplit.findFirst({ where: { userId: user } }))!;
    expect(succeeded(await together(10, () => removeStockSplit(id)))).toBe(10);
    expect(await stored()).toEqual({ ...none, trades: 1, counted: 1, corrections: 1 });
  });

  test("two different ratios for one day: one wins, and the other is told", async () => {
    await logged();
    const results = await together(2, (i) =>
      applyStockSplit({ ticker: "TEST", newShares: 2 + i, oldShares: 1, effectiveDate: "2026-07-08" }, randomUUID())
    );
    expect(succeeded(results)).toBe(1);
    expect(messages(results)[0]).toMatch(/^A [23]-for-1 split on 08 Jul 2026 is already recorded. Remove it first, under Changes on the Transactions page.$/);
    expect((await stored()).splits).toBe(1);
  });

  // With the assets inside the transaction, each of the two would hold the one the other waits for.
  test("imports of two users with the same tickers in opposite order don't block each other", async () => {
    const other = randomUUID();
    await prisma.user.create({ data: { id: other, email: other } });
    const tickers = Array.from({ length: 12 }, (_, i) => `T${i}X`);
    const results = await Promise.all(
      [tickers, tickers.toReversed(), tickers, tickers.toReversed()].map((order, i) =>
        as(i % 2 ? other : user, () => commitParsedTransactions(order.map((t) => row(t, i + 1)), "statement.pdf", randomUUID()))
      )
    );
    expect(succeeded(results)).toBe(4);
    expect([(await stored()).trades, (await stored(other)).trades]).toEqual([24, 24]);
  });

  test("a trade of somebody else is not found", async () => {
    const id = await logged();
    const other = randomUUID();
    await prisma.user.create({ data: { id: other, email: other } });
    for (const work of [() => updateTransaction(id, { ...buy, fee: 1 }), () => removeTransaction(id)]) {
      expect(await as(other, work)).toEqual({ success: false, message: "Transaction not found." });
    }
    expect(await stored()).toEqual({ ...none, trades: 1, counted: 1 });
  });

  test("an account erased while its trades arrive leaves nothing behind", async () => {
    await logged();
    const [results] = await Promise.all([
      together(10, () => createManualTransaction(buy, randomUUID())),
      prisma.$queryRaw`SELECT erase_account(${user})`,
    ]);
    expect(messages(results).filter((m) => m !== "This account no longer exists.")).toEqual([]);
    expect(await stored()).toEqual(none);
  });
});
