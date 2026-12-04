import type { Candle } from "@/lib/feed/types";
import { candleTone } from "./series";

/** Screen-only mark at the actual single price; never modifies OHLC or autoscale. */
export function flatPrice(c: Candle): number | null {
  return c.o === c.h && c.h === c.l && c.l === c.c ? c.c : null;
}

export function createDojiPrimitive(up: string, down: string) {
  let rows: Candle[] = [];
  let chart: any, series: any, requestUpdate: (() => void) | undefined;
  const renderer = {
    draw(target: any) {
      if (!chart || !series) return;
      target.useBitmapCoordinateSpace((scope: any) => {
        const { context: ctx, horizontalPixelRatio: hx, verticalPixelRatio: vy } = scope;
        const width = Math.max(1, Math.min(12, chart.timeScale().options().barSpacing * 0.7));
        let prev: Candle | null = null;
        for (const c of rows) {
          const price = flatPrice(c);
          const color = candleTone(c, prev) === "up" ? up : down;
          prev = c;
          if (price == null) continue;
          const x = chart.timeScale().timeToCoordinate(c.t), y = series.priceToCoordinate(price);
          if (x == null || y == null || x < 0 || x > scope.bitmapSize.width / hx) continue;
          ctx.fillStyle = color;
          ctx.fillRect(Math.round((x - width / 2) * hx), Math.round(y * vy) - Math.floor(vy), Math.max(1, Math.round(width * hx)), Math.max(1, Math.round(2 * vy)));
        }
      });
    },
  };
  return {
    attached(params: any) { chart = params.chart; series = params.series; requestUpdate = params.requestUpdate; },
    detached() { chart = undefined; series = undefined; requestUpdate = undefined; },
    paneViews: () => [{ zOrder: () => "normal" as const, renderer: () => renderer }],
    setRows(next: Candle[]) { rows = next; requestUpdate?.(); },
  };
}