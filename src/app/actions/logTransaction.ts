"use server";

import { currencyForTicker, isSupportedTicker } from "@/lib/currency";
import { tradeDateError } from "@/lib/dates";
import { formatMoney, formatQuantity } from "@/lib/format";
import { Decimal } from "@/lib/ledger";
import {
  asStored,
  assetIds,
  CHANGED_MEANWHILE,
  COUNTED,
  fits,
  forUser,
  isFormId,
  nextVersionId,
  OUT_OF_DATE,
  refuse,
  sameTrade,
  writeLedger,
  type TradeFields,
  type WriteResult,
} from "@/lib/ledgerTables";

export interface LogTransactionInput {
  ticker: string;
  companyName: string;
  type: "BUY" | "SELL";
  inputMode: "shares" | "dollars";
  amount: number; // share count, or money amount in the asset's currency
  pricePerShare: number;
  fee: number;
  date: string;
}

function validateInput(input: LogTransactionInput): string | null {
  if (typeof input?.ticker !== "string" || input.ticker.trim().length === 0) {
    return "Ticker symbol is required.";
  }
  if (!isSupportedTicker(input.ticker)) {
    return "Only US and IDX (.JK) listings are supported.";
  }
  if (input.type !== "BUY" && input.type !== "SELL") {
    return "Invalid transaction type.";
  }
  if (input.inputMode !== "shares" && input.inputMode !== "dollars") {
    return "Invalid input mode.";
  }
  if (!Number.isFinite(input.pricePerShare) || input.pricePerShare <= 0) {
    return "Price per share must be a positive number.";
  }
  if (!Number.isFinite(input.amount) || input.amount <= 0) {
    return "Amount must be a positive number.";
  }
  if (input.fee != null && (!Number.isFinite(input.fee) || input.fee < 0)) {
    return "Fee must be a non-negative number.";
  }
  return tradeDateError(input.date);
}

// The trade as the ledger will keep it, or why it can't.
async function toFields(input: LogTransactionInput): Promise<TradeFields | string> {
  const problem = validateInput(input);
  if (problem) return problem;

  const { amount, pricePerShare, inputMode, type } = input;
  const amounts = {
    quantity: asStored.quantity(inputMode === "shares" ? amount : new Decimal(amount).div(pricePerShare)),
    executionPrice: asStored.money(pricePerShare),
    fee: asStored.money(input.fee || 0),
  };
  if (!amounts.quantity.gt(0) || !amounts.executionPrice.gt(0)) return "The amount or the price is too small.";
  if (!fits(amounts)) return "The amount, the price or the fee is too large.";

  const ticker = input.ticker.trim().toUpperCase();
  const ids = await assetIds(new Map([[ticker, String(input.companyName ?? "")]]));
  return { assetId: ids.get(ticker)!, type, ...amounts, date: asStored.date(input.date) };
}

export async function createManualTransaction(input: LogTransactionInput, formId: string): Promise<WriteResult> {
  return forUser(async (userId) => {
    if (!isFormId(formId)) return OUT_OF_DATE;
    const fields = await toFields(input);
    if (typeof fields === "string") return refuse(fields);

    const { type, quantity, executionPrice } = fields;
    const ticker = input.ticker.trim().toUpperCase();
    const currency = currencyForTicker(ticker);
    const shares = `${formatQuantity(quantity.toNumber())} shares`;
    const logged = {
      success: true as const,
      message: `Successfully logged ${type} of ${
        input.inputMode === "dollars" ? `${shares} (${formatMoney(input.amount, currency)})` : shares
      } of ${ticker} at ${formatMoney(executionPrice.toNumber(), currency)}/share.`,
    };

    return writeLedger(userId, async (tx) => {
      const saved = await tx.transaction.findFirst({ where: { id: formId, userId }, include: { asset: true } });
      if (saved && !sameTrade(saved, fields)) {
        const { ticker, currency } = saved.asset!;
        const price = formatMoney(saved.executionPrice.toNumber(), currency);
        return refuse(
          `This trade was already saved as ${saved.type} ${formatQuantity(saved.quantity.toNumber())} ${ticker} at ${price}. Reload the page and edit it there.`
        );
      }
      if (!saved) await tx.transaction.create({ data: { ...fields, id: formId, userId } });
      return logged;
    });
  });
}

// Writes the new version beside the old one and takes the old one out of the count.
export async function updateTransaction(transactionId: string, input: LogTransactionInput): Promise<WriteResult> {
  return forUser(async (userId) => {
    if (typeof transactionId !== "string") return OUT_OF_DATE;
    const fields = await toFields(input);
    if (typeof fields === "string") return refuse(fields);
    const updated = { success: true as const, message: "Transaction updated successfully." };

    return writeLedger(userId, async (tx) => {
      const trade = await tx.transaction.findFirst({
        where: { id: transactionId, userId },
        include: { correction: true, replaces: true },
      });
      if (!trade) return refuse("Transaction not found.");

      if (trade.correction) {
        // The same edit a second time is fine, as long as what it wrote still counts.
        const { replacementId } = trade.correction;
        const replacement =
          replacementId && (await tx.transaction.findFirst({ where: { id: replacementId, userId, ...COUNTED } }));
        return replacement && sameTrade(replacement, fields) ? updated : CHANGED_MEANWHILE;
      }
      if (sameTrade(trade, fields)) return { success: true, message: "Nothing changed." };

      const replacementId = nextVersionId(trade);
      const { createdAt, importSessionId } = trade;
      await tx.transaction.create({ data: { ...fields, id: replacementId, userId, createdAt, importSessionId } });
      await tx.correction.create({ data: { userId, transactionId, replacementId } });
      return updated;
    });
  });
}

// The trade stays in the ledger and no longer counts.
export async function removeTransaction(transactionId: string): Promise<WriteResult> {
  return forUser(async (userId) => {
    if (typeof transactionId !== "string") return OUT_OF_DATE;

    return writeLedger(userId, async (tx) => {
      const trade = await tx.transaction.findFirst({
        where: { id: transactionId, userId },
        include: { correction: true },
      });
      if (!trade) return refuse("Transaction not found.");
      if (trade.correction?.replacementId) return CHANGED_MEANWHILE;
      if (!trade.correction) await tx.correction.create({ data: { userId, transactionId } });
      return { success: true, message: "Transaction removed." };
    });
  });
}
