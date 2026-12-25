"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Scissors, XCircle } from "lucide-react";
import { applyStockSplit } from "@/app/actions/portfolio";
import { AppDialog, AppDialogBody, AppDialogClose, AppDialogFooter } from "@/components/app/app-dialog";
import { RowMenu, RowMenuItem } from "@/components/app/row-menu";
import { appButton, fieldInput, fieldLabel, notice } from "@/components/app/styles";
import { FIRST_TRADE_DAY, todayInJakarta } from "@/lib/dates";
import { formatQuantity } from "@/lib/format";
import { cn } from "@/lib/utils";

function SplitDialog({
  formId,
  ticker,
  open,
  onOpenChange,
  returnFocusRef,
}: {
  // The split takes this id, so sending the form twice records it once.
  formId: string;
  ticker: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  returnFocusRef: React.RefObject<HTMLElement | null>;
}) {
  const router = useRouter();
  const [newShares, setNewShares] = useState("");
  const [oldShares, setOldShares] = useState("");
  const [date, setDate] = useState("");
  const name = ticker.replace(".JK", "");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ratio = { newShares: parseFloat(newShares), oldShares: parseFloat(oldShares) };
  const isSplit = ratio.newShares > 0 && ratio.oldShares > 0 && ratio.newShares !== ratio.oldShares;
  const canRecord = isSplit && !!date && !loading;

  async function handleSplit() {
    if (!canRecord) return;
    setLoading(true);
    setError(null);
    try {
      const res = await applyStockSplit({ ticker, ...ratio, effectiveDate: date }, formId);
      router.refresh();
      if (res.success) {
        onOpenChange(false);
      } else {
        setError(res.message);
      }
    } catch {
      setError("Something went wrong. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <AppDialog
      size="sm"
      open={open}
      onOpenChange={onOpenChange}
      locked={loading}
      returnFocusRef={returnFocusRef}
      title="Record stock split"
      description={`Counts for every ${name} trade before its date, also one you add later. The trades themselves stay as they were entered.`}
    >
      <AppDialogBody className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <div className="grid grid-cols-2 gap-3">
            {[
              { id: "split-new", label: "New shares", value: newShares, set: setNewShares, placeholder: "2" },
              { id: "split-old", label: "For old shares", value: oldShares, set: setOldShares, placeholder: "1" },
            ].map(({ id, label, value, set, placeholder }) => (
              <div key={id} className="flex flex-col gap-1.5">
                <label htmlFor={id} className={fieldLabel}>
                  {label}
                </label>
                <input
                  id={id}
                  type="number"
                  inputMode="decimal"
                  step="any"
                  min="0"
                  value={value}
                  onChange={(e) => set(e.target.value)}
                  placeholder={placeholder}
                  className={fieldInput}
                />
              </div>
            ))}
          </div>
          <p className="text-[12px] text-fg-4">
            {isSplit
              ? `100 ${name} shares from before the split count as ${formatQuantity((100 * ratio.newShares) / ratio.oldShares)}.`
              : "2 and 1 for a 2-for-1 split, 1 and 10 for a 1-for-10 reverse split."}
          </p>
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="split-date" className={fieldLabel}>
            Effective date
          </label>
          <input
            id="split-date"
            type="date"
            value={date}
            min={FIRST_TRADE_DAY}
            max={todayInJakarta()}
            onChange={(e) => setDate(e.target.value)}
            className={cn(fieldInput, "[color-scheme:dark]")}
          />
          <p className="text-[12px] text-fg-4">The first day at the new price. Trades of that day are not changed by the split.</p>
        </div>
        <p className="text-[12px] text-fg-4">
          A split you applied in an older version of the app is already in your trades. Recording it again would count it twice.
        </p>

        {error && (
          <div role="alert" className={notice({ tone: "error" })}>
            <XCircle className="size-3.5 shrink-0" />
            {error}
          </div>
        )}
      </AppDialogBody>

      <AppDialogFooter>
        <AppDialogClose disabled={loading} className={appButton({ tone: "secondary" })}>
          Cancel
        </AppDialogClose>
        <button type="button" onClick={handleSplit} disabled={!canRecord} className={appButton({ tone: "primary" })}>
          {loading ? <Loader2 className="animate-spin" /> : <Scissors />}
          {loading ? "Recording..." : "Record split"}
        </button>
      </AppDialogFooter>
    </AppDialog>
  );
}

// Row menu for a holding. Splits are rare, so the action lives here instead
// of a chip on every row.
export function HoldingActions({ ticker, className }: { ticker: string; className?: string }) {
  const [splitOpen, setSplitOpen] = useState(false);
  // A new id on each open, which also remounts the dialog and clears the last
  // attempt's values.
  const [formId, setFormId] = useState("");
  const triggerRef = useRef<HTMLButtonElement>(null);

  return (
    <>
      <RowMenu ref={triggerRef} label={`Actions for ${ticker.replace(".JK", "")}`} className={className}>
        <RowMenuItem
          icon={<Scissors />}
          onSelect={() => {
            setFormId(crypto.randomUUID());
            setSplitOpen(true);
          }}
        >
          Record stock split
        </RowMenuItem>
      </RowMenu>
      <SplitDialog
        key={formId}
        formId={formId}
        ticker={ticker}
        open={splitOpen}
        onOpenChange={setSplitOpen}
        returnFocusRef={triggerRef}
      />
    </>
  );
}
