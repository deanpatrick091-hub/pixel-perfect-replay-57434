import type { PracticeFill } from "@/lib/practice/ledger";
import { fmtPrice, fmtQty, fmtUsd } from "@/lib/format";
import { BONDFIRE_STICKER_PATH } from "@/lib/chart/practice-marks";

export function PracticeFillRail({ fills, initiallyOpen = false }: { fills: PracticeFill[]; initiallyOpen?: boolean }) {
  if (!fills.length) return null;
  const rows = fills.slice(0, 25).reverse();
  const a = rows[0]!.time, b = rows[rows.length - 1]!.time;
  const lo = Math.min(...rows.map(f => f.priceUsd)), hi = Math.max(...rows.map(f => f.priceUsd));
  return <details open={initiallyOpen || undefined} className="shrink-0 border-t border-border bg-surface px-2 py-1.5 text-xs">
    <summary className="cursor-pointer font-medium">My paper fills ({fills.length})</summary>
    <div className="scroll-thin max-h-40 overflow-auto">
      {<svg role="img" aria-label="Paper fills by execution time and US dollar price" viewBox="0 0 480 76" className="my-1 h-12 w-full overflow-visible">
        <title>Virtual trades only, not market candles</title>
        <path d="M 8 68 H 472" fill="none" stroke="currentColor" className="text-muted-foreground/50" />
        {rows.map(f => {
          const x = b === a ? 240 : 8 + 464 * (f.time - a) / (b - a);
          const y = hi === lo ? 37 : 8 + 54 * (hi - f.priceUsd) / (hi - lo);
          return <g key={f.id} transform={`translate(${x} ${y}) scale(0.7) translate(-10 -10)`}>
            <path d={BONDFIRE_STICKER_PATH} className={f.side === "buy" ? "fill-up" : "fill-down"} stroke="#101316" strokeWidth={2.5} strokeLinejoin="round" paintOrder="stroke" />
            <title>{f.side} at {new Date(f.time).toLocaleTimeString()} · {fmtPrice(f.priceUsd)}</title>
          </g>;
        })}
      </svg>}
      <p className="py-1 text-[10px] text-muted-foreground"><span className="text-up">Green = buy</span> · <span className="text-down">Red = sell</span>. Native chart stickers appear at the fill price when its candle is available. Showing the latest {rows.length} {rows.length === 1 ? "fill" : "fills"} here.</p>
      <ul className="divide-y divide-border/60">
        {[...rows].reverse().map(f => <li key={f.id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 py-1">
          <time dateTime={new Date(f.time).toISOString()} title={new Date(f.time).toLocaleString()} className="num text-muted-foreground">{new Date(f.time).toLocaleTimeString()}</time>
          <span className={f.side === "buy" ? "font-medium text-up" : "font-medium text-down"}>{f.side === "buy" ? "Buy" : "Sell"}</span>
          <span className="num">{fmtQty(f.qty)} @ {fmtPrice(f.priceUsd)}</span>
          {f.realizedUsd != null && <span className="ml-auto num">{fmtUsd(f.realizedUsd)} closed P&L</span>}
        </li>)}
      </ul>
    </div>
  </details>;
}
