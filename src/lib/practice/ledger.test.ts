import { describe, expect, it } from "vitest";
import { applyPracticeOrder, newPractice, practiceTotals, previewPractice, QUOTE_MS, type PracticeOrder, type PracticeQuote } from "./ledger";
import { practiceMarks } from "../chart/practice-marks";
import type { Candle } from "@/lib/feed/types";

const now = 1_790_000_000_100;
const id = "solana:pool:Hx48NzUo263Cy9Kgeggg542vmsB2iogPTJwCq2t8iGuR";
const mint = "DB7tYqfvCE6q3NmmJi3YqAtxxA2zTY5hsV4xHyhJpump";
const q: PracticeQuote = { marketId: id, mint, symbol: "ORION", usd: 2, sol: 0.02, at: now - 500 };
const buy: PracticeOrder = { id:"buy-trade-1", marketId:id, mint, amount:100, side:"buy" };
const sell: PracticeOrder = { id:"sell-trade-1", marketId:id, mint, amount:1, side:"sell", all:true };
const candle = (t: number): Candle => ({ t, o:0.01,h:0.02,l:0.01,c:0.017,v:5,buys:1,sells:1 });

describe("browser-local practice ledger", () => {
  it("buys then sells using virtual fees, exact holdings and cost basis", () => {
    const b = applyPracticeOrder(newPractice(),buy,q,now);
    expect(b.fill.qty).toBe(49.5);
    expect(b.account.cashUsd).toBe(9900);
    expect(b.account.positions[mint]).toMatchObject({ qty:49.5, costUsd:100 });
    expect(practiceTotals(b.account,{ [mint]:q },now)).toMatchObject({equity:9999,unrealized:-1,estimated:false});
    expect(practiceTotals(b.account,{},now).estimated).toBe(true);
    const s = applyPracticeOrder(b.account,sell,{...q,usd:3},now+3000);
    expect(s.account.cashUsd).toBe(10047.01);
    expect(s.account.realizedUsd).toBe(47.01);
    expect(s.account.feesUsd).toBe(2.49);
    expect(s.account.positions[mint]).toBeUndefined();
    expect(s.account.fills.map(f=>f.side)).toEqual(["sell","buy"]);
  });
  it("blocks stale, future, missing, wrong-asset or wrong-pool prices, oversells and overdrafts", () => {
    for (const quote of [null,{...q,at:now-QUOTE_MS},{...q,at:now+5500},{...q,mint:q.mint.slice(1)},{...q,marketId:id.slice(0,-1)},{...q,usd:0}]) {
      expect(()=>applyPracticeOrder(newPractice(),buy,quote,now)).toThrow();
    }
    const empty=newPractice(), { account } = applyPracticeOrder(empty,buy,q,now);
    expect(()=>previewPractice(empty,{...buy,amount:10001},q,now)).toThrow("Not enough virtual cash");
    expect(()=>applyPracticeOrder(account,{...sell,all:false,amount:51},q,now)).toThrow("Not enough virtual tokens");
    expect(()=>applyPracticeOrder(empty,sell,q,now)).toThrow("No virtual tokens");
  });
  it("replays a saved click without moving money twice", () => {
    const b = applyPracticeOrder(newPractice(),buy,q,now);
    expect(applyPracticeOrder(b.account,buy,null,now+60000)).toEqual({...b,duplicate:true});
    expect(()=>applyPracticeOrder(b.account,{...sell,id:buy.id},q,now)).toThrow("Duplicate");
  });
  it("only overlays a matching actual candle, keeping source rows and timeframes intact", () => {
    const b = applyPracticeOrder(newPractice(),buy,q,now);
    const slot = Math.floor(now/1000);
    const a = [candle(slot)];
    const before = structuredClone(a);
    expect(practiceMarks([b.fill],a,id,1)).toEqual([{slot,price:0.02,high:0.02,side:"buy"}]);
    expect(practiceMarks([b.fill],[candle(slot-1)],id,1)).toEqual([]);
    expect(practiceMarks([b.fill],a,id+"other",1)).toEqual([]);
    expect(a).toEqual(before);
  });
});
