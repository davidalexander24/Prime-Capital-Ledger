// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ChangesCard } from "@/components/dashboard/changes-card";
import type { LedgerChange, SplitDetails, TradeDetails } from "@/lib/types";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/app/actions/portfolio", () => ({ removeStockSplit: async () => ({ success: true, message: "" }) }));

let root: Root;
let host: HTMLElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const show = (changes: LedgerChange[]) => act(async () => root.render(<ChangesCard changes={changes} />));
const rows = () => [...host.querySelectorAll("li")].map((li) => li.textContent);
const changedAt = "2026-07-10T06:00:00.000Z";
const trade: TradeDetails = {
  ticker: "TEST",
  assetName: "Test Inc",
  currency: "USD",
  type: "BUY",
  date: "2026-07-06",
  quantity: 0.123456789,
  pricePerShare: 300.0012,
  fee: 0,
};
const split: SplitDetails = {
  id: "split",
  ticker: "BBCA.JK",
  assetName: "BCA",
  newShares: 1,
  oldShares: 10,
  effectiveDate: "2026-07-08",
  counts: true,
};

test("shows both versions without rounding, and marks what differs", async () => {
  await show([{ id: "1", changedAt, kind: "edited", before: trade, after: { ...trade, pricePerShare: 300.0013 } }]);
  expect(rows()).toEqual([
    "Edited10 Jul 2026, 13:00BeforeBUY 0.123456789 TEST at $300.0012, 06 Jul 2026AfterBUY 0.123456789 TEST at $300.0013, 06 Jul 2026",
  ]);
  expect([...host.querySelectorAll("dd .font-semibold")].map((e) => e.textContent)).toEqual(["$300.0012", "$300.0013"]);
});

test("a split can be removed while it counts", async () => {
  await show([{ id: "1", changedAt, kind: "split recorded", split }]);
  expect(rows()).toEqual(["Split recorded10 Jul 2026, 13:00BBCA 1-for-10, 08 Jul 2026Remove"]);
  await show([
    { id: "2", changedAt, kind: "split removed", split: { ...split, counts: false } },
    { id: "1", changedAt, kind: "split recorded", split: { ...split, counts: false } },
  ]);
  expect(host.querySelector("li button")).toBeNull();
});

test("shows ten, and the rest on request", async () => {
  await show(Array.from({ length: 12 }, (_, i) => ({ id: String(i), changedAt, kind: "removed", before: trade })));
  expect(rows()).toHaveLength(10);
  const more = [...host.querySelectorAll("button")].find((b) => b.textContent === "Show all 12")!;
  await act(async () => more.click());
  expect(rows()).toHaveLength(12);
});
