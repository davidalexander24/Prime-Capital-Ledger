"use server";

import prisma from '@/lib/prisma';
import { getSessionUserId } from '@/lib/auth';
import { getPortfolioToday } from '@/lib/portfolio';
import { getCompanyNames } from '@/lib/requestData';
import { buildPortfolioTimeline } from '@/lib/timeline';
import { toTransactionRecord } from '@/lib/transactionRecord';
import type { PortfolioValuationPoint, TopTradedAsset, TransactionRecord } from '@/lib/types';

type ActionResponse<T> = {
  success: boolean;
  data: T | null;
  error: string | null;
};

// Historical valuation timeline. The last point is today, at live prices.
export async function getHistoricalValuations(): Promise<
  ActionResponse<PortfolioValuationPoint[]> & { unavailable?: string[] }
> {
  const userId = await getSessionUserId();
  if (!userId) return { success: false, data: null, error: "Unauthorized" };
  try {
    const { valuationSeries, unavailable } = await buildPortfolioTimeline(userId);
    return { success: true, data: valuationSeries, error: null, unavailable };
  } catch (error) {
    console.error("Error fetching historical valuations:", error);
    return { success: false, data: null, error: "Failed to retrieve valuation history." };
  }
}

// 10 Most Recent Ledger Entries
export async function getRecentTransactions(): Promise<ActionResponse<TransactionRecord[]>> {
  const userId = await getSessionUserId();
  if (!userId) return { success: false, data: null, error: "Unauthorized" };
  try {
    const transactions = await prisma.transaction.findMany({
      where: { userId },
      orderBy: [{ date: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      take: 10,
      include: {
        asset: {
          select: { ticker: true, companyName: true, currency: true }
        }
      }
    });

    return { success: true, data: transactions.map(toTransactionRecord), error: null };
  } catch (error) {
    console.error("Error fetching recent transactions:", error);
    return { success: false, data: null, error: "Failed to retrieve transaction history." };
  }
}

// Daily price change for the stocks the user actually owns.
// Sorted by largest absolute % move first (biggest movers today).
export async function getHoldingsDailyChange(): Promise<ActionResponse<TopTradedAsset[]>> {
  const userId = await getSessionUserId();
  if (!userId) return { success: false, data: null, error: "Unauthorized" };
  try {
    const { totals, changePercent, trades } = await getPortfolioToday(userId);
    const names = await getCompanyNames(userId);

    const rows = totals.holdings.map((h) => ({
      ticker: h.ticker,
      name: names.get(h.ticker) ?? h.ticker,
      totalVolume: h.shares.toNumber(),
      tradeCount: trades.filter((t) => t.ticker === h.ticker).length,
      lastPrice: h.price.toNumber(),
      changePercent: changePercent.get(h.ticker) ?? null,
      currency: h.currency,
    }));

    rows.sort(
      (a, b) => Math.abs(b.changePercent ?? 0) - Math.abs(a.changePercent ?? 0)
    );

    return { success: true, data: rows, error: null };
  } catch (error) {
    console.error("Error fetching holdings daily change:", error);
    return {
      success: false,
      data: null,
      error: "Failed to retrieve holdings daily change.",
    };
  }
}
