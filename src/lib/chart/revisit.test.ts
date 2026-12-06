import { describe, expect, it } from "vitest";
import type { ChartHistory } from "../feed/types";
import { readSavedChart, updateSavedChart } from "./revisit";

const at = 1_796_515_900_000;
const address = "Hx48NzUo263Cy9Kgeggg542vmsB2iogPTJwCq2t8iGuR";
const market = "solana:pool:" + address;
const curve = "solana:curve:D7sFoFgCppKT7z1pBghVRrgyrJ81bhuMZLDMnceEdMUV";
const fixture = (mod: Partial<ChartHistory> = {}): ChartHistory => ({
  market, tf: "1s", source: "solana-rpc:pumpswap-buy-sell-event", marketKind: "amm", poolVerified: true,
  support: { status: "pool_verified", detail: null }, state: "partial", coverage: "in_progress",
  candles: [{t: at / 1_000 - 30, o: 0.0001, h: 0.0002, l: 0.0001, c: 0.00015, v: 2, buys: 3, sells: 2}], swaps: 5,
  provisionalSwaps: 0, lastSuccessAt: at, completedAt: null, error: null, ...mod,
});
const storage = () => {
  let data: string | null = null;
  return { getItem: () => data, setItem: (_: string,s: string) => {data=s;} };
};
describe("bounded read-only 1s chart revisits", () => {
  it("persists exact verified new launch and migrated candles across mounts, not hints, identity guesses, or 1m data", () => {
    const disk=storage(), onChain=fixture();
    for(const bad of [{provisionalSwaps:1},{poolVerified:false},{source:"dexscreener"},{tf:"1m"},{market:curve}])
      updateSavedChart(fixture(bad),at,disk);
    expect(readSavedChart(market,at,disk)).toBeNull();
    expect(readSavedChart(curve,at,disk)).toBeNull();
    updateSavedChart(onChain,at,disk);
    expect(readSavedChart(market,at,disk)?.candles).toEqual(onChain.candles);
    expect(readSavedChart(curve,at,disk)).toBeNull();
    updateSavedChart(fixture({market:curve,marketKind:"curve",source:"solana-rpc:pump-trade-event",support:{status:"supported",detail:null}}),at,disk);
    expect(readSavedChart(curve,at,disk)?.candles).toEqual(onChain.candles);
    expect(disk.getItem()).not.toMatch(/priceQuote|reserves|paper|tradeFeed/);
  });
  it("does not replace a newer snapshot with a slower partial window, but respects authoritative empty", () => {
    const disk=storage(), latest=fixture();
    updateSavedChart(latest,at,disk);
    updateSavedChart(fixture({candles:[{...latest.candles[0]!, t:latest.candles[0]!.t-10}]}),at+100,disk);
    expect(readSavedChart(market,at+100,disk)?.candles).toEqual(latest.candles);
    updateSavedChart(fixture({state:"empty", coverage:"complete", candles:[], swaps:0}),at+200,disk);
    expect(readSavedChart(market,at+200,disk)).toBeNull();
  });
  it("bounds records and silently rejects bad data, bad order, storage failures and stale records", () => {
    const disk=storage(), c=fixture().candles[0]!;
    updateSavedChart(fixture({candles:[c,{...c}]}),at,disk);
    expect(readSavedChart(market,at,disk)).toBeNull();
    updateSavedChart(fixture({candles:Array.from({length:500},(_,i)=>({...c,t:c.t-500+i}))}),at,disk);
    expect(readSavedChart(market,at,disk)?.candles.length).toBe(240);
    expect(readSavedChart(market,at+86_400_001,disk)).toBeNull();
    expect(readSavedChart(market,at,{getItem:()=>"[",setItem:()=>{}})).toBeNull();
    expect(()=>updateSavedChart(fixture(),at,{getItem:()=>null,setItem:()=>{throw new Error("blocked");}})).not.toThrow();
  });
});
