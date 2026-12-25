"use server";

import prisma from "@/lib/prisma";
import { ratio, type Decimal } from "@/lib/ledger";
import { getPortfolioToday } from "@/lib/portfolio";
import { getCompanyNames } from "@/lib/requestData";
import { getServerSession } from "next-auth";
import { authOptions, getSessionUserId } from "@/lib/auth";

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

export async function applyStockSplit(
  ticker: string,
  splitRatio: number,
  effectiveDateStr: string
): Promise<ActionResponse<void>> {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !session.user) {
      return { success: false, data: null, error: "Unauthorized" };
    }
    const userId = session.user.id;

    if (!Number.isFinite(splitRatio) || splitRatio <= 0) {
      return { success: false, data: null, error: "Split ratio must be a positive number." };
    }

    const effectiveDate = new Date(effectiveDateStr);
    if (Number.isNaN(effectiveDate.getTime())) {
      return { success: false, data: null, error: "Invalid effective date." };
    }

    const asset = await prisma.asset.findUnique({
      where: { ticker }
    });
    if (!asset) return { success: false, data: null, error: "Asset not found" };

    const transactions = await prisma.transaction.findMany({
      where: {
        userId,
        assetId: asset.id,
        date: { lt: effectiveDate },
      }
    });

    await prisma.$transaction(async (tx) => {
      for (const t of transactions) {
        const newQty = Number(t.quantity) * splitRatio;
        const newPrice = Number(t.executionPrice) / splitRatio;
        
        await tx.transaction.update({
          where: { id: t.id },
          data: {
            quantity: newQty,
            executionPrice: newPrice,
          }
        });
      }
    });

    return { success: true, data: null, error: null };
  } catch (error) {
    console.error("Error applying stock split:", error);
    return { success: false, data: null, error: "Failed to apply stock split." };
  }
}
