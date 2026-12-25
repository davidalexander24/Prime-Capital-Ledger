"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, FilePen, Loader2, Scissors, Trash2, Undo2, XCircle } from "lucide-react";
import { removeStockSplit } from "@/app/actions/portfolio";
import { AppDialog, AppDialogBody, AppDialogClose, AppDialogFooter } from "@/components/app/app-dialog";
import { appButton, notice } from "@/components/app/styles";
import { formatDate, formatDateTime, formatExactMoney, formatExactQuantity, formatSplit } from "@/lib/format";
import type { LedgerChange, SplitDetails, TradeDetails } from "@/lib/types";
import { cn } from "@/lib/utils";

const FIRST_SHOWN = 10;

const KINDS = {
  edited: { label: "Edited", icon: FilePen },
  removed: { label: "Removed", icon: Trash2 },
  "split recorded": { label: "Split recorded", icon: Scissors },
  "split removed": { label: "Split removed", icon: Undo2 },
};

const shortTicker = (ticker: string) => ticker.replace(".JK", "");

// A trade in one line, with the parts that differ from the other version in white.
function Version({ trade, other }: { trade: TradeDetails; other?: TradeDetails }) {
  const part = (keys: (keyof TradeDetails)[], text: string) => (
    <span className={cn(other && keys.some((key) => trade[key] !== other[key]) && "font-semibold text-fg-1")}>{text}</span>
  );
  return (
    <>
      {part(["type"], trade.type)} {part(["quantity"], formatExactQuantity(trade.quantity))}{" "}
      {part(["ticker"], shortTicker(trade.ticker))} at {part(["pricePerShare"], formatExactMoney(trade.pricePerShare, trade.currency))}
      {(trade.fee !== 0 || (other && other.fee !== 0)) && <>, fee {part(["fee"], formatExactMoney(trade.fee, trade.currency))}</>}
      {", "}
      {part(["date"], formatDate(trade.date))}
    </>
  );
}

function Details({ change }: { change: LedgerChange }) {
  if (change.kind === "edited") {
    const { before, after } = change;
    return (
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
        <dt className="text-fg-4">Before</dt>
        <dd>
          <Version trade={before} other={after} />
        </dd>
        <dt className="text-fg-4">After</dt>
        <dd>
          <Version trade={after} other={before} />
        </dd>
      </dl>
    );
  }
  if (change.kind === "removed") return <Version trade={change.before} />;
  const { split } = change;
  return `${shortTicker(split.ticker)} ${formatSplit(split)}, ${formatDate(split.effectiveDate)}`;
}

// What the ledger said before. Nothing in it is ever overwritten, so every earlier version is still there.
export function ChangesCard({ changes }: { changes: LedgerChange[] }) {
  const router = useRouter();
  const [showAll, setShowAll] = useState(false);
  const [target, setTarget] = useState<SplitDetails | null>(null);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const shown = showAll ? changes : changes.slice(0, FIRST_SHOWN);

  function close() {
    setTarget(null);
    setError(null);
  }

  async function confirmRemove() {
    if (!target) return;
    setRemoving(true);
    setError(null);
    try {
      const res = await removeStockSplit(target.id);
      router.refresh();
      if (res.success) close();
      else setError(res.message);
    } catch {
      setError("Something went wrong. Please try again.");
    } finally {
      setRemoving(false);
    }
  }

  return (
    <section className="overflow-hidden surface-card">
      <div className="flex items-center justify-between gap-3 border-b border-line-soft px-4 py-4 sm:px-6">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-fg-1">Changes</h2>
          <p className="mt-0.5 text-[12px] text-fg-4">
            Edits, removals and stock splits, newest first. Trades are shown as they were entered, before any split.
          </p>
        </div>
        <span className="shrink-0 rounded-md bg-layer-1 px-2.5 py-1 text-[11px] font-semibold tabular-nums text-fg-3">
          {changes.length} {changes.length === 1 ? "change" : "changes"}
        </span>
      </div>

      {changes.length === 0 ? (
        <p className="px-6 py-10 text-center text-[13px] text-fg-4">
          No changes yet. From now on, every edit, removal and split is listed here.
        </p>
      ) : (
        <ul className="divide-y divide-line-soft">
          {shown.map((change) => {
            const { label, icon: Icon } = KINDS[change.kind];
            return (
              <li key={change.id} className="flex flex-col gap-1 px-4 py-3 sm:px-6">
                <div className="flex items-center gap-2.5">
                  <Icon className="size-3.5 shrink-0 text-fg-4" strokeWidth={1.75} />
                  <span className="text-[13px] font-medium text-fg-2">{label}</span>
                  <span className="ml-auto shrink-0 text-[12px] tabular-nums text-fg-4">
                    {formatDateTime(change.changedAt, "Asia/Jakarta")}
                  </span>
                </div>
                <div className="flex items-end justify-between gap-3 pl-6 text-[12px] tabular-nums text-fg-3">
                  <div className="min-w-0">
                    <Details change={change} />
                  </div>
                  {change.kind === "split recorded" && change.split.counts && (
                    <button
                      type="button"
                      aria-label={`Remove the ${formatSplit(change.split)} split of ${shortTicker(change.split.ticker)}`}
                      onClick={(event) => {
                        returnFocusRef.current = event.currentTarget;
                        setTarget(change.split);
                      }}
                      className={cn(appButton({ tone: "ghost", size: "sm" }), "-my-1.5 -mr-3")}
                    >
                      Remove
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {shown.length < changes.length && (
        <div className="border-t border-line-soft p-2 text-center">
          <button type="button" onClick={() => setShowAll(true)} className={appButton({ tone: "ghost", size: "sm" })}>
            Show all {changes.length}
          </button>
        </div>
      )}

      <AppDialog
        size="sm"
        open={!!target}
        onOpenChange={(open) => {
          if (!open) close();
        }}
        locked={removing}
        returnFocusRef={returnFocusRef}
        icon={
          <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-loss-wash text-loss">
            <AlertTriangle className="size-4" />
          </div>
        }
        title="Remove stock split?"
        description={
          target ? (
            <>
              The{" "}
              <span className="font-semibold text-fg-2">
                {formatSplit(target)} split of {shortTicker(target.ticker)}
              </span>{" "}
              on {formatDate(target.effectiveDate)} no longer counts, and the trades before it go back to the shares they
              were entered in. The ledger keeps it under Changes.
            </>
          ) : null
        }
      >
        {error && (
          <AppDialogBody>
            <div role="alert" className={notice({ tone: "error" })}>
              <XCircle className="size-3.5 shrink-0" />
              {error}
            </div>
          </AppDialogBody>
        )}
        <AppDialogFooter>
          <AppDialogClose disabled={removing} className={appButton({ tone: "secondary" })}>
            Cancel
          </AppDialogClose>
          <button type="button" onClick={confirmRemove} disabled={removing} className={appButton({ tone: "sell" })}>
            {removing ? <Loader2 className="animate-spin" /> : <Trash2 />}
            Remove
          </button>
        </AppDialogFooter>
      </AppDialog>
    </section>
  );
}
