import { describe, expect, it } from "vitest";
import { createDojiPrimitive, flatPrice } from "./doji";
import type { Candle } from "@/lib/feed/types";

const flat: Candle = { t: 1700000000, o: 0.00000002, h: 0.00000002, l: 0.00000002, c: 0.00000002, v: 1, buys: 0, sells: 1 };
describe("single-price marks", () => {
  it("marks only an exactly flat candle without changing its OHLC or volume", () => {
    const original = structuredClone(flat);
    expect(flatPrice(flat)).toBe(0.00000002);
    expect(flatPrice({ ...flat, h: 0.00000003 })).toBeNull();
    const draws: unknown[][] = [];
    const primitive = createDojiPrimitive("up", "down");
    primitive.attached({ chart: { timeScale: () => ({ options: () => ({ barSpacing: 16 }), timeToCoordinate: () => 40 }) }, series: { priceToCoordinate: (p: number) => { expect(p).toBe(flat.c); return 70; } }, requestUpdate: () => {} });
    primitive.setRows([flat]);
    const ctx = { fillStyle: "", fillRect: (...args: number[]) => draws.push(args) };
    primitive.paneViews()[0]?.renderer().draw({ useBitmapCoordinateSpace: (draw: (scope: unknown) => void) => draw({ context: ctx, horizontalPixelRatio: 1, verticalPixelRatio: 1, bitmapSize: { width: 200 } }) });
    expect(draws).toEqual([[34, 69, 11, 2]]);
    expect(ctx.fillStyle).toBe("down");
    expect(flat).toEqual(original);
  });
});