import { formatMoney, formatPercent } from "@/lib/format";

interface PortfolioSummaryProps {
  totalMarketValue: number;
  totalCost: number;
  totalPnl: number;
  totalPnlPct: number;
  baseCurrency: string;
  // Rupiah for one dollar, or null when nothing had to be converted.
  rate: number | null;
}

export function PortfolioSummary({
  totalMarketValue,
  totalCost,
  totalPnl,
  totalPnlPct,
  baseCurrency,
  rate,
}: PortfolioSummaryProps) {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
      <div className="surface-card p-5">
        <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-fg-4">
          Total Market Value
        </span>
        <p className="mt-2 text-xl font-semibold tabular-nums text-fg-1">
          {formatMoney(totalMarketValue, baseCurrency)}
        </p>
        {rate !== null && (
          <p className="mt-1 text-[11px] text-fg-4">
            Converted at 1 USD = {formatMoney(rate, "IDR")}
          </p>
        )}
      </div>
      <div className="surface-card p-5">
        <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-fg-4">
          Total Cost Basis
        </span>
        <p className="mt-2 text-xl font-semibold tabular-nums text-fg-1">
          {formatMoney(totalCost, baseCurrency)}
        </p>
        {rate !== null && (
          <p className="mt-1 text-[11px] text-fg-4">
            Each trade at the rate of its own day
          </p>
        )}
      </div>
      <div className="surface-card p-5">
        <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-fg-4">
          Unrealized P&L
        </span>
        <div className="mt-2 flex items-baseline gap-2">
          <p className={`text-xl font-semibold tabular-nums ${totalPnl >= 0 ? "text-gain" : "text-loss"}`}>
            {formatMoney(totalPnl, baseCurrency, { signed: true })}
          </p>
          <span className={`text-sm font-medium ${totalPnl >= 0 ? "text-gain" : "text-loss"}`}>
            ({formatPercent(totalPnlPct, { signed: true })})
          </span>
        </div>
        {rate !== null && (
          <p className="mt-1 text-[11px] text-fg-4">
            Includes the change in USD/IDR
          </p>
        )}
      </div>
    </div>
  );
}
