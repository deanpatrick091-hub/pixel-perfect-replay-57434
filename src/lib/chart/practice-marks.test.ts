import { afterEach, describe, expect, it, vi } from "vitest";
import type { PracticeFill } from "@/lib/practice/ledger";
import { BONDFIRE_STICKER_PATH, createPracticePrimitive, practiceMarks } from "./practice-marks";

const fill = (side: "buy" | "sell", time: number, priceSol: number | null, marketId = "market"): PracticeFill => ({
  id: `${side}-${time}`, marketId, mint: "mint", symbol: "B", side, time, quoteTime: time,
  priceUsd: 3, priceSol, qty: 10, notionalUsd: 30, feeUsd: 0, realizedUsd: null,
});
const candle = (t: number) => ({ t, o: 1, h: 2, l: 1, c: 2, v: 1, buys: 1, sells: 0 });

afterEach(() => vi.unstubAllGlobals());

describe("Bondfire chart stickers", () => {
  it("keeps the original fill price in the matching candle interval only", () => {
    expect(practiceMarks([
      fill("buy", 60_900, 1.75), fill("sell", 78_100, 1.6), fill("buy", 135_000, 1.2),
      fill("sell", 60_500, 1.8, "different-market"), fill("sell", 60_300, null),
    ], [candle(60), candle(180)], "market", 60)).toEqual([
      { slot: 60, price: 1.75, side: "buy" }, { slot: 60, price: 1.6, side: "sell" },
    ]);
    expect(practiceMarks([fill("buy", 61_999, 1.75)], [candle(61)], "market", 1)).toEqual([
      { slot: 61, price: 1.75, side: "buy" },
    ]);
    expect(practiceMarks([fill("buy", 62_001, 1.75)], [candle(61), candle(63)], "market", 1)).toEqual([]);
  });

  it("centres the Bondfire shape at chart coordinates and tints each side without adding rows", () => {
    const path = vi.fn();
    vi.stubGlobal("Path2D", class { constructor(d: string) { path(d); } });
    const update = vi.fn();
    const scale = { timeToCoordinate: vi.fn((t: number) => t * 2) };
    const series = { priceToCoordinate: vi.fn((p: number) => p * 10) };
    const sticker = createPracticePrimitive("#00c500", "#d30000");
    const colors: string[] = [];
    const ctx = {
      fillStyle: "", fill() { colors.push(this.fillStyle); }, translate: vi.fn(), scale: vi.fn(),
      stroke: vi.fn(), save: vi.fn(), restore: vi.fn(),
    };
    sticker.attached({ chart: { timeScale: () => scale }, series, requestUpdate: update });
    sticker.setRows([{ slot: 60, price: 1.75, side: "buy" }, { slot: 61, price: 1.9, side: "sell" }]);
    sticker.paneViews()[0]!.renderer().draw({
      useMediaCoordinateSpace(draw: (space: unknown) => void) {
        draw({ context: ctx, mediaSize: { width: 250, height: 50 } });
      },
    });
    expect(path).toHaveBeenCalledWith(BONDFIRE_STICKER_PATH);
    expect(ctx.translate).toHaveBeenCalledWith(120, 17.5);
    expect(ctx.translate).toHaveBeenCalledWith(122, 19);
    expect(colors).toEqual(["#d30000", "#00c500"]);
    expect(update).toHaveBeenCalledOnce();
  });
});
