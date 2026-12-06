import type { Candle } from "@/lib/feed/types";
import type { PracticeFill } from "@/lib/practice/ledger";

type Mark = { slot: number; price: number; side: "buy" | "sell" };
/** The transparent rounded-B silhouette of public/favicon.ico, in a 20px box. */
export const BONDFIRE_STICKER_PATH = "M0 20V6C0 2.69 2.69 0 6 0s6 2.69 6 6v2h2c3.31 0 6 2.69 6 6s-2.69 6-6 6Z";
/** Show only matching market/timeframe candles. Missing slots are never filled or moved to another candle. */
export function practiceMarks(fills: PracticeFill[], candles: Candle[], marketId: string, seconds: number): Mark[] {
  if (!(seconds > 0)) return [];
  const bars = new Set(candles.map(c => c.t));
  return fills.slice(0, 80).flatMap(f => {
    const slot = Math.floor(f.time / (1000 * seconds)) * seconds;
    return f.marketId === marketId && f.priceSol != null && Number.isFinite(f.priceSol) && f.priceSol > 0 && bars.has(slot)
      ? [{ slot, price: f.priceSol, side: f.side }] : [];
  });
}

/** Display-only annotations: no data, interval, price scale or viewport mutations. */
export function createPracticePrimitive(up: string, down: string) {
  let rows: Mark[] = [];
  let chart: any, series: any, update: (() => void) | undefined;
  const renderer = {
    draw(target: any) {
      if (!chart || !series || !rows.length) return;
      target.useMediaCoordinateSpace(({ context: ctx, mediaSize }: any) => {
        ctx.save();
        const logo = new Path2D(BONDFIRE_STICKER_PATH);
        // The newest fill stays visible when a pair of fills shares the same price and slot.
        for (let i = rows.length - 1; i >= 0; i--) {
          const r = rows[i]!;
          const x = chart.timeScale().timeToCoordinate(r.slot), y = series.priceToCoordinate(r.price);
          if (x == null || y == null || x < 0 || y < 0 || x > mediaSize.width || y > mediaSize.height) continue;
          ctx.save();
          ctx.translate(x, y);
          ctx.scale(0.8, 0.8);
          ctx.translate(-10, -10);
          ctx.lineJoin = "round";
          ctx.strokeStyle = "#101316";
          ctx.lineWidth = 2.5;
          ctx.stroke(logo);
          ctx.fillStyle = r.side === "buy" ? up : down;
          ctx.fill(logo);
          ctx.restore();
        }
        ctx.restore();
      });
    },
  };
  return {
    attached(p: any) { chart = p.chart; series = p.series; update = p.requestUpdate; },
    detached() { chart = undefined; series = undefined; update = undefined; },
    paneViews: () => [{ zOrder: "top" as const, renderer: () => renderer }],
    setRows(next: Mark[]) { rows = next; update?.(); },
  };
}
