import { memo, useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { cn } from "@/lib/utils";
import { fmtAge, fmtCompact, fmtPrice } from "@/lib/format";
import { currentDiscoverProgress } from "@/lib/feed/discovery-progress";
import type { PulseActivity } from "@/lib/feed/pulse";
import { marketUsd, type MarketSummary, type Reference } from "@/lib/feed/types";
import { CopyButton, FeedBadge, TokenAvatar } from "./bits";

function useFlash(v: number | null) {
  const prev = useRef(v);
  const [cls, setCls] = useState("");
  useEffect(() => {
    if (prev.current != null && v != null && v !== prev.current) {
      setCls(v > prev.current ? "flash-up" : "flash-down");
      const t = setTimeout(() => setCls(""), 900);
      prev.current = v;
      return () => clearTimeout(t);
    }
    prev.current = v;
    return undefined;
  }, [v]);
  return cls;
}

export const MarketRow = memo(function MarketRow({ m, reference, now, activity }: { m: MarketSummary; reference: Reference | null; now: number; activity?: PulseActivity | undefined }) {
  const u = marketUsd(m, reference);
  const price = activity?.priceUsd ?? u.priceUsd;
  const flash = useFlash(price);
  const s = activity;
  const progress=currentDiscoverProgress(m,now);
  return (
    <Link
      to="/m/$marketId"
      params={{ marketId: m.id }}
      preload="intent"
      className={cn("row-in group flex gap-2 border-b border-border/60 px-2 py-2 hover:bg-surface-2", flash)}
    >
      <TokenAvatar m={m} size={36} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate font-semibold">{m.symbol ?? activity?.symbol ?? "—"}</span>
          <span className="truncate text-xs text-muted-foreground">{m.name ?? activity?.name}</span>
          <CopyButton value={m.mint} label="mint address" />
          <span className="ml-auto num text-xs text-muted-foreground">{fmtAge(m.launchedAt, now)}</span>
        </div>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-muted-foreground">
          <span className="text-foreground/70">{m.venue}</span>
          <span>MC <b className="num font-medium text-foreground">{fmtCompact(u.mcapUsd)}</b></span>
          <span>V <b className="num font-medium text-foreground">{fmtCompact(u.volUsd("5m"))}</b></span>
          <span>L <b className="num font-medium text-foreground">{fmtCompact(u.liquidityUsd)}</b></span>
          <span className="num" title="Buys / sells in the last 5 minutes"><span className="text-up">{s?.buys ?? "—"}</span>/<span className="text-down">{s?.sells ?? "—"}</span><span className="ml-1">5m</span></span>
          <span className="num">{fmtPrice(price)}</span>
          <FeedBadge m={m} />
        </div>
        {progress != null && (
          <div className="mt-1 flex items-center gap-1.5">
            <div className="h-1 flex-1 overflow-hidden rounded-full bg-surface-2">
              <div className="h-full bg-primary" style={{ width: `${(progress * 100).toFixed(1)}%` }} />
            </div>
            <span className="num text-[10px] text-muted-foreground">{(progress * 100).toFixed(0)}%</span>
          </div>
        )}
        {progress==null && m.kind==="curve" && m.status==="active" && m.curveProgress!=null && <p className="mt-1 text-[10px] text-muted-foreground">Curve progress not current</p>}
      </div>
    </Link>
  );
});
