import { describe,it,expect } from "vitest";
import { BUY_AT, BUY_CENTS, CANDLES, ENTRY_INDEX, EXIT_INDEX, SELL_AT, START_CASH_CENTS, STORY_SECONDS, frameAt } from "./demo-model";

describe("public illustrative scene",()=>{
  it("is deterministic and does not generate market identity or live feed",()=>{
    expect(frameAt(8.3)).toEqual(frameAt(8.3));
    for(const c of CANDLES){expect(c.high).toBeGreaterThanOrEqual(Math.max(c.open,c.close));expect(c.low).toBeLessThanOrEqual(Math.min(c.open,c.close));}
  });
  it("funds the displayed virtual buy exactly and marks at the displayed candle close",()=>{
    const pre=frameAt(BUY_AT-.001), buy=frameAt(BUY_AT);
    expect(pre.cashCents).toBe(START_CASH_CENTS);
    expect(buy.price).toBe(CANDLES[ENTRY_INDEX]!.close);
    expect(buy.cashCents).toBe(START_CASH_CENTS-BUY_CENTS);
    expect(buy.positionCents).toBe(BUY_CENTS);
    expect(buy.equityCents).toBe(START_CASH_CENTS);
  });
  it("closes against the actual demonstration candle without changing realised P&L in the subsequent fall",()=>{
    const sell=frameAt(SELL_AT),rug=frameAt(14.9);
    expect(sell.price).toBe(CANDLES[EXIT_INDEX]!.close);
    expect(sell.positionCents).toBe(0);
    expect(sell.realisedCents).toBe(Math.round(BUY_CENTS*CANDLES[EXIT_INDEX]!.close/CANDLES[ENTRY_INDEX]!.close)-BUY_CENTS);
    expect(rug.price).toBeLessThan(sell.price);
    expect(rug.cashCents).toBe(sell.cashCents);
    expect(rug.pnlCents).toBe(sell.pnlCents);
  });
  it("cash plus marked position equals equity at every tenth-second frame",()=>{
    for(let n=0;n<STORY_SECONDS*10;n++){const f=frameAt(n/10);expect(f.cashCents+f.positionCents).toBe(f.equityCents);expect(f.equityCents-START_CASH_CENTS).toBe(f.pnlCents);}
  });
});
