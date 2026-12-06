import { describe, expect, it } from "vitest";
import { testMarket } from "@/test/market-fixture";
import { isMoving, parsePulseResponse, pulseActivity, pulsePriority, selectPulseCandidates } from "./pulse";
import type { MarketSummary } from "./types";

const address = "4GjFQYJdGmSX8qm6wcCjfN8ErpPGZfw4BXKBHqsmCDDs";
const mint = "BYzzswhCGPdxyJxNSLKi1Ek11XFC7tzzpxaHgMZRkMvN";
const now = 300_000;
const market = (attrs: Partial<MarketSummary> = {}): MarketSummary =>
  ({ ...testMarket(), id: `solana:pool:${address}`, address, mint, venue: "pumpswap", lastTradeAt: now-1000, ...attrs });
const pair = { chainId: "solana", dexId: "pumpswap", pairAddress: address, baseToken: { address: mint },
  quoteToken: {address: "So11111111111111111111111111111111111111112"}, txns: { m5: { buys: 73,sells: 62 } }, priceChange:{ m5:0 } };
describe("Discover recent real swap activity",()=>{
  it("checks the exact address, mint, venue, and wrapped SOL before trusting recent stats",()=>{
    expect(parsePulseResponse({pairs:[pair]},[market()],now).get(market().id)).toEqual({buys:73,sells:62,changePct:0,asOf:now});
    for(const p of [{...pair,baseToken:{address}}, {...pair,quoteToken:{address:mint}}, {...pair,chainId:"other"}, {...pair,dexId:"pumpfun"},
      {...pair,txns:{m5:{buys:-1,sells:9}}}]) {
      expect(parsePulseResponse({pairs:[p]},[market()],now).size).toBe(0);
    }
  });
  it("hides stale, nearly still and single-creation pairs from Active",()=>{
    expect(isMoving({buys:1,sells:0,changePct:0,asOf:now})).toBe(false);
    expect(isMoving({buys:6,sells:0,changePct:0.10,asOf:now})).toBe(false);
    expect(isMoving({buys:2,sells:2,changePct:0,asOf:now})).toBe(true);
    expect(pulseActivity(market(),{buys:400,sells:500,changePct:22,asOf:now-151000},now)).toBeUndefined();
    expect(pulseActivity(market({status:"retired"}),{buys:400,sells:500,changePct:22,asOf:now},now)).toBeUndefined();
  });
  it("keeps the fuller observation without double-counting shared trades",()=>{
    const w={buys:15,sells:12,volumeQuote:10,changePct:17}; const m=market({stats:{"5m":w,"1h":w,"6h":w,"24h":w}});
    const i={buys:95,sells:83,changePct:4,asOf:now};
    expect(pulseActivity(m,i,now)).toBe(i);
    expect(pulseActivity(m,{...i,buys:1,sells:0},now)?.buys).toBe(15);
    expect(pulsePriority(i)).toBeGreaterThan(pulsePriority({...i,buys:924,sells:0}));
  });
  it("checks every stage with bounded coverage beyond the newest pairs",()=>{
    const keys="123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    const markets=Array.from({length:150},(_,i)=>{
      const a="1".repeat(38)+keys[Math.floor(i/58)]+keys[i%58];
      const kind=i%3===2?"amm":"curve", stage=i%3===0?"new":i%3===1?"final_stretch":"migrated";
      return market({stage,kind,venue:kind==="amm"?"pumpswap":"pumpfun",id:`solana:${kind==="amm"?"pool":"curve"}:${a}`,address:a,launchedAt:i});
    });
    const result=selectPulseCandidates(markets,new Map(),new Map(),now);
    expect(result.length).toBe(120);
    expect(new Set(result.map(x=>x.stage)).size).toBe(3);
    expect(new Set(result.map(x=>x.id)).size).toBe(120);
    const another=selectPulseCandidates(markets,new Map(),new Map(result.map(m=>[m.id,now])),now+25000);
    expect(new Set([...result,...another].map(x=>x.id)).size).toBe(150);
  });
});
