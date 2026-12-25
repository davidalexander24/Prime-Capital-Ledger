import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";

import { AnalyticsCharts } from "@/components/dashboard/analytics-charts";
import { LoadError, UnavailableNotice } from "@/components/dashboard/data-notice";
import { getAnalyticsData } from "@/app/actions/analytics";

export const metadata: Metadata = { title: "Analytics" };

export const dynamic = "force-dynamic";

export default async function AnalyticsPage() {
  const session = await getServerSession(authOptions);
  
  if (!session || !session.user) {
    redirect("/login");
  }

  const { data } = await getAnalyticsData();

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-fg-1">Analytics</h1>
        <p className="mt-1 text-[13px] text-fg-4">Performance metrics and portfolio analytics.</p>
      </div>

      {data ? (
        <>
          <UnavailableNotice items={data.unavailable} />
          <AnalyticsCharts
            monthlyReturns={data.monthlyReturns}
            sectorAllocation={data.sectorAllocation}
            metrics={data.metrics}
          />
        </>
      ) : (
        <LoadError />
      )}
    </div>
  );
}