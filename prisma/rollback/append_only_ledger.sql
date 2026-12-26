-- Back to the tables of before append-only: one row per trade, splits written into the older trades.
-- The history of changes is lost, so make a backup first.
BEGIN;
LOCK TABLE "Transaction", "Correction", "StockSplit" IN ACCESS EXCLUSIVE MODE;

DROP TRIGGER "append_only" ON "Transaction";
DROP TRIGGER "append_only_truncate" ON "Transaction";
DROP TRIGGER "append_only" ON "ImportSession";
DROP TRIGGER "append_only_truncate" ON "ImportSession";
DROP TRIGGER "keep_ticker" ON "Asset";

-- What each trade says now. "first" is the row it began as: version 3 of "abc" has the id "abc.3".
CREATE TEMP TABLE counted ON COMMIT DROP AS
SELECT t.*, 1::numeric AS new, 1::numeric AS old,
    CASE WHEN EXISTS (SELECT 1 FROM "Correction" c WHERE c."replacementId" = t."id")
         THEN regexp_replace(t."id", '\.[0-9]+$', '') ELSE t."id" END AS first
FROM "Transaction" t
WHERE NOT EXISTS (SELECT 1 FROM "Correction" c WHERE c."transactionId" = t."id");

DO $$
DECLARE s record;
BEGIN
    FOR s IN SELECT * FROM "StockSplit" x WHERE NOT EXISTS (SELECT 1 FROM "Correction" c WHERE c."splitId" = x."id") LOOP
        UPDATE counted SET new = new * s."newShares", old = old * s."oldShares"
        WHERE "userId" = s."userId" AND "assetId" = s."assetId" AND "date" < s."effectiveDate";
    END LOOP;
END $$;

-- The app refuses a split that makes a trade larger than its columns. If one is there all the same, that stock of
-- that person goes back without its splits, so that it doesn't keep everybody else here.
UPDATE counted SET new = 1, old = 1 WHERE ("userId", "assetId") IN (
    SELECT "userId", "assetId" FROM counted
    WHERE round("quantity" * new / old, 9) >= 1e10 OR round("executionPrice" * old / new, 4) >= 1e15);

DROP TABLE "Correction", "StockSplit";
DELETE FROM "Transaction" WHERE "id" NOT IN (SELECT first FROM counted);
UPDATE "Transaction" t
SET "assetId" = c."assetId", "type" = c."type", "fee" = c."fee", "date" = c."date",
    "quantity" = c."quantity" * c.new / c.old, "executionPrice" = c."executionPrice" * c.old / c.new
FROM counted c WHERE c.first = t."id" AND (c."id" <> t."id" OR c.new <> c.old);

DO $$
BEGIN
    IF (SELECT count(*) FROM "Transaction") <> (SELECT count(*) FROM counted) THEN
        RAISE EXCEPTION 'The number of trades does not add up. Nothing was changed.';
    END IF;
END $$;

DROP FUNCTION "erase_account"(text);
DROP FUNCTION "refuse_ledger_change"();
DROP INDEX "Transaction_id_userId_key";
DELETE FROM "_prisma_migrations" WHERE "migration_name" IN ('0_init', '20261226000000_append_only_ledger');
COMMIT;
