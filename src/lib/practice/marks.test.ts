vi.mock("@/lib/feed/worker-access", () => ({ ACCESS_PROTOCOL:"bondfire-member-v1", workerAccessToken:()=>"test-token", workerFetch:(url:string, init?:RequestInit)=>fetch(url,init) }));
import { describe, expect, it } from "vitest";
import { parsePracticeMark } from "./marks";

const address = "CTLNjAh25zM5kBa3z3WucrMfsax8DYKa1v4hFRnPZg2o";
const mint = "DdXjuQjAHLeZRurBgQqdPZm8t6Asr7DxaYDcFVWLpump";
const marketId = `solana:pool:${address}`;
const position = { marketId, mint, symbol: "DEMO" };
const now = 1_700_000_000_000;
const quote = { source: "DexScreener", marketId, mint, address, asOf: now, priceUsd: 3, quoteCcy: "SOL" };

describe("practice portfolio marks", () => {
  it("accepts only a positive fresh mark for the exact SOL pair", () => {
    expect(parsePracticeMark(quote, position, now)?.usd).toBe(3);
    for (const bad of [
      { address: mint }, { marketId: `solana:curve:${address}` }, { mint: address }, { quoteCcy: "USD" },
      { priceUsd: 0 }, { priceUsd: "3" }, { asOf: now - 45_000 }, { asOf: now + 5_001 }, { source: "other" },
    ]) expect(parsePracticeMark({ ...quote, ...bad }, position, now)).toBeNull();
  });
});
