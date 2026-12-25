import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";

import { getPortfolioHoldings } from "@/app/actions/portfolio";
import { LoadError, UnavailableNotice } from "@/components/dashboard/data-notice";
import { HoldingsTable } from "@/components/dashboard/holdings-table";
import { PortfolioSummary } from "@/components/dashboard/portfolio-summary";

export const metadata: Metadata = { title: "Portfolio" };

export default async function PortfolioPage() {
  const session = await getServerSession(authOptions);
  if (!session || !session.user) {
    redirect("/login");
  }

  const { data } = await getPortfolioHoldings();

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-fg-1">
          Portfolio
        </h1>
        <p className="mt-1 text-[13px] text-fg-4">
          Current holdings and position breakdown.
        </p>
      </div>

      {data ? (
        <>
          <UnavailableNotice items={data.unavailable} />
          <PortfolioSummary
            totalMarketValue={data.totalMarketValue}
            totalCost={data.totalCostBasis}
            totalPnl={data.totalPnl}
            totalPnlPct={data.totalPnlPct}
            baseCurrency={data.baseCurrency}
            rate={data.fxRate}
          />
          <HoldingsTable holdings={data.holdings} />
        </>
      ) : (
        <LoadError />
      )}
    </div>
  );
}
