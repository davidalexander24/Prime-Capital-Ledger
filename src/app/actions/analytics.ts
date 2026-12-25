"use server";

import { buildPortfolioTimeline } from "@/lib/timeline";
import { getSessionUserId } from "@/lib/auth";
import { formatMoney, roundTo } from "@/lib/format";
import { getPortfolioToday } from "@/lib/portfolio";

type ActionResponse<T> = {
  success: boolean;
  data: T | null;
  error: string | null;
};

export interface MonthlyReturn {
  month: string;
  // The return of this month, in percent.
  monthly: number;
  // The returns from the first month through this one, compounded, in percent.
  cumulative: number;
}

// Share of portfolio value per ticker, largest first. The chart picks colors.
export interface SectorAllocation {
  name: string;
  value: number;
}

export interface AnalyticsMetric {
  label: string;
  value: string;
  icon: string;
  detail: string;
}

export interface AnalyticsData {
  monthlyReturns: MonthlyReturn[];
  sectorAllocation: SectorAllocation[];
  metrics: AnalyticsMetric[];
  // What Yahoo has no answer for, in words for the user.
  unavailable: string[];
}

const MONTH_LABEL = new Intl.DateTimeFormat("en-US", { month: "short", year: "2-digit", timeZone: "UTC" });

const percent = (ratio: number, digits: number) => `${roundTo(ratio * 100, digits).toFixed(digits)}%`;

export async function getAnalyticsData(): Promise<ActionResponse<AnalyticsData>> {
  const userId = await getSessionUserId();
  if (!userId) return { success: false, data: null, error: "Unauthorized" };
  try {
    const [{ performance, unavailable }, { baseCurrency, totals }] = await Promise.all([
      buildPortfolioTimeline(userId),
      getPortfolioToday(userId),
    ]);

    const monthlyReturns: MonthlyReturn[] = performance.months.map((m) => ({
      month: MONTH_LABEL.format(new Date(`${m.month}-01`)),
      monthly: roundTo(m.return * 100, 2),
      cumulative: roundTo(m.cumulative * 100, 2),
    }));

    // The same weights as on the Portfolio page.
    const sectorAllocation: SectorAllocation[] = totals.holdings
      .map((h) => ({ name: h.ticker, value: h.weight.times(100).toDecimalPlaces(1).toNumber() }))
      // Holdings that round to 0.0% of the portfolio would only add "0%" rows.
      .filter((item) => item.value > 0);

    const metrics: AnalyticsMetric[] = [
      {
        label: "Sharpe Ratio",
        value: roundTo(performance.sharpe, 2).toFixed(2),
        icon: "Target",
        detail: "Yearly, risk-free rate 0",
      },
      {
        label: "Max Drawdown",
        value: percent(performance.maxDrawdown, 2),
        icon: "Activity",
        detail: "Peak to trough",
      },
      {
        label: "Win Rate",
        value: percent(performance.winRate, 1),
        icon: "TrendingUp",
        detail: "Profitable months",
      },
      {
        label: "Avg Return",
        value: percent(performance.averageMonth, 2),
        icon: "BarChart3",
        detail: "Monthly average",
      },
      {
        label: "Realized P&L",
        value: formatMoney(totals.realized.toNumber(), baseCurrency, { signed: true }),
        icon: "Wallet",
        detail: "Locked-in gains",
      },
    ];

    return {
      success: true,
      data: { monthlyReturns, sectorAllocation, metrics, unavailable },
      error: null,
    };
  } catch (error) {
    console.error("Error calculating analytics:", error);
    return {
      success: false,
      data: null,
      error: "Failed to calculate analytics data.",
    };
  }
}
