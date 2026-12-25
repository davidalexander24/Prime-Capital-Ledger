import { addDays } from "@/lib/dates";
import type { PortfolioValuationPoint } from "@/lib/types";

export type PeriodId = "1W" | "1M" | "3M" | "YTD" | "1Y" | "ALL";

// The day a period is counted from, or null for the whole history.
function periodStart(last: string, period: PeriodId): string | null {
  switch (period) {
    case "1W":
      return addDays(last, -7);
    case "1M":
      return monthsBefore(last, 1);
    case "3M":
      return monthsBefore(last, 3);
    case "1Y":
      return monthsBefore(last, 12);
    case "YTD":
      return `${Number(last.slice(0, 4)) - 1}-12-31`;
    default:
      return null;
  }
}

// The same day of an earlier month, or its last day: 31 March to 28 February.
function monthsBefore(day: string, months: number): string {
  const [year, month, date] = day.split("-").map(Number);
  const lastOfMonth = new Date(Date.UTC(year, month - months, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - 1 - months, Math.min(date, lastOfMonth))).toISOString().slice(0, 10);
}

// The points of a period. The first one is the last close on or before the day
// it is counted from. When the ledger is younger than that, `opening` is null:
// the period starts before the first trade, with nothing.
export function sliceByPeriod(
  data: PortfolioValuationPoint[],
  period: PeriodId
): { points: PortfolioValuationPoint[]; opening: PortfolioValuationPoint | null } {
  const start = data.length ? periodStart(data[data.length - 1].date, period) : null;
  const index = start === null ? -1 : data.findLastIndex((p) => p.date <= start);
  return index === -1 ? { points: data, opening: null } : { points: data.slice(index), opening: data[index] };
}

// The profit between two points, sold shares included, and what it is of the
// money that was in: the opening value plus the purchases since.
export function changeBetween(
  opening: PortfolioValuationPoint | null,
  end: PortfolioValuationPoint | undefined
): { amount: number; percent: number } {
  if (!end) return { amount: 0, percent: 0 };
  const invested =
    (opening?.totalMarketValue ?? 0) + end.purchasesToDate - (opening?.purchasesToDate ?? 0);
  const amount = end.totalMarketValue + end.proceedsToDate - (opening?.proceedsToDate ?? 0) - invested;
  return { amount, percent: invested > 0 ? (amount / invested) * 100 : 0 };
}
