import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createDatabase, dropDatabase, prisma, serverUrl } from "../support/postgres";

// What the database itself refuses, whoever asks: in SQL and through Prisma.

describe.skipIf(!serverUrl)("the ledger tables", () => {
  const everything = async () =>
    JSON.stringify([
      await prisma.transaction.findMany({ orderBy: { id: "asc" } }),
      await prisma.correction.findMany({ orderBy: { id: "asc" } }),
      await prisma.stockSplit.findMany({ orderBy: { id: "asc" } }),
      await prisma.importSession.findMany({ orderBy: { id: "asc" } }),
      await prisma.asset.findMany({ orderBy: { id: "asc" } }),
      await prisma.user.findMany({ orderBy: { id: "asc" }, select: { id: true } }),
    ]);

  beforeAll(async () => {
    await createDatabase();
    const trade = { assetId: "test", type: "BUY", quantity: 10, executionPrice: 300, date: new Date("2026-07-06") } as const;
    await prisma.asset.create({ data: { id: "test", ticker: "TEST", companyName: "Test", currency: "USD" } });
    for (const userId of ["ann", "bob"]) {
      await prisma.user.create({ data: { id: userId, email: `${userId}@example.com` } });
      await prisma.importSession.create({ data: { id: `${userId}-import`, userId, filename: "statement.pdf" } });
      await prisma.transaction.createMany({
        data: [
          { ...trade, id: `${userId}-1`, userId, importSessionId: `${userId}-import` },
          { ...trade, id: `${userId}-1.2`, userId, fee: 1, importSessionId: `${userId}-import` },
          { ...trade, id: `${userId}-2`, userId },
        ],
      });
      await prisma.stockSplit.create({
        data: { id: `${userId}-split`, userId, assetId: "test", newShares: 3, oldShares: 1, effectiveDate: new Date("2026-07-08") },
      });
      await prisma.correction.createMany({
        data: [
          { id: `${userId}-edit`, userId, transactionId: `${userId}-1`, replacementId: `${userId}-1.2` },
          { id: `${userId}-unsplit`, userId, splitId: `${userId}-split` },
        ],
      });
    }
  }, 60_000);
  afterAll(dropDatabase);

  const refused = async (work: () => Promise<unknown>, reason: RegExp = /The ledger is append-only: \w+ on .{3,30} is refused/) => {
    const before = await everything();
    await expect(work()).rejects.toThrow(reason);
    expect(await everything()).toBe(before);
  };

  test.each([
    `UPDATE "Transaction" SET "fee" = 1`,
    `UPDATE "Transaction" SET "fee" = "fee" WHERE "id" = 'ann-2'`,
    `DELETE FROM "Transaction" WHERE "id" = 'ann-2'`,
    `TRUNCATE "Transaction" CASCADE`,
    `UPDATE "Correction" SET "replacementId" = NULL`,
    `DELETE FROM "Correction"`,
    `TRUNCATE "Correction"`,
    `UPDATE "StockSplit" SET "newShares" = 2`,
    `DELETE FROM "StockSplit"`,
    `TRUNCATE "StockSplit" CASCADE`,
    `UPDATE "ImportSession" SET "filename" = 'x'`,
    `DELETE FROM "ImportSession"`,
    `TRUNCATE "ImportSession" CASCADE`,
    // From the side: through the tables the ledger hangs on.
    `DELETE FROM "User" WHERE "id" = 'ann'`,
    `UPDATE "User" SET "id" = 'eve' WHERE "id" = 'ann'`,
    `TRUNCATE "User" CASCADE`,
    `TRUNCATE "Asset" CASCADE`,
    `DELETE FROM "Asset"`,
    `UPDATE "Asset" SET "ticker" = 'OTHER'`,
    `UPDATE "Asset" SET "id" = 'other'`,
    `INSERT INTO "Transaction" ("id", "userId", "type", "quantity", "executionPrice", "date")
       VALUES ('ann-2', 'ann', 'BUY', 1, 1, '2026-07-06') ON CONFLICT ("id") DO UPDATE SET "quantity" = 1`,
    `MERGE INTO "Transaction" t USING (SELECT 'ann-2' AS id) s ON t."id" = s.id WHEN MATCHED THEN DELETE`,
    `WITH gone AS (DELETE FROM "Transaction" RETURNING *) SELECT count(*) FROM gone`,
  ])("refuse %s", (statement) => refused(() => prisma.$executeRawUnsafe(statement)));

  test.each<[string, () => Promise<unknown>]>([
    ["transaction.update", () => prisma.transaction.update({ where: { id: "ann-2" }, data: { fee: 1 } })],
    ["transaction.updateMany", () => prisma.transaction.updateMany({ data: { fee: 1 } })],
    ["transaction.delete", () => prisma.transaction.delete({ where: { id: "ann-2" } })],
    ["transaction.deleteMany", () => prisma.transaction.deleteMany({ where: { userId: "ann" } })],
    [
      "transaction.upsert",
      () =>
        prisma.transaction.upsert({
          where: { id: "ann-2" },
          update: { fee: 2 },
          create: { userId: "ann", type: "BUY", quantity: 1, executionPrice: 1, date: new Date() },
        }),
    ],
    ["correction.deleteMany", () => prisma.correction.deleteMany()],
    ["stockSplit.update", () => prisma.stockSplit.update({ where: { id: "ann-split" }, data: { newShares: 2 } })],
    ["importSession.delete", () => prisma.importSession.delete({ where: { id: "ann-import" } })],
    ["user.delete", () => prisma.user.delete({ where: { id: "ann" } })],
    ["asset.update", () => prisma.asset.update({ where: { id: "test" }, data: { ticker: "OTHER" } })],
  ])("refuse %s in Prisma", (_, call) => refused(call));

  test.each([
    ["a second correction of a trade", { userId: "ann", transactionId: "ann-1" }, /Unique constraint/],
    ["a second correction of a split", { userId: "ann", splitId: "ann-split" }, /Unique constraint/],
    ["a correction of somebody else's trade", { userId: "ann", transactionId: "bob-2" }, /Foreign key constraint/],
    ["somebody else's trade as the new version", { userId: "ann", transactionId: "ann-2", replacementId: "bob-2" }, /Foreign key constraint/],
    ["a trade that replaces itself", { userId: "ann", transactionId: "ann-2", replacementId: "ann-2" }, /Correction_replacement_check/],
    ["a correction of nothing", { userId: "ann" }, /Correction_target_check/],
    ["a correction of a trade and a split at once", { userId: "ann", transactionId: "ann-2", splitId: "ann-split" }, /Correction_target_check|Unique/],
  ])("refuse %s", (_, data, reason) => refused(() => prisma.correction.create({ data }), reason));

  test.each([
    [0, 1],
    [1, -1],
    [2, 2],
  ])("refuse a split of %d for %d", (newShares, oldShares) =>
    refused(
      () => prisma.stockSplit.create({ data: { userId: "ann", assetId: "test", newShares, oldShares, effectiveDate: new Date() } }),
      /StockSplit_ratio_check/
    )
  );

  test("still allow what is not the ledger", async () => {
    await prisma.asset.update({ where: { id: "test" }, data: { companyName: "Test Inc", currency: "USD" } });
    await prisma.user.update({ where: { id: "ann" }, data: { baseCurrency: "USD" } });
    await prisma.user.create({ data: { id: "eve", email: "eve@example.com" } });
    await prisma.user.delete({ where: { id: "eve" } });
  });

  // The setting is what erase_account() uses. On its own it opens nothing.
  test.each([
    `DELETE FROM "Transaction" WHERE "id" = 'ann-2'`,
    `UPDATE "Transaction" SET "fee" = 3 WHERE "id" = 'ann-2'`,
    `DELETE FROM "User" WHERE "id" = 'bob'`,
    `TRUNCATE "User" CASCADE`,
  ])("refuse %s with the erase setting set by hand", (statement) =>
    refused(() =>
      prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT set_config('ledger.erase_account', 'ann', true)`;
        await tx.$executeRawUnsafe(`CREATE TEMPORARY TABLE "User" ("id" text) ON COMMIT DROP`);
        await tx.$executeRawUnsafe(statement.replace(`"User"`, `"public"."User"`));
      })
    )
  );

  // Whoever may make a schema could put another "=" and another current_setting() in front of the real ones, with
  // which every row looks like one of an account that is being erased.
  test("refuse a DELETE with an operator and a function of one's own", () =>
    refused(() =>
      prisma.$transaction(async (tx) => {
        for (const statement of [
          `CREATE SCHEMA "mine"`,
          `CREATE FUNCTION "mine"."current_setting"(text, boolean) RETURNS text LANGUAGE sql AS $$ SELECT 'erase' $$`,
          `CREATE FUNCTION "mine"."equal"(text, text) RETURNS boolean LANGUAGE sql
             AS $$ SELECT $1 OPERATOR(pg_catalog.=) 'DELETE' OR $1 OPERATOR(pg_catalog.=) 'erase' $$`,
          `CREATE OPERATOR "mine".= (LEFTARG = text, RIGHTARG = text, FUNCTION = "mine"."equal")`,
          `SET LOCAL search_path = "mine", pg_catalog`,
          `DELETE FROM "public"."Transaction" WHERE "id" OPERATOR(pg_catalog.=) 'ann-2'`,
        ])
          await tx.$executeRawUnsafe(statement);
      })
    )
  );

  test("erase_account erases one account with everything in it, and nothing of another", async () => {
    const [{ trades }] = await prisma.$queryRaw<[{ trades: number }]>`
      SELECT erase_account("id") AS trades FROM "User" WHERE "email" = 'ann@example.com'`;
    expect(trades).toBe(3);
    for (const table of [prisma.transaction, prisma.correction, prisma.stockSplit, prisma.importSession]) {
      const rows = await (table as typeof prisma.transaction).findMany();
      expect(new Set(rows.map((row) => row.userId))).toEqual(new Set(["bob"]));
    }
    expect(await prisma.transaction.count()).toBe(3);
    expect(await prisma.user.findMany({ select: { id: true } })).toEqual([{ id: "bob" }]);
    await refused(() => prisma.user.delete({ where: { id: "bob" } }));
  });
});
