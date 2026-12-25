// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ValuationChart } from "@/components/charts/valuation-chart";
import type { PortfolioValuationPoint } from "@/lib/types";

// Bought for 1,000 on 1 June. It is worth 1,000 at the first close, then 1,200.
// Half is sold for 600 on 10 June and 300 more bought on 22 June. The week
// before the last day, the 24th, starts at the close of the 17th.
const point = (date: string, value: number, cost: number, bought: number, sold: number): PortfolioValuationPoint => ({
  date,
  totalMarketValue: value,
  totalCostBasis: cost,
  unrealizedPnL: value - cost,
  purchasesToDate: bought,
  proceedsToDate: sold,
});
const data = [
  point("2026-06-01", 1000, 1000, 1000, 0),
  point("2026-06-05", 1200, 1000, 1000, 0),
  point("2026-06-10", 600, 500, 1000, 600),
  point("2026-06-17", 500, 500, 1000, 600),
  point("2026-06-22", 900, 800, 1300, 600),
  point("2026-06-24", 720, 800, 1300, 600),
];

const WIDTH = 800;
const HEIGHT = 280;
let root: Root;
let host: HTMLElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  // jsdom has no layout, so every element gets the size of the chart.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, WIDTH, HEIGHT));
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(WIDTH);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const render = (currency: string) => act(async () => root.render(<ValuationChart data={data} currency={currency} />));
const header = () => host.querySelector("h2")!.nextElementSibling!.textContent;
const chart = () => host.querySelector(".recharts-wrapper")!;
const frame = () => new Promise((done) => setTimeout(done, 40));
const send = (target: Element, event: Event) =>
  act(async () => {
    target.dispatchEvent(event);
    await frame();
  });
const mouse = (type: string, x: number) =>
  send(chart(), new MouseEvent(type, { bubbles: true, clientX: x, clientY: 100, relatedTarget: document.body }));
const choose = (period: string) =>
  act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent === period)!.click());

// The plot area starts after the axis: margin 8 + width 52, and ends 16 before the edge.
const at = (index: number, points: number) => 60 + ((WIDTH - 60 - 16) * index) / (points - 1);

describe("the number above the valuation chart", () => {
  test("follows the mouse and goes back when it leaves", async () => {
    await render("USD");
    expect(header()).toBe("$720.00+$20.00 (+1.54%)All time");

    await mouse("mousemove", at(1, 6));
    expect(header()).toBe("$1,200.00+$200.00 (+20.00%)05 Jun 2026");
    // The money of the sale still counts: 600 + 600 - 1,000.
    await mouse("mousemove", at(2, 6));
    expect(header()).toBe("$600.00+$200.00 (+20.00%)10 Jun 2026");
    // 900 + 600 - 1,300, of the 1,300 put in by then.
    await mouse("mousemove", at(4, 6));
    expect(header()).toBe("$900.00+$200.00 (+15.38%)22 Jun 2026");

    await mouse("mouseout", at(4, 6));
    expect(header()).toBe("$720.00+$20.00 (+1.54%)All time");
  });

  test("counts from the start of the chosen period", async () => {
    await render("IDR");
    await choose("1W");
    expect(header()).toBe("Rp720-Rp80 (-10.00%)Past week");

    // The close it starts from: nothing has changed yet.
    await mouse("mousemove", at(0, 3));
    expect(header()).toBe("Rp500+Rp0 (+0.00%)17 Jun 2026");
    // 900 - (500 + 300 bought), of 800.
    await mouse("mousemove", at(1, 3));
    expect(header()).toBe("Rp900+Rp100 (+12.50%)22 Jun 2026");
  });

  // A touch belongs to the element it started on, so that one has to survive the
  // header changing. And Recharts keeps the day after a touch by itself.
  test("follows a finger and goes back when it is lifted", async () => {
    await render("USD");
    const area = host.querySelector(".recharts-area-area")!;
    const touch = (type: string, x?: number) =>
      send(
        area,
        Object.assign(new Event(type, { bubbles: true }), { touches: x === undefined ? [] : [{ clientX: x, clientY: 100 }] })
      );
    await touch("touchstart", at(1, 6));
    await touch("touchmove", at(2, 6));
    expect(header()).toBe("$600.00+$200.00 (+20.00%)10 Jun 2026");
    await touch("touchmove", at(4, 6));
    expect(header()).toBe("$900.00+$200.00 (+15.38%)22 Jun 2026");
    await touch("touchend");
    expect(header()).toBe("$720.00+$20.00 (+1.54%)All time");
  });

  test("follows the arrow keys", async () => {
    await render("USD");
    const surface = host.querySelector<SVGElement>(".recharts-surface")!;
    await act(async () => surface.focus());
    await send(surface, new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(header()).toBe("$1,200.00+$200.00 (+20.00%)05 Jun 2026");
    await act(async () => surface.blur());
    expect(header()).toBe("$720.00+$20.00 (+1.54%)All time");
  });
});
