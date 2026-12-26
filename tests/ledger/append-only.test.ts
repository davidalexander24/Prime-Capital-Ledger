import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { closes, prisma, resetLedger, storedTrades, trade, USER } from "../support/ledger";
import { commitParsedTransactions, type ParsedRow } from "@/app/actions/import";
import {
  createManualTransaction,
  removeTransaction,
  updateTransaction,
  type LogTransactionInput,
} from "@/app/actions/logTransaction";
import { applyStockSplit, getPortfolioHoldings, removeStockSplit } from "@/app/actions/portfolio";
import { getTransactions } from "@/app/actions/transactions";
import { getLedgerChanges } from "@/lib/ledgerChanges";

vi.mock("@/lib/prisma", async () => ({ default: (await import("../support/ledger")).prisma }));
vi.mock("@/lib/redis", async () => ({ redis: (await import("../support/ledger")).redis }));
vi.mock("yahoo-finance2", async () => ({ default: (await import("../support/ledger")).YahooFinance }));
vi.mock("@/lib/auth", async () => {
  const { USER } = await import("../support/ledger");
  return { authOptions: {}, getSessionUserId: async () => USER };
});

// What an edit, a removal and a split do, worked out by hand. The stand-in for the database has no update and no
// delete for these tables. What the real one refuses, and what happens at the same moment, is in tests/database.

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-07-10T06:00:00Z"));
  vi.spyOn(console, "error").mockImplementation(() => {});
  resetLedger("USD");
  closes("TEST", { "2026-07-06": 100, "2026-07-07": 100, "2026-07-08": 100, "2026-07-09": 100 });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const buy = (amount: number, pricePerShare: number, date: string, more: Partial<LogTransactionInput> = {}): LogTransactionInput => ({
  ticker: "TEST",
  companyName: "Test Inc",
  type: "BUY",
  inputMode: "shares",
  amount,
  pricePerShare,
  fee: 0,
  date,
  ...more,
});
const log = async (input: LogTransactionInput, formId: string = randomUUID()) => {
  expect(await createManualTransaction(input, formId)).toMatchObject({ success: true });
  return formId;
};
const split = (newShares: number, oldShares: number, effectiveDate: string, formId: string = randomUUID()) =>
  applyStockSplit({ ticker: "TEST", newShares, oldShares, effectiveDate }, formId);

const list = async () =>
  (await getTransactions()).data!.map((t) => `${t.type} ${t.quantity} at ${t.pricePerShare}, ${t.netValue}`).reverse();
const position = async () => {
  const [holding] = (await getPortfolioHoldings()).data!.holdings;
  return holding && { shares: holding.shares, cost: holding.costBasis };
};
const kinds = async () => (await getLedgerChanges(USER)).map((c) => c.kind);

describe("an edit", () => {
  test("keeps the old version, and only the new one counts", async () => {
    const id = await log(buy(10, 300, "2026-07-06"));
    expect(await updateTransaction(id, buy(11, 300, "2026-07-06", { fee: 5 }))).toMatchObject({ success: true });
    expect(await list()).toEqual(["BUY 11 at 300, 3305"]);
    expect(storedTrades()).toBe(2);
    expect(await getLedgerChanges(USER)).toMatchObject([
      { kind: "edited", before: { quantity: 10, fee: 0, date: "2026-07-06" }, after: { quantity: 11, fee: 5 } },
    ]);
  });

  test("without a change writes nothing", async () => {
    const id = await log(buy(10, 300, "2026-07-06"));
    expect(await updateTransaction(id, buy(10, 300, "2026-07-06"))).toEqual({ success: true, message: "Nothing changed." });
    expect(storedTrades()).toBe(1);
  });

  test("sent twice is saved once, and another edit of the old version is refused", async () => {
    const id = await log(buy(10, 300, "2026-07-06"));
    for (let i = 0; i < 2; i++) expect((await updateTransaction(id, buy(11, 300, "2026-07-06"))).success).toBe(true);
    const late = await updateTransaction(id, buy(12, 300, "2026-07-06"));
    expect(late).toEqual({ success: false, message: "This trade was changed or removed in the meantime. Reload the page." });
    expect(await removeTransaction(id)).toEqual(late);
    expect(await list()).toEqual(["BUY 11 at 300, 3300"]);
  });

  // The tab still shows 10. Its edit to 11 was made once and undone since, so "saved" would be a lie.
  test("repeated from an old tab is refused when it no longer counts", async () => {
    const id = await log(buy(10, 300, "2026-07-06"));
    await updateTransaction(id, buy(11, 300, "2026-07-06"));
    await updateTransaction(`${id}.2`, buy(10, 300, "2026-07-06"));
    expect((await updateTransaction(id, buy(11, 300, "2026-07-06"))).success).toBe(false);
    expect(await list()).toEqual(["BUY 10 at 300, 3000"]);
  });

  // Held: 10 for 1,000. Then 10 bought at 200 and 10 sold at 200, entered in one moment, so the id decides.
  // The purchase is first, and the average cost is 150. With a fee of 20 on the purchase it is
  // (1,000 + 2,020) / 20 = 151, and the sale earns 10 x 49. With the fee on the sale: 10 x 50 - 20.
  // The other way round the sale would earn 1,000 or 980.
  test.each([
    ["purchase", "BUY", 490],
    ["sale", "SELL", 480],
  ] as const)("of the %s keeps its place among trades of one moment", async (_, edited, realized) => {
    const { assetId } = trade("BUY", 10, "TEST", 100, "2026-07-06");
    for (const type of ["BUY", "SELL"] as const) {
      await prisma.transaction.create({
        data: { id: type, userId: USER, assetId, type, quantity: 10, executionPrice: 200, date: new Date("2026-07-07"), createdAt: new Date(0) },
      });
    }
    await updateTransaction(edited, buy(10, 200, "2026-07-07", { type: edited, fee: 20 }));
    expect((await getPortfolioHoldings()).data!.realizedByCurrency.USD).toBe(realized);
  });
});

describe("a removal", () => {
  test("takes the trade out of every number, keeps it in the ledger, and counts once", async () => {
    await log(buy(1, 100, "2026-07-06"));
    const id = await log(buy(10, 300, "2026-07-06"));
    for (let i = 0; i < 2; i++) expect((await removeTransaction(id)).success).toBe(true);
    expect(await list()).toEqual(["BUY 1 at 100, 100"]);
    expect(await position()).toEqual({ shares: 1, cost: 100 });
    expect(storedTrades()).toBe(2);
    expect(await kinds()).toEqual(["removed"]);
  });
});

describe("a split", () => {
  const splitDay = "2026-07-08";

  // 10 at 300 are 30 at 100 today. The one bought on the day of the split was a new share already.
  test("counts for every trade before its date, also one that is entered later", async () => {
    await log(buy(10, 300, "2026-07-06"));
    await log(buy(1, 100, splitDay));
    expect(await split(3, 1, splitDay)).toMatchObject({ success: true });
    await log(buy(2, 330, "2026-07-07"));
    expect(await list()).toEqual(["BUY 30 at 100, 3000", "BUY 6 at 110, 660", "BUY 1 at 100, 100"]);
    expect(await position()).toEqual({ shares: 37, cost: 3760 });
  });

  // On main 10 shares at 100 became 30 at 33.3333, which cost 999.999.
  test("never changes the money, whatever the ratio", async () => {
    await log(buy(10, 100, "2026-07-06"));
    await split(3, 1, splitDay);
    await split(1, 7, "2026-07-09");
    expect((await position())!.cost).toBe(1000);
  });

  test("a split and its reverse cancel out", async () => {
    await log(buy(10, 100, "2026-07-06"));
    await split(3, 1, splitDay);
    await split(1, 3, "2026-07-09");
    expect(await list()).toEqual(["BUY 10 at 100, 1000"]);
  });

  test("an edit is made in the shares of the day of the trade, before and after the split", async () => {
    const id = await log(buy(10, 300, "2026-07-06"));
    // Two tabs opened the form before the split. One saves before it is recorded, one after.
    await updateTransaction(id, buy(10, 300, "2026-07-06", { fee: 1 }));
    await split(3, 1, splitDay);
    const [shown] = (await getTransactions()).data!;
    expect(shown).toMatchObject({ quantity: 30, pricePerShare: 100, asTraded: { quantity: 10, pricePerShare: 300 } });
    await updateTransaction(shown.id, buy(10, 300, "2026-07-06", { fee: 2 }));
    expect(await list()).toEqual(["BUY 30 at 100, 3002"]);
  });

  test("a trade moved across its date counts by its new date", async () => {
    const id = await log(buy(10, 300, "2026-07-06"));
    await split(3, 1, splitDay);
    await updateTransaction(id, buy(30, 100, splitDay));
    expect(await list()).toEqual(["BUY 30 at 100, 3000"]);
    await updateTransaction(`${id}.2`, buy(10, 300, "2026-07-07"));
    expect(await list()).toEqual(["BUY 30 at 100, 3000"]);
  });

  test("sent twice, or recorded in two tabs, counts once", async () => {
    await log(buy(10, 300, "2026-07-06"));
    const formId = randomUUID();
    expect((await split(3, 1, splitDay, formId)).success).toBe(true);
    expect((await split(3, 1, splitDay, formId)).success).toBe(true);
    expect((await split(6, 2, splitDay)).success).toBe(true);
    expect(await position()).toEqual({ shares: 30, cost: 3000 });
    expect(await split(2, 1, splitDay)).toEqual({
      success: false,
      message: "A 3-for-1 split on 08 Jul 2026 is already recorded. Remove it first, under Changes on the Transactions page.",
    });
  });

  test("can be removed, and the trades say again what they said", async () => {
    await log(buy(10, 100, "2026-07-06"));
    const formId = randomUUID();
    await split(3, 1, splitDay, formId);
    for (let i = 0; i < 2; i++) expect((await removeStockSplit(formId)).success).toBe(true);
    expect(await list()).toEqual(["BUY 10 at 100, 1000"]);
    // Its own form arriving late has no effect, a new one has.
    await split(3, 1, splitDay, formId);
    expect(await position()).toEqual({ shares: 10, cost: 1000 });
    await split(3, 1, splitDay);
    expect(await position()).toEqual({ shares: 30, cost: 1000 });
    expect((await kinds()).toSorted()).toEqual(["split recorded", "split recorded", "split removed"]);
  });

  // 50,000 x 1,000,000 shares are more than the column of a trade holds, and the tables of before append-only, to
  // which prisma/rollback leads, keep every trade in today's shares.
  describe("that makes a trade larger than the columns", () => {
    const tooLarge = {
      success: false,
      message: "With the splits recorded for TEST, a trade gets too large for the ledger. Check the numbers and the dates.",
    };
    const row: ParsedRow = { type: "BUY", ticker: "TEST", companyName: "", quantity: 50_000, price: 300, fee: 0, date: "2026-07-06", currency: "USD" };

    test("is refused, and nothing is saved", async () => {
      await log(buy(50_000, 300, "2026-07-06"));
      expect(await split(1_000_000, 1, splitDay)).toEqual(tooLarge);
      expect(await kinds()).toEqual([]);
      expect(await list()).toEqual(["BUY 50000 at 300, 15000000"]);
    });

    test("is refused as a price too", async () => {
      await log(buy(1, 1e12, "2026-07-06"));
      expect(await split(1, 1000, splitDay)).toEqual(tooLarge);
    });

    test("is refused when the trade comes after the split, in every way it can come", async () => {
      const id = await log(buy(1, 300, "2026-07-06"));
      expect((await split(1_000_000, 1, splitDay)).success).toBe(true);
      const large = buy(50_000, 300, "2026-07-06");
      expect(await createManualTransaction(large, randomUUID())).toEqual(tooLarge);
      expect(await updateTransaction(id, large)).toEqual(tooLarge);
      expect(await commitParsedTransactions([row], "statement.pdf", randomUUID())).toEqual(tooLarge);
      expect(await list()).toEqual(["BUY 1000000 at 0.0003, 300"]);
      expect(storedTrades()).toBe(1);
      expect(await prisma.importSession.count()).toBe(0);
      // On the day of the split it is a new share already.
      await log(buy(50_000, 300, splitDay));
    });

    test("counts all splits together, so the one that keeps it small can't be removed first", async () => {
      await log(buy(50_000, 300, "2026-07-06"));
      const reverse = randomUUID();
      await split(1, 1000, splitDay, reverse);
      expect((await split(1_000_000, 1, "2026-07-09")).success).toBe(true);
      expect(await removeStockSplit(reverse)).toEqual(tooLarge);
      expect(await position()).toEqual({ shares: 50_000_000, cost: 15_000_000 });
    });
  });

  test.each([
    [{ newShares: 0 }, "Both share counts must be positive numbers."],
    [{ oldShares: -1 }, "Both share counts must be positive numbers."],
    [{ newShares: "3" }, "Both share counts must be positive numbers."],
    [{ newShares: 1 }, "A split changes the number of shares, so the two counts must differ."],
    [{ effectiveDate: "2026-07-11" }, "The split date can't be in the future."],
    [{ effectiveDate: "" }, "Invalid split date."],
    [{ ticker: "NONE" }, "Asset not found."],
  ])("with %o is refused", async (wrong, message) => {
    await log(buy(10, 300, "2026-07-06"));
    const input = { ticker: "TEST", newShares: 3, oldShares: 1, effectiveDate: splitDay, ...wrong } as never;
    expect(await applyStockSplit(input, randomUUID())).toEqual({ success: false, message });
  });
});

describe("the same form twice", () => {
  test("logs one trade, and says so when the details differ", async () => {
    const formId = await log(buy(10, 300, "2026-07-06"));
    await log(buy(10, 300, "2026-07-06"), formId);
    expect(await createManualTransaction(buy(10, 301, "2026-07-06"), formId)).toEqual({
      success: false,
      message: "This trade was already saved as BUY 10 TEST at $300.00. Reload the page and edit it there.",
    });
    expect(storedTrades()).toBe(1);
  });

  const row: ParsedRow = { type: "BUY", ticker: "TEST", companyName: "", quantity: 2, price: 100, fee: 1, date: "2026-07-06", currency: "USD" };
  const importRows = (rows: ParsedRow[], formId: string = randomUUID()) => commitParsedTransactions(rows, "statement.pdf", formId);

  test("imports a statement once, and one without anything new leaves no trace", async () => {
    const formId = randomUUID();
    expect(await importRows([row, row], formId)).toMatchObject({ success: true, imported: 2, skipped: 0 });
    for (const id of [formId, randomUUID()]) {
      expect(await importRows([row, row], id)).toEqual({
        success: true,
        message: "All 2 trades are already in the ledger.",
        imported: 0,
        skipped: 2,
      });
    }
    expect(await prisma.importSession.count()).toBe(1);
  });

  // A copy is recognized in the shares of its day, so a split in between makes no difference. On main it does.
  test("a statement from before a split is still recognized after it", async () => {
    await importRows([row]);
    await split(3, 1, "2026-07-08");
    expect(await importRows([row])).toMatchObject({ imported: 0, skipped: 1 });
  });

  test("a fill that was removed comes back with a new import, not with the old one arriving late", async () => {
    const formId = randomUUID();
    await importRows([row], formId);
    await removeTransaction((await getTransactions()).data![0].id);
    expect(await importRows([row], formId)).toMatchObject({ imported: 0 });
    expect(await importRows([row])).toMatchObject({ imported: 1 });
  });

  test("a page from before the update is asked to reload", async () => {
    const old = { success: false, message: "This page is out of date. Reload it and try again." };
    const call = (action: unknown, ...args: unknown[]) => (action as (...args: unknown[]) => Promise<unknown>)(...args);
    expect(await call(createManualTransaction, buy(10, 300, "2026-07-06"))).toEqual(old);
    expect(await call(commitParsedTransactions, [row], "statement.pdf")).toEqual(old);
    expect(await call(applyStockSplit, "TEST", 3, "2026-07-08")).toEqual(old);
    expect(storedTrades()).toBe(0);
  });
});

test.each([
  [{ amount: 1e10 }, "The amount, the price or the fee is too large."],
  [{ amount: 1e-10 }, "The amount or the price is too small."],
  [{ pricePerShare: 0.00001 }, "The amount or the price is too small."],
])("a trade the columns can't keep is refused: %o", async (wrong, message) => {
  expect(await createManualTransaction(buy(10, 300, "2026-07-06", wrong), randomUUID())).toEqual({ success: false, message });
});
