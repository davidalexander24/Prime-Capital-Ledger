"use client";

import { memo, useEffect, useMemo, useState } from "react";
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  useActiveTooltipLabel,
  useIsTooltipActive,
} from "recharts";
import type { PortfolioValuationPoint } from "@/lib/types";
import {
  axisValueFormatter,
  formatAxisDate,
  formatDate,
  formatMoney,
  formatPercent,
} from "@/lib/format";
import { changeBetween, sliceByPeriod, type PeriodId } from "@/lib/period";

const PERIODS: Array<{ id: PeriodId; label: string; longLabel: string }> = [
  { id: "1W", label: "1W", longLabel: "Past week" },
  { id: "1M", label: "1M", longLabel: "Past month" },
  { id: "3M", label: "3M", longLabel: "Past 3 months" },
  { id: "YTD", label: "YTD", longLabel: "Year to date" },
  { id: "1Y", label: "1Y", longLabel: "Past year" },
  { id: "ALL", label: "ALL", longLabel: "All time" },
];

interface ValuationChartProps {
  data: PortfolioValuationPoint[];
  // The series is built in the user's base currency.
  currency: string;
}

// Five round, evenly spaced ticks covering [min, max]. Recharts starts ticks
// at the exact domain floor (449.44, 1,949.44, ...), so the domain is snapped
// to these instead.
function niceTicks(min: number, max: number, count = 5): number[] {
  const rough = (max - min || Math.abs(max) || 1) / (count - 1);
  const power = 10 ** Math.floor(Math.log10(rough));
  for (const factor of [1, 1.5, 2, 2.5, 3, 4, 5, 7.5, 10, 15, 20]) {
    const step = factor * power;
    const start = Math.floor(min / step) * step;
    if (start + step * (count - 1) >= max) {
      return Array.from({ length: count }, (_, i) => start + i * step);
    }
  }
  return [min, max];
}

function CustomTooltip({
  active,
  payload,
  label,
  currency,
}: {
  active?: boolean;
  payload?: Array<{ value: number; dataKey: string }>;
  label?: string;
  currency: string;
}) {
  if (!active || !payload || !payload.length) return null;

  const marketValue = payload.find((p) => p.dataKey === "totalMarketValue");
  const costBasis = payload.find((p) => p.dataKey === "totalCostBasis");

  return (
    <div className="rounded-lg border border-line-strong bg-raised px-4 py-3 shadow-xl">
      <p className="mb-2 text-[11px] font-medium text-fg-4">
        {label ? formatDate(label) : ""}
      </p>
      {marketValue && (
        <p className="flex items-center gap-2 text-[12px]">
          <span className="h-1.5 w-1.5 rounded-full bg-brand" />
          <span className="text-fg-4">Market Value</span>
          <span className="ml-auto font-medium tabular-nums text-fg-1">
            {formatMoney(marketValue.value, currency)}
          </span>
        </p>
      )}
      {costBasis && (
        <p className="mt-1 flex items-center gap-2 text-[12px]">
          <span className="h-1.5 w-1.5 rounded-full bg-cost" />
          <span className="text-fg-4">Cost Basis</span>
          <span className="ml-auto font-medium tabular-nums text-fg-3">
            {formatMoney(costBasis.value, currency)}
          </span>
        </p>
      )}
    </div>
  );
}

// Tells the header which day the tooltip is on. It asks the chart instead of
// listening to the mouse, so touch and the arrow keys count as well.
function ActiveDay({ onChange }: { onChange: (day: string | null) => void }) {
  const isActive = useIsTooltipActive();
  const label = useActiveTooltipLabel();
  const day = isActive && label !== undefined ? String(label) : null;
  useEffect(() => onChange(day), [day, onChange]);
  return null;
}

// Recharts ends the tooltip when the mouse leaves, but not when a finger is
// lifted, so that is passed on as a mouse leaving. It waits for the next frame
// because the last move is handled in one too.
function endTouch(event: React.TouchEvent<HTMLElement>) {
  const chart = event.currentTarget.querySelector(".recharts-wrapper");
  requestAnimationFrame(() =>
    chart?.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }))
  );
}

// The chart apart from the header, and memoized: a new render replaces the SVG
// under the pointer, and a touch ends with the element it started on.
const Plot = memo(function Plot({
  points,
  currency,
  onActiveDay,
}: {
  points: PortfolioValuationPoint[];
  currency: string;
  onActiveDay: (day: string | null) => void;
}) {
  const { yDomain, yTicks, baseValue, formatYAxis } = useMemo(() => {
    let minVal = Infinity;
    let maxVal = -Infinity;
    for (const p of points) {
      const lo = Math.min(p.totalMarketValue, p.totalCostBasis);
      const hi = Math.max(p.totalMarketValue, p.totalCostBasis);
      if (lo < minVal) minVal = lo;
      if (hi > maxVal) maxVal = hi;
    }
    const range = maxVal - minVal;
    const bottomPad = range > 0 ? range * 0.15 : maxVal * 0.05 || 1;
    const topPad = range > 0 ? range * 0.05 : maxVal * 0.02 || 1;
    const ticks = niceTicks(Math.max(0, minVal - bottomPad), maxVal + topPad);
    const floor = ticks[0];
    const ceiling = ticks[ticks.length - 1];
    return {
      yDomain: [floor, ceiling] as const,
      yTicks: ticks,
      baseValue: floor,
      formatYAxis: axisValueFormatter(floor, ceiling),
    };
  }, [points]);

  // A year or more of data puts ticks over a month apart, so "Apr '25" is
  // unambiguous; shorter ranges keep day labels.
  const yearScale = Date.parse(points[points.length - 1].date) - Date.parse(points[0].date) >= 365 * 86_400_000;

  return (
    <ResponsiveContainer width="100%" height={280}>
      <AreaChart
        data={points}
        margin={{ top: 8, right: 16, left: 8, bottom: 0 }}
      >
        <ActiveDay onChange={onActiveDay} />
        <defs>
          <linearGradient id="gradientMarket" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--brand)" stopOpacity={0.2} />
            <stop offset="100%" stopColor="var(--brand)" stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid
          strokeDasharray="3 3"
          vertical={false}
          stroke="var(--line-soft)"
        />
        <XAxis
          dataKey="date"
          tickFormatter={(value: string) => formatAxisDate(value, yearScale)}
          axisLine={false}
          tickLine={false}
          tick={{ fontSize: 11, fill: "var(--fg-4)" }}
          interval="preserveStartEnd"
          minTickGap={60}
        />
        <YAxis
          ticks={yTicks}
          tickFormatter={formatYAxis}
          axisLine={false}
          tickLine={false}
          tick={{ fontSize: 11, fill: "var(--fg-4)" }}
          width={52}
          domain={yDomain}
        />
        <Tooltip
          content={<CustomTooltip currency={currency} />}
          cursor={{
            stroke: "var(--line-strong)",
            strokeWidth: 1,
            strokeDasharray: "4 4",
          }}
        />
        <Area
          type="monotone"
          dataKey="totalCostBasis"
          stroke="var(--cost)"
          strokeWidth={1.5}
          fill="none"
          dot={false}
          activeDot={false}
          baseValue={baseValue}
          isAnimationActive={false}
        />
        <Area
          type="monotone"
          dataKey="totalMarketValue"
          stroke="var(--brand)"
          strokeWidth={2}
          fill="url(#gradientMarket)"
          dot={false}
          activeDot={{
            r: 4,
            fill: "var(--brand)",
            stroke: "var(--surface)",
            strokeWidth: 2,
          }}
          baseValue={baseValue}
          isAnimationActive={false}
        />
      </AreaChart>
    </ResponsiveContainer>
  );
});

export function ValuationChart({ data, currency }: ValuationChartProps) {
  const [period, setPeriod] = useState<PeriodId>("ALL");
  const [activeDay, setActiveDay] = useState<string | null>(null);

  const { points: sliced, opening } = useMemo(() => sliceByPeriod(data, period), [data, period]);
  const hasData = sliced.length > 1;

  const endPoint = sliced[sliced.length - 1];
  const pointedAt = activeDay === null ? undefined : sliced.find((p) => p.date === activeDay);
  const activePoint = pointedAt ?? endPoint;

  const activeValue = activePoint?.totalMarketValue ?? 0;
  const { amount: change, percent: changePct } = changeBetween(opening, activePoint);
  const isUp = change >= 0;
  const accentColor = isUp
    ? "text-gain"
    : "text-loss";

  const currentLabel = PERIODS.find((p) => p.id === period)?.longLabel ?? "";

  return (
    <div className="overflow-hidden surface-card">
      <div className="flex flex-col gap-3 border-b border-line-soft px-4 py-4 sm:flex-row sm:items-start sm:justify-between sm:px-6">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-fg-2">
            Portfolio Valuation
          </h2>
          <div className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className="text-xl font-semibold tracking-tight text-fg-1 tabular-nums">
              {formatMoney(activeValue, currency)}
            </span>
            <span className={`text-[12px] font-medium tabular-nums ${accentColor}`}>
              {formatMoney(change, currency, { signed: true })} ({formatPercent(changePct, { signed: true })})
            </span>
            {/* On its own line on a phone, so a longer text never moves the chart. */}
            <span className="basis-full text-[11px] text-fg-4 sm:basis-auto">
              {pointedAt ? formatDate(pointedAt.date) : currentLabel}
            </span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 sm:pt-1">
          <div className="flex items-center gap-1.5">
            <span className="h-1.5 w-6 rounded-full bg-brand" />
            <span className="text-[11px] text-fg-3">Market value</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="h-1.5 w-6 rounded-full bg-cost" />
            <span className="text-[11px] text-fg-3">Cost basis</span>
          </div>
        </div>
      </div>

      <div className="px-2 py-4" onTouchEnd={endTouch} onTouchCancel={endTouch}>
        {hasData ? (
          <Plot points={sliced} currency={currency} onActiveDay={setActiveDay} />
        ) : (
          <div className="flex h-70 items-center justify-center px-6 text-center">
            <p className="text-[12px] text-fg-4">
              Not enough data in this period to draw a chart.
            </p>
          </div>
        )}
      </div>

      <div className="flex items-center justify-between gap-1 border-t border-line-soft px-4 py-3">
        {PERIODS.map((p) => {
          const isActive = p.id === period;
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => setPeriod(p.id)}
              className={`flex-1 rounded-md py-1.5 text-[11px] font-semibold tracking-[0.04em] transition-colors ${
                isActive
                  ? `bg-layer-1 ${accentColor}`
                  : "text-fg-4 hover:bg-hover hover:text-fg-2"
              }`}
            >
              {p.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
