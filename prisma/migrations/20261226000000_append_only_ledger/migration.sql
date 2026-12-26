-- CreateTable
CREATE TABLE "StockSplit" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "newShares" DECIMAL(19,9) NOT NULL,
    "oldShares" DECIMAL(19,9) NOT NULL,
    "effectiveDate" DATE NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StockSplit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Correction" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "transactionId" TEXT,
    "splitId" TEXT,
    "replacementId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Correction_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StockSplit_assetId_idx" ON "StockSplit"("assetId");

-- CreateIndex
CREATE INDEX "StockSplit_userId_idx" ON "StockSplit"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "StockSplit_id_userId_key" ON "StockSplit"("id", "userId");

-- CreateIndex
CREATE INDEX "Correction_userId_idx" ON "Correction"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "Correction_transactionId_userId_key" ON "Correction"("transactionId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "Correction_splitId_userId_key" ON "Correction"("splitId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "Correction_replacementId_userId_key" ON "Correction"("replacementId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "Transaction_id_userId_key" ON "Transaction"("id", "userId");

-- AddForeignKey
ALTER TABLE "StockSplit" ADD CONSTRAINT "StockSplit_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockSplit" ADD CONSTRAINT "StockSplit_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "Asset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Correction" ADD CONSTRAINT "Correction_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Correction" ADD CONSTRAINT "Correction_transactionId_userId_fkey" FOREIGN KEY ("transactionId", "userId") REFERENCES "Transaction"("id", "userId") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "Correction" ADD CONSTRAINT "Correction_splitId_userId_fkey" FOREIGN KEY ("splitId", "userId") REFERENCES "StockSplit"("id", "userId") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "Correction" ADD CONSTRAINT "Correction_replacementId_userId_fkey" FOREIGN KEY ("replacementId", "userId") REFERENCES "Transaction"("id", "userId") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- From here on by hand: Prisma's schema has no words for checks, functions and triggers.

ALTER TABLE "StockSplit" ADD CONSTRAINT "StockSplit_ratio_check"
    CHECK ("newShares" > 0 AND "oldShares" > 0 AND "newShares" <> "oldShares");
ALTER TABLE "Correction" ADD CONSTRAINT "Correction_target_check"
    CHECK (num_nonnulls("transactionId", "splitId") = 1);
ALTER TABLE "Correction" ADD CONSTRAINT "Correction_replacement_check"
    CHECK ("replacementId" IS NULL OR ("transactionId" IS NOT NULL AND "replacementId" <> "transactionId"));

-- Refuses every change. The one exception is a row that goes together with its whole account, and only
-- when erase_account() below asked for it. "User" is written with its schema, so that a temporary table
-- of that name can't stand in for it, and the search_path does the same for "=" and current_setting().
CREATE FUNCTION "refuse_ledger_change"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF current_setting('ledger.erase_account', true) = OLD."userId"
           AND NOT EXISTS (SELECT 1 FROM "public"."User" WHERE "id" = OLD."userId") THEN
            RETURN OLD;
        END IF;
    END IF;
    RAISE EXCEPTION 'The ledger is append-only: % on "%" is refused.', TG_OP, TG_TABLE_NAME
        USING ERRCODE = 'restrict_violation', HINT = 'Add a row to "Correction" instead.';
END $$;

CREATE TRIGGER "append_only" BEFORE UPDATE OR DELETE ON "Transaction" FOR EACH ROW EXECUTE FUNCTION "refuse_ledger_change"();
CREATE TRIGGER "append_only" BEFORE UPDATE OR DELETE ON "Correction" FOR EACH ROW EXECUTE FUNCTION "refuse_ledger_change"();
CREATE TRIGGER "append_only" BEFORE UPDATE OR DELETE ON "StockSplit" FOR EACH ROW EXECUTE FUNCTION "refuse_ledger_change"();
CREATE TRIGGER "append_only" BEFORE UPDATE OR DELETE ON "ImportSession" FOR EACH ROW EXECUTE FUNCTION "refuse_ledger_change"();
CREATE TRIGGER "append_only_truncate" BEFORE TRUNCATE ON "Transaction" FOR EACH STATEMENT EXECUTE FUNCTION "refuse_ledger_change"();
CREATE TRIGGER "append_only_truncate" BEFORE TRUNCATE ON "Correction" FOR EACH STATEMENT EXECUTE FUNCTION "refuse_ledger_change"();
CREATE TRIGGER "append_only_truncate" BEFORE TRUNCATE ON "StockSplit" FOR EACH STATEMENT EXECUTE FUNCTION "refuse_ledger_change"();
CREATE TRIGGER "append_only_truncate" BEFORE TRUNCATE ON "ImportSession" FOR EACH STATEMENT EXECUTE FUNCTION "refuse_ledger_change"();

-- A trade names its stock through "Asset", so another ticker there would change what the trade says.
CREATE TRIGGER "keep_ticker" BEFORE UPDATE OF "ticker" ON "Asset" FOR EACH ROW
    WHEN (OLD."ticker" <> NEW."ticker") EXECUTE FUNCTION "refuse_ledger_change"();

-- Erases one account with everything in it, and says how many trades that were:
--   SELECT erase_account("id") FROM "User" WHERE "email" = '...';
CREATE FUNCTION "erase_account"(account text) RETURNS integer LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE trades integer;
BEGIN
    -- Waits for a write of this account that is still running.
    PERFORM 1 FROM "public"."User" WHERE "id" = account FOR UPDATE;
    SELECT count(*) INTO trades FROM "public"."Transaction" WHERE "userId" = account;
    PERFORM set_config('ledger.erase_account', account, true);
    DELETE FROM "public"."User" WHERE "id" = account;
    PERFORM set_config('ledger.erase_account', '', true);
    RETURN trades;
END $$;
