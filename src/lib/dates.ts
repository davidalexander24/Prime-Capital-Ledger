// Calendar dates as strings, "2026-07-06". The ledger stores dates without a
// time, as midnight UTC.

const DAY_MS = 86_400_000;

export const dayOf = (date: Date): string => date.toISOString().slice(0, 10);

export function addDays(day: string, days: number): string {
  return dayOf(new Date(Date.parse(day) + days * DAY_MS));
}

const JAKARTA = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Jakarta",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

// The app's users trade from Jakarta, so that is where its day changes.
export const todayInJakarta = (): string => JAKARTA.format(new Date());

export const FIRST_TRADE_DAY = "1970-01-01";

// Why a trade or a split can't have this date, or null when it can.
export function tradeDateError(value: string, name = "transaction date"): string | null {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return `Invalid ${name}.`;
  if (date.getTime() < Date.parse(FIRST_TRADE_DAY)) return `The ${name} can't be before 1 January 1970.`;
  if (dayOf(date) > todayInJakarta() || date.getUTCFullYear() > 9999) return `The ${name} can't be in the future.`;
  return null;
}
