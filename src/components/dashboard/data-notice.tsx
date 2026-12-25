import { TriangleAlert } from "lucide-react";
import { notice } from "@/components/app/styles";

// Said out loud, because the page would otherwise look right with numbers that
// are not.
export function UnavailableNotice({ items }: { items: string[] }) {
  if (items.length === 0) return null;
  const names = items.map((item) => item.replace(".JK", "")).join(", ");
  return (
    <p role="status" className={notice({ tone: "warning" })}>
      <TriangleAlert className="size-3.5 shrink-0" strokeWidth={1.75} />
      Yahoo Finance has no prices for {names} right now, so numbers that depend on them may be off.
    </p>
  );
}

export function LoadError() {
  return (
    <p role="alert" className={notice({ tone: "error" })}>
      <TriangleAlert className="size-3.5 shrink-0" strokeWidth={1.75} />
      Your numbers could not be loaded. Reload the page to try again.
    </p>
  );
}
