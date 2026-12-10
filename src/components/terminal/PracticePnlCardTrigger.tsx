import { lazy, Suspense, useRef, useState, type MouseEvent } from "react";
import { Image } from "lucide-react";
import { fmtUsd } from "@/lib/format";
import type { PnlCardData } from "@/lib/practice/pnl-card";
import { cn } from "@/lib/utils";

const CardDialog = lazy(() => import("./PracticePnlCard"));
type OpenCard = (e: MouseEvent<HTMLButtonElement>, snapshot: PnlCardData) => void;

/** One dialog per surface, even when the ledger contains thousands of fills. */
export function usePnlCard() {
  const [snapshot, setSnapshot] = useState<PnlCardData | null>(null);
  const source = useRef<HTMLButtonElement | null>(null);
  const open: OpenCard = (e, data) => {
    source.current = e.currentTarget;
    setSnapshot(data);
  };
  const close = () => {
    const trigger = source.current;
    setSnapshot(null);
    requestAnimationFrame(() => { if (trigger?.isConnected) trigger.focus({ preventScroll: true }); });
  };
  const dialog = snapshot && <Suspense fallback={<span role="status" className="sr-only">Opening P&L card…</span>}>
    <CardDialog data={snapshot} onClose={close} />
  </Suspense>;
  return { open, dialog };
}

export function PnlCardTrigger({ value, label, build, onOpen }: {
  value: number; label: string; build: () => PnlCardData; onOpen: OpenCard;
}) {
  const visible = fmtUsd(value);
  return <button type="button" aria-haspopup="dialog" aria-label={`Open P&L card: ${label}, ${visible}`}
    title="Open P&L card"
    onClick={e => onOpen(e, build())}
    className={cn("num -mx-1 inline-flex min-h-8 cursor-pointer items-center gap-1 rounded px-1 text-left underline-offset-4 hover:bg-surface-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring",
      value > 0 ? "text-up" : value < 0 ? "text-down" : "text-foreground")}>
    {visible}<Image aria-hidden="true" className="size-3 shrink-0 opacity-65" />
  </button>;
}
