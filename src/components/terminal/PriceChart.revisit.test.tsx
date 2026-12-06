import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ChartHistory } from "@/lib/feed/types";
const mock = vi.hoisted(() => ({
  history: null as ChartHistory | null,
  create: vi.fn(), setData: vi.fn(), update: vi.fn(), setRange: vi.fn(),
}));
vi.mock("@/lib/feed/client", () => ({ feed: { onChart: vi.fn(), candles: vi.fn(), history: vi.fn() } }));
vi.mock("@/lib/feed/useChartHistory", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/feed/useChartHistory")>(),
  useChartHistory: () => ({data:mock.history,cached:false,latest:null,netErr:false,retry:vi.fn()}),
}));
vi.mock("lightweight-charts", () => {
  const C = Symbol("candles"), H = Symbol("histogram");
  mock.create.mockImplementation(() => ({
    addSeries(k: symbol) { return {attachPrimitive:vi.fn(),applyOptions:vi.fn(),setData:k===C?mock.setData:vi.fn(),update:k===C?mock.update:vi.fn()}; },
    applyOptions:vi.fn(), subscribeCrosshairMove:vi.fn(), panes:()=>[], remove:vi.fn(),
    timeScale:()=>({width:()=>800,getVisibleRange:()=>({from:1,to:80}),getVisibleLogicalRange:()=>({from:1,to:80}),
      scrollPosition:()=>0,setVisibleLogicalRange:mock.setRange,setVisibleRange:vi.fn()}),
  }));
  return { CandlestickSeries:C, HistogramSeries:H, createChart:mock.create, CrosshairMode:{Normal:0}, LineStyle:{Dashed:1} };
});
import { PriceChart } from "./PriceChart";
import type { SavedChart } from "@/lib/chart/revisit";
afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.restoreAllMocks();mock.history=null;});
it("draws a saved chart before RPC resolves and keeps the initial zoom during older backfill", async () => {
  vi.stubGlobal("ResizeObserver",class { observe(){} disconnect(){} });
  vi.spyOn(HTMLCanvasElement.prototype,"getContext").mockReturnValue(null);
  mock.create.mockClear(); mock.setData.mockClear(); mock.setRange.mockClear();
  const now=Date.now(), sec=Math.floor(now/1000)-20;
  const bar = (t:number) => ({t,o:1,h:1,l:1,c:1,v:0.5,buys:1,sells:0});
  const s: SavedChart = {market:"solana:pool:Hx48NzUo263Cy9Kgeggg542vmsB2iogPTJwCq2t8iGuR",kind:"amm",at:now,candles:[bar(sec),bar(sec+3)]};
  const view = () => <PriceChart marketId={s.market} saved={s} quoteCcy="SOL" tick={0} liveTrades={false} />;
  const page=render(view());
  expect(await screen.findByText(/Saved 1s chart.*verified swaps only/)).toBeInTheDocument();
  await waitFor(()=>expect(mock.setData).toHaveBeenCalledTimes(1));
  expect(mock.setData.mock.calls[0]![0].map((x:{time:number})=>x.time)).toEqual([sec,sec+3]);
  mock.history={market:s.market,tf:"1s",state:"partial",coverage:"in_progress",source:"solana-rpc:pumpswap-buy-sell-event",
    marketKind:"amm",poolVerified:true,swaps:3,provisionalSwaps:0, candles:[bar(sec-5),...s.candles],error:null,lastSuccessAt:null,completedAt:null};
  page.rerender(view());
  expect(await screen.findByText(/PumpSwap · 3 swaps/)).toBeInTheDocument();
  expect(mock.create).toHaveBeenCalledTimes(1);
  expect(mock.setData.mock.calls.at(-1)![0].map((x:{time:number})=>x.time)).toEqual([sec-5,sec,sec+3]);
  expect(mock.setRange.mock.calls.at(-1)![0]).toEqual({from:7-79,to:7});
});
