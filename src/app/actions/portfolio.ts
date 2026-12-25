"use server";

import prisma from "@/lib/prisma";
import { Decimal, ratio } from "@/lib/ledger";
import { getPortfolioToday } from "@/lib/portfolio";
import { getCompanyNames } from "@/lib/requestData";
import { getSessionUserId } from "@/lib/auth";
import { tradeDateError } from "@/lib/dates";
import { formatDate } from "@/lib/format";
import {
  asStored,
  COUNTED,
  forUser,
  isFormId,
  OUT_OF_DATE,
  refuse,
  writeLedger,
  type WriteResult,
} from "@/lib/ledgerTables";

type ActionResponse<T> = {
  success: boolean;
  data: T | null;
  error: string | null;
};

export interface HoldingRow {
  ticker: string;
  name: string;
  currency: string;
  shares: number;
  avgPrice: number;
  lastPrice: number;
  marketValue: number;
  costBasis: number;
  pnl: number;
  pnlPct: number;
  weight: number;
  hasMissingBuy: boolean;
}

export interface PortfolioData {
  holdings: HoldingRow[];
  // Totals in the user's base currency.
  baseCurrency: string;
  totalMarketValue: number;
  totalCostBasis: number;
  totalPnl: number;
  totalPnlPct: number;
  realizedPnl: number;
  lifetimePnl: number;
  lifetimeReturnPct: number;
  // Realized P&L in the currency of the shares.
  realizedByCurrency: Record<string, number>;
  // Rupiah for one dollar, or null when nothing had to be converted.
  fxRate: number | null;
  // What Yahoo has no answer for, in words for the user.
  unavailable: string[];
}

export async function getPortfolioHoldings(): Promise<ActionResponse<PortfolioData>> {
  const userId = await getSessionUserId();
  if (!userId) return { success: false, data: null, error: "Unauthorized" };
  try {
    const { baseCurrency, fxRate, prices, replay, totals, unavailable } = await getPortfolioToday(userId);
    const names = await getCompanyNames(userId);
    const percent = (part: Decimal, whole: Decimal) => ratio(part, whole).times(100).toNumber();

    // A row stays in the currency of its share, so its P&L leaves the exchange
    // rate out. The weight and the totals are in the base currency.
    const holdings: HoldingRow[] = totals.holdings.map((h) => {
      const pnl = h.value.minus(h.cost);
      return {
        ticker: h.ticker,
        name: names.get(h.ticker) ?? h.ticker,
        currency: h.currency,
        shares: h.shares.toNumber(),
        avgPrice: h.cost.div(h.shares).toNumber(),
        lastPrice: h.price.toNumber(),
        marketValue: h.value.toNumber(),
        costBasis: h.cost.toNumber(),
        pnl: pnl.toNumber(),
        pnlPct: percent(pnl, h.cost),
        weight: h.weight.times(100).toNumber(),
        hasMissingBuy: h.missingPurchase,
      };
    });

    // Sold out, but more was sold than bought: listed so the gap is seen.
    for (const { ticker, currency, shares, missingPurchase, tradePrice } of replay.positions) {
      if (!missingPurchase || shares.gt(0)) continue;
      holdings.push({
        ticker,
        name: names.get(ticker) ?? ticker,
        currency,
        shares: 0,
        avgPrice: 0,
        lastPrice: prices.get(ticker) ?? tradePrice.toNumber(),
        marketValue: 0,
        costBasis: 0,
        pnl: 0,
        pnlPct: 0,
        weight: 0,
        hasMissingBuy: true,
      });
    }

    return {
      success: true,
      data: {
        holdings,
        baseCurrency,
        totalMarketValue: totals.marketValue.toNumber(),
        totalCostBasis: totals.cost.toNumber(),
        totalPnl: totals.unrealized.toNumber(),
        totalPnlPct: percent(totals.unrealized, totals.cost),
        realizedPnl: totals.realized.toNumber(),
        lifetimePnl: totals.lifetimeProfit.toNumber(),
        lifetimeReturnPct: totals.totalReturn.times(100).toNumber(),
        realizedByCurrency: {
          USD: replay.realized.USD.toNumber(),
          IDR: replay.realized.IDR.toNumber(),
        },
        fxRate,
        unavailable,
      },
      error: null,
    };
  } catch (error) {
    console.error("Error fetching portfolio holdings:", error);
    return {
      success: false,
      data: null,
      error: "Failed to retrieve portfolio holdings.",
    };
  }
}

export interface StockSplitInput {
  ticker: string;
  // "3 new shares for 1 old". Two numbers, because 1 for 3 has no exact decimal.
  newShares: number;
  oldShares: number;
  effectiveDate: string;
}

// Records a split. It counts for every trade before its date, also one that is entered later, and is applied
// when the ledger is read.
export async function applyStockSplit(input: StockSplitInput, formId: string): Promise<WriteResult> {
  return forUser(async (userId) => {
    if (!isFormId(formId)) return OUT_OF_DATE;

    const positive = (n: unknown) => typeof n === "number" && n > 0 && n < 1e10;
    if (!positive(input?.newShares) || !positive(input?.oldShares)) return refuse("Both share counts must be positive numbers.");
    const newShares = asStored.quantity(input.newShares);
    const oldShares = asStored.quantity(input.oldShares);
    if (!newShares.gt(0) || !oldShares.gt(0)) return refuse("Both share counts must be positive numbers.");
    if (newShares.eq(oldShares)) return refuse("A split changes the number of shares, so the two counts must differ.");
    const problem = tradeDateError(input.effectiveDate, "split date");
    if (problem) return refuse(problem);

    const asset = typeof input.ticker === "string" && (await prisma.asset.findUnique({ where: { ticker: input.ticker } }));
    if (!asset) return refuse("Asset not found.");
    const effectiveDate = asStored.date(input.effectiveDate);
    const recorded = { success: true as const, message: "Stock split recorded." };

    return writeLedger(userId, async (tx) => {
      if (await tx.stockSplit.findFirst({ where: { id: formId, userId } })) return recorded;
      const existing = await tx.stockSplit.findFirst({ where: { userId, assetId: asset.id, effectiveDate, ...COUNTED } });
      if (existing) {
        const same = newShares.times(existing.oldShares).eq(oldShares.times(existing.newShares));
        if (same) return recorded;
        return refuse(
          `A ${existing.newShares}-for-${existing.oldShares} split on ${formatDate(effectiveDate)} is already recorded. Remove it first, under Changes on the Transactions page.`
        );
      }
      await tx.stockSplit.create({ data: { id: formId, userId, assetId: asset.id, newShares, oldShares, effectiveDate } });
      return recorded;
    });
  });
}

export async function removeStockSplit(splitId: string): Promise<WriteResult> {
  return forUser(async (userId) => {
    if (typeof splitId !== "string") return OUT_OF_DATE;

    return writeLedger(userId, async (tx) => {
      const split = await tx.stockSplit.findFirst({ where: { id: splitId, userId }, include: { correction: true } });
      if (!split) return refuse("Stock split not found.");
      if (!split.correction) await tx.correction.create({ data: { userId, splitId } });
      return { success: true, message: "Stock split removed." };
    });
  });
}
