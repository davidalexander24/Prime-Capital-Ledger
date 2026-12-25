import { expect, test } from "vitest";
import { formatMoney, formatPercent } from "@/lib/format";

// In floating point 10.325 * 100 is 1032.4999999999998 and 1.005 * 100 is 100.49999999999999.
test("a half is rounded up, in percent and in money", () => {
  expect(formatPercent(10.325)).toBe("10.33%");
  expect(formatPercent(-10.325)).toBe("-10.33%");
  expect(formatMoney(1.005, "USD")).toBe("$1.01");
  expect(formatMoney(-2.5, "IDR")).toBe("-Rp3");
});

test("what rounds to nothing has no minus", () => {
  expect(formatPercent(-0.004, { signed: true })).toBe("+0.00%");
  expect(formatMoney(-0.004, "USD", { signed: true })).toBe("+$0.00");
});

test("large amounts keep every digit", () => {
  expect(formatMoney(1_234_567_890_123, "IDR")).toBe("Rp1.234.567.890.123");
  expect(formatMoney(98_765_432_109.87, "USD")).toBe("$98,765,432,109.87");
});
