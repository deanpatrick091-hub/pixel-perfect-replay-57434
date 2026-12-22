import { describe, expect, it, vi } from "vitest";
import type { PracticeFill } from "@/lib/practice/ledger";
import { createPracticePrimitive, practiceMarks } from "./practice-marks";

const fill = (side: "buy" | "sell", time: number, priceSol: number | null, marketId = "market"): PracticeFill => ({
  id: `${side}-${time}`, marketId, mint: "mint", symbol: "B", side, time, quoteTime: time,
  priceUsd: 3, priceSol, qty: 10, notionalUsd: 30, feeUsd: 0, realizedUsd: null,
});
const candle = (t: number) => ({ t, o: 1, h: 2, l: 1, c: 2, v: 1, buys: 1, sells: 0 });

describe("Bondfire chart stickers", () => {
  it("keeps the original fill price in the matching candle interval only", () => {
    expect(practiceMarks([
      fill("buy", 60_900, 1.75), fill("sell", 78_100, 1.6), fill("buy", 135_000, 1.2),
      fill("sell", 60_500, 1.8, "different-market"), fill("sell", 60_300, null),
    ], [candle(60), candle(180)], "market", 60)).toEqual([
      { slot: 60, price: 1.75, high: 2, side: "buy" }, { slot: 60, price: 1.6, high: 2, side: "sell" },
    ]);
    expect(practiceMarks([fill("buy", 61_999, 1.75)], [candle(61)], "market", 1)).toEqual([
      { slot: 61, price: 1.75, high: 2, side: "buy" },
    ]);
    expect(practiceMarks([fill("buy", 62_001, 1.75)], [candle(61), candle(63)], "market", 1)).toEqual([]);
  });

  it("anchors green B and red S badges above the true candle high and groups same-side fills", () => {
    const update = vi.fn();
    const scale = { timeToCoordinate: vi.fn((t: number) => t * 2) };
    const series = { priceToCoordinate: vi.fn((p: number) => 100 - p * 10) };
    const sticker = createPracticePrimitive("#00c500", "#d30000");
    const colors: string[] = [];
    const ctx = {
      fillStyle: "", fill() { colors.push(this.fillStyle); }, translate: vi.fn(),
      beginPath: vi.fn(), roundRect: vi.fn(), fillText: vi.fn(),
      stroke: vi.fn(), save: vi.fn(), restore: vi.fn(),
    };
    sticker.attached({ chart: { timeScale: () => scale }, series, requestUpdate: update });
    sticker.setRows([
      { slot: 60, price: 1.75, high: 2, side: "buy" },
      { slot: 60, price: 1.5, high: 2, side: "buy" },
      { slot: 60, price: 1.9, high: 2, side: "sell" },
      { slot: 61, price: 1.6, high: 3, side: "sell" },
    ]);
    expect(sticker.paneViews()[0]!.zOrder()).toBe("top");
    sticker.paneViews()[0]!.renderer().draw({
      useMediaCoordinateSpace(draw: (space: unknown) => void) {
        draw({ context: ctx, mediaSize: { width: 250, height: 150 } });
      },
    });
    expect(series.priceToCoordinate.mock.calls).toEqual([[2], [3]]);
    expect(ctx.translate.mock.calls).toEqual([[120, 50], [120, 68], [122, 58]]);
    expect(ctx.fillText.mock.calls).toEqual([["B×2", 0, 0], ["S", 0, 0], ["S", 0, 0]]);
    expect(colors).toEqual(["#00c500", "#d30000", "#d30000"]);
    expect(update).toHaveBeenCalledOnce();
  });
});
