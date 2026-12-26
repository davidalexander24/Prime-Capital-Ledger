import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";

import { LoadError, UnavailableNotice } from "@/components/dashboard/data-notice";
import { SummaryCards } from "@/components/dashboard/summary-cards";
import { ValuationChart } from "@/components/charts/valuation-chart";
import { TransactionTable } from "@/components/dashboard/transaction-table";
import { TopTraded } from "@/components/dashboard/top-traded";
import {
  getHistoricalValuations,
  getRecentTransactions,
  getHoldingsDailyChange,
} from "@/app/actions/dashboard";
import { getPortfolioHoldings } from "@/app/actions/portfolio";
import { formatDate } from "@/lib/format";
import { getRecordedSplits } from "@/lib/requestData";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const session = await getServerSession(authOptions);

  if (!session || !session.user) {
    redirect("/login");
  }

  const [valuationRes, transactionsRes, moversRes, portfolioRes, splits] = await Promise.all([
    getHistoricalValuations(),
    getRecentTransactions(),
    getHoldingsDailyChange(),
    getPortfolioHoldings(),
    getRecordedSplits(session.user.id),
  ]);
  const portfolio = portfolioRes.data;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between sm:gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-fg-1">
            Dashboard
          </h1>
          <p className="mt-1 text-[13px] text-fg-4">
            Welcome back, {session.user.name || "Investor"}. Overview of your portfolio performance.
          </p>
        </div>
        <span className="text-[11px] text-fg-5">
          Last updated: {formatDate(new Date(), "Asia/Jakarta")}
        </span>
      </div>

      {portfolio ? (
        <>
          <UnavailableNotice items={valuationRes.unavailable ?? portfolio.unavailable} />
          <SummaryCards
            data={{
              totalValue: portfolio.totalMarketValue,
              totalCostBasis: portfolio.totalCostBasis,
              unrealizedPnL: portfolio.totalPnl,
              realizedPnL: portfolio.realizedPnl,
              lifetimePnL: portfolio.lifetimePnl,
              lifetimeReturnPct: portfolio.lifetimeReturnPct,
              holdingsCount: portfolio.holdings.filter((h) => h.shares > 0).length,
              currency: portfolio.baseCurrency,
              exchangeRate: portfolio.fxRate,
            }}
          />
        </>
      ) : (
        <LoadError />
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-5">
        <div className="lg:col-span-3">
          <ValuationChart data={valuationRes.data ?? []} currency={portfolio?.baseCurrency ?? "IDR"} />
        </div>
        <div className="lg:col-span-2">
          <TopTraded data={moversRes.data ?? []} />
        </div>
      </div>

      <TransactionTable
        data={transactionsRes.data ?? []}
        splits={splits}
        title="Recent transactions"
        subtitle="Your latest buy and sell entries"
        viewAllHref="/dashboard/transactions"
      />
    </div>
  );
}