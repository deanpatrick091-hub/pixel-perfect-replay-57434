import { describe, expect, it } from "vitest";
import { parsePairQuote, marketPracticeQuote } from "./pair-quote";
import { testMarket } from "@/test/market-fixture";

const address = "4GjFQYJdGmSX8qm6wcCjfN8ErpPGZfw4BXKBHqsmCDDs";
const mint = "BYzzswhCGPdxyJxNSLKi1Ek11XFC7tzzpxaHgMZRkMvN";
const expected = { marketId: `solana:pool:${address}`, mint, symbol: "FLY" };
const pair = { pairAddress: address, dexId: "pumpswap", chainId: "solana", baseToken: {address: mint},
  quoteToken: {address: "So11111111111111111111111111111111111111112"}, priceUsd: "0.000003319", priceNative: "0.00000005443" };
describe("paper trade reference fallback", () => {
  it("uses the exact matching SOL pair only", () => {
    expect(parsePairQuote({ pairs: [pair] },expected,1000)).toEqual({...expected, usd:0.000003319,sol:0.00000005443,at:1000});
    for (const changed of [{pairAddress: mint},{baseToken:{address}},{quoteToken:{address: mint}},{dexId:"wrong"},{priceUsd:"0"},{priceUsd:"0x42"}]) {
      expect(parsePairQuote({ pairs: [{...pair,...changed}] },expected,1000)).toBeNull();
    }
    expect(parsePairQuote({ pairs: [pair,pair] },expected,1000)).toBeNull();
  });
  it("uses a current market snapshot and SOL reference without changing chart data", () => {
    const now = 200_000;
    const m = {...testMarket(), id:expected.marketId, address, mint, status:"active" as const, priceQuote:2, stateUpdatedAt:now-1000};
    const ref = {"SOL/USD": {price:100, updatedAt:now-1500, source:"reference", fresh:true}};
    expect(marketPracticeQuote(m,ref,now)).toMatchObject({usd:200,sol:2,at:now-1500});
    expect(marketPracticeQuote({...m,stateUpdatedAt:now-90_000},ref,now)).toBeNull();
  });
});
