import type { Candle } from "@/lib/feed/types";
import type { PracticeFill } from "@/lib/practice/ledger";

type Mark = { slot: number; price: number; side: "buy" | "sell" };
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
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.font = "bold 10px system-ui, sans-serif";
        for (const r of rows) {
          const x = chart.timeScale().timeToCoordinate(r.slot), y = series.priceToCoordinate(r.price);
          if (x == null || y == null || x < 0 || y < 0 || x > mediaSize.width || y > mediaSize.height) continue;
          ctx.beginPath();
          ctx.arc(x, y, 6.5, 0, 2 * Math.PI);
          ctx.fillStyle = r.side === "buy" ? up : down;
          ctx.fill();
          ctx.strokeStyle = "rgba(0,0,0,0.8)";
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.fillStyle = "#101316";
          ctx.fillText(r.side === "buy" ? "B" : "S", x, y);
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
