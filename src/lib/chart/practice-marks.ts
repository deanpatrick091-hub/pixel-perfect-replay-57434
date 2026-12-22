import type { IPrimitivePaneView } from "lightweight-charts";
import type { Candle } from "@/lib/feed/types";
import type { PracticeFill } from "@/lib/practice/ledger";

type Mark = { slot: number; price: number; high: number; side: "buy" | "sell" };
/** Show only matching market/timeframe candles. Missing slots are never filled or moved to another candle. */
export function practiceMarks(fills: PracticeFill[], candles: Candle[], marketId: string, seconds: number): Mark[] {
  if (!(seconds > 0)) return [];
  const bars = new Map(candles.map(c => [c.t, c]));
  return fills.slice(0, 80).flatMap(f => {
    const slot = Math.floor(f.time / (1000 * seconds)) * seconds;
    const candle = bars.get(slot);
    return f.marketId === marketId && f.priceSol != null && Number.isFinite(f.priceSol) && f.priceSol > 0
      && candle && Number.isFinite(candle.h) && candle.h > 0
      ? [{ slot, price: f.priceSol, high: candle.h, side: f.side }] : [];
  });
}

/** Display-only annotations: no data, interval, price scale or viewport mutations.
 * Each marker sits above the matching real candle's high, not at an invented candle or shifted time.
 */
export function createPracticePrimitive(up: string, down: string) {
  let rows: Mark[] = [];
  let chart: any, series: any, update: (() => void) | undefined;
  const renderer = {
    draw(target: any) {
      if (!chart || !series || !rows.length) return;
      target.useMediaCoordinateSpace(({ context: ctx, mediaSize }: any) => {
        ctx.save();
        // If several orders share one candle, keep both sides visible and show their counts.
        const bySlot = new Map<number, { high: number; buy: number; sell: number }>();
        for (const r of rows) {
          const group = bySlot.get(r.slot) ?? { high: r.high, buy: 0, sell: 0 };
          group[r.side]++;
          bySlot.set(r.slot, group);
        }
        for (const [slot, group] of bySlot) {
          const x = chart.timeScale().timeToCoordinate(slot), wick = series.priceToCoordinate(group.high);
          if (x == null || wick == null || x < 0 || wick < 0 || x > mediaSize.width || wick > mediaSize.height) continue;
          const sides = (["buy", "sell"] as const).filter(side => group[side] > 0);
          // Keep the badges within the visible pane when the candle is near its upper edge.
          const top = Math.max(9, wick - 12 - (sides.length - 1) * 18);
          sides.forEach((side, i) => {
            const label = (side === "buy" ? "B" : "S") + (group[side] > 1 ? `×${group[side]}` : "");
            const width = label.length === 1 ? 16 : 8 + label.length * 7;
            ctx.save();
            ctx.translate(x, top + i * 18);
            ctx.beginPath();
            if (typeof ctx.roundRect === "function") ctx.roundRect(-width / 2, -8, width, 16, 3);
            else ctx.rect(-width / 2, -8, width, 16);
            ctx.fillStyle = side === "buy" ? up : down;
            ctx.fill();
            ctx.strokeStyle = "#101316";
            ctx.lineWidth = 1.5;
            ctx.stroke();
            ctx.font = "bold 11px system-ui, sans-serif";
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillStyle = "#101316";
            ctx.fillText(label, 0, 0);
            ctx.restore();
          });
        }
        ctx.restore();
      });
    },
  };
  const pane = { zOrder: () => "top" as const, renderer: () => renderer } satisfies IPrimitivePaneView;
  return {
    attached(p: any) { chart = p.chart; series = p.series; update = p.requestUpdate; },
    detached() { chart = undefined; series = undefined; update = undefined; },
    paneViews: () => [pane],
    setRows(next: Mark[]) { rows = next; update?.(); },
  };
}
