"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  ArrowRight,
  Pencil,
  Trash2,
  Loader2,
  AlertTriangle,
  ReceiptText,
  XCircle,
} from "lucide-react";
import type { RecordedSplit, TransactionRecord } from "@/lib/types";
import {
  LogTransactionDialog,
  type EditTransactionData,
} from "./log-transaction-dialog";
import { removeTransaction } from "@/app/actions/logTransaction";
import { StockLogo } from "@/components/ui/stock-logo";
import { AppDialog, AppDialogBody, AppDialogClose, AppDialogFooter } from "@/components/app/app-dialog";
import { RowMenu, RowMenuItem } from "@/components/app/row-menu";
import { appButton, notice, rowMenuReveal } from "@/components/app/styles";
import { TypeBadge } from "@/components/app/type-badge";
import { formatDate, formatMoney, formatQuantity } from "@/lib/format";
import { cn } from "@/lib/utils";

interface TransactionTableProps {
  data: TransactionRecord[];
  splits: RecordedSplit[];
  title?: string;
  subtitle?: string;
  // Dashboard preview: link to the full ledger instead of an entry count.
  viewAllHref?: string;
  // Shown under the empty-state message, e.g. a "Log transaction" button.
  emptyAction?: React.ReactNode;
}

function toEditData(tx: TransactionRecord): EditTransactionData {
  return {
    id: tx.id,
    ticker: tx.ticker,
    companyName: tx.assetName,
    type: tx.type as "BUY" | "SELL",
    ...tx.asTraded,
    totalFees: tx.totalFees,
    executedAt: tx.executedAt,
  };
}

const headCell = "h-10 text-[11px] font-semibold uppercase tracking-[0.08em] text-fg-4";

function RowActions({
  tx,
  className,
  onEdit,
  onRemove,
}: {
  tx: TransactionRecord;
  className?: string;
  onEdit: (trigger: HTMLElement | null) => void;
  onRemove: (trigger: HTMLElement | null) => void;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const label = `Actions for ${tx.type.toLowerCase()} of ${tx.ticker.replace(".JK", "")} on ${formatDate(tx.executedAt)}`;
  return (
    <RowMenu ref={triggerRef} label={label} className={className}>
      <RowMenuItem icon={<Pencil />} onSelect={() => onEdit(triggerRef.current)}>
        Edit
      </RowMenuItem>
      <RowMenuItem icon={<Trash2 />} tone="danger" onSelect={() => onRemove(triggerRef.current)}>
        Remove
      </RowMenuItem>
    </RowMenu>
  );
}

export function TransactionTable({
  data,
  splits,
  title = "Transaction history",
  subtitle = "Buy and sell ledger entries",
  viewAllHref,
  emptyAction,
}: TransactionTableProps) {
  const router = useRouter();
  const [editTarget, setEditTarget] = useState<EditTransactionData | null>(null);
  const [removeTarget, setRemoveTarget] = useState<TransactionRecord | null>(null);
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  // The row menu that opened the edit or remove dialog gets focus back on close.
  const returnFocusRef = useRef<HTMLElement | null>(null);

  function handleEdit(tx: TransactionRecord, trigger: HTMLElement | null) {
    returnFocusRef.current = trigger;
    setEditTarget(toEditData(tx));
  }

  function handleRemove(tx: TransactionRecord, trigger: HTMLElement | null) {
    returnFocusRef.current = trigger;
    setRemoveError(null);
    setRemoveTarget(tx);
  }

  async function confirmRemove() {
    if (!removeTarget) return;
    setRemoving(true);
    setRemoveError(null);
    try {
      const res = await removeTransaction(removeTarget.id);
      router.refresh();
      if (res.success) {
        setRemoveTarget(null);
      } else {
        setRemoveError(res.message);
      }
    } catch {
      setRemoveError("Something went wrong. Please try again.");
    } finally {
      setRemoving(false);
    }
  }

  return (
    <div className="overflow-hidden surface-card">
      <div className="flex items-center justify-between gap-3 border-b border-line-soft px-4 py-4 sm:px-6">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-fg-1">{title}</h2>
          <p className="mt-0.5 text-[12px] text-fg-4">{subtitle}</p>
        </div>
        {viewAllHref ? (
          <Link
            href={viewAllHref}
            className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[12px] font-medium text-brand transition-colors hover:bg-brand-wash hover:text-brand-hover"
          >
            View all
            <ArrowRight className="size-3.5" />
          </Link>
        ) : (
          <span className="shrink-0 rounded-md bg-layer-1 px-2.5 py-1 text-[11px] font-semibold tabular-nums text-fg-3">
            {data.length} {data.length === 1 ? "entry" : "entries"}
          </span>
        )}
      </div>

      {data.length === 0 ? (
        <div className="flex flex-col items-center gap-3 px-6 py-12 text-center">
          <div className="flex size-10 items-center justify-center rounded-lg bg-layer-1 text-fg-4">
            <ReceiptText className="size-5" strokeWidth={1.75} />
          </div>
          <div>
            <p className="text-[13px] font-medium text-fg-2">No transactions yet</p>
            <p className="mt-1 text-[12px] text-fg-4">Import a broker statement or log a trade to start the ledger.</p>
          </div>
          {emptyAction}
        </div>
      ) : (
        <>
          {/* Mobile card list, below md */}
          <ul className="divide-y divide-line-soft md:hidden">
            {data.map((tx) => (
              <li key={tx.id} className="flex flex-col gap-2 px-4 py-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <StockLogo ticker={tx.ticker} size={22} />
                    <div className="flex min-w-0 flex-col">
                      <span className="truncate text-[13px] font-semibold text-fg-1">
                        {tx.ticker.replace(".JK", "")}
                      </span>
                      <span className="truncate text-[11px] text-fg-4">{tx.assetName}</span>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <TypeBadge type={tx.type} />
                    <RowActions
                      tx={tx}
                      onEdit={(trigger) => handleEdit(tx, trigger)}
                      onRemove={(trigger) => handleRemove(tx, trigger)}
                    />
                  </div>
                </div>
                <div className="flex items-end justify-between gap-3 pl-8.5">
                  <div className="flex flex-col">
                    <span className="text-[11px] text-fg-4">{formatDate(tx.executedAt)}</span>
                    <span className="text-[12px] tabular-nums text-fg-3">
                      {formatQuantity(tx.quantity)} × {formatMoney(tx.pricePerShare, tx.currency)}
                    </span>
                  </div>
                  <span className="shrink-0 text-[13px] font-semibold tabular-nums text-fg-1">
                    {formatMoney(tx.netValue, tx.currency)}
                  </span>
                </div>
              </li>
            ))}
          </ul>

          {/* Desktop table, md and up */}
          <div className="hidden md:block">
            <Table>
              <TableHeader>
                <TableRow className="border-b border-line-soft hover:bg-transparent">
                  <TableHead className={cn(headCell, "pl-6")}>Date</TableHead>
                  <TableHead className={headCell}>Asset</TableHead>
                  <TableHead className={headCell}>Type</TableHead>
                  <TableHead className={cn(headCell, "text-right")}>Shares</TableHead>
                  <TableHead className={cn(headCell, "text-right")}>Price</TableHead>
                  <TableHead className={cn(headCell, "text-right")}>Net value</TableHead>
                  <TableHead className="h-10 w-12 pr-6" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.map((tx) => (
                  <TableRow key={tx.id} className="group border-b border-line-soft transition-colors hover:bg-hover">
                    <TableCell className="pl-6 text-[12px] font-medium text-fg-2">{formatDate(tx.executedAt)}</TableCell>
                    <TableCell>
                      <div className="flex items-center gap-3">
                        <StockLogo ticker={tx.ticker} size={24} />
                        <div className="flex flex-col">
                          <span className="text-[13px] font-semibold text-fg-1">{tx.ticker.replace(".JK", "")}</span>
                          <span className="text-[11px] text-fg-4">{tx.assetName}</span>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell>
                      <TypeBadge type={tx.type} />
                    </TableCell>
                    <TableCell className="text-right text-[12px] font-medium tabular-nums text-fg-2">
                      {formatQuantity(tx.quantity)}
                    </TableCell>
                    <TableCell className="text-right text-[12px] font-medium tabular-nums text-fg-2">
                      {formatMoney(tx.pricePerShare, tx.currency)}
                    </TableCell>
                    <TableCell className="text-right text-[13px] font-semibold tabular-nums text-fg-1">
                      {formatMoney(tx.netValue, tx.currency)}
                    </TableCell>
                    <TableCell className="pr-6 text-right">
                      <RowActions
                        tx={tx}
                        className={cn("ml-auto", rowMenuReveal)}
                        onEdit={(trigger) => handleEdit(tx, trigger)}
                        onRemove={(trigger) => handleRemove(tx, trigger)}
                      />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </>
      )}

      <LogTransactionDialog
        open={!!editTarget}
        onOpenChange={(o) => {
          if (!o) setEditTarget(null);
        }}
        editData={editTarget}
        splits={splits}
        returnFocusRef={returnFocusRef}
      />

      <AppDialog
        size="sm"
        open={!!removeTarget}
        onOpenChange={(o) => {
          if (!o) {
            setRemoveTarget(null);
            setRemoveError(null);
          }
        }}
        locked={removing}
        returnFocusRef={returnFocusRef}
        icon={
          <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-loss-wash text-loss">
            <AlertTriangle className="size-4" />
          </div>
        }
        title="Remove transaction?"
        description={
          removeTarget ? (
            <>
              The <span className="font-semibold text-fg-2">{removeTarget.type}</span> of{" "}
              <span className="font-semibold text-fg-2">
                {formatQuantity(removeTarget.quantity)} × {removeTarget.ticker.replace(".JK", "")}
              </span>{" "}
              on {formatDate(removeTarget.executedAt)} no longer counts in any number. The ledger keeps it, and you find
              it under Changes on the Transactions page.
            </>
          ) : null
        }
      >
        {removeError && (
          <AppDialogBody>
            <div role="alert" className={notice({ tone: "error" })}>
              <XCircle className="size-3.5 shrink-0" />
              {removeError}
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
    </div>
  );
}
