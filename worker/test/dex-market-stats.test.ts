import { test } from "node:test";
import assert from "node:assert/strict";
import { dexMarketStats } from "../src/dexMarketStats.ts";

const curve = {
  id: "solana:curve:CTLNjAh25zM5kBa3z3WucrMfsax8DYKa1v4hFRnPZg2o",
  address: "CTLNjAh25zM5kBa3z3WucrMfsax8DYKa1v4hFRnPZg2o",
  mint: "DdXjuQjAHLeZRurBgQqdPZm8t6Asr7DxaYDcFVWLpump",
  chain: "solana", kind: "curve" as const, quoteCcy: "SOL", venue: "pumpfun",
};
const source = {
  chainId: curve.chain, dexId: curve.venue, pairAddress: curve.address, baseToken: { address: curve.mint },
  quoteToken: { address: "So11111111111111111111111111111111111111112" },
  priceNative: "0.0000000374", priceUsd: "0.000002088", marketCap: 2088, fdv: 3513,
  liquidity: { usd: 0 }, priceChange: { m5: -1.42, h1: 0 }, volume: { h1: 1337.015 },
  txns: { m5: { buys: 10, sells: 2 }, h1: { buys: 0, sells: 0 }, h24: { buys: 8.4, sells: -1 } },
};

test("Dex snapshots carry unchanged exact provider statistics; missing is different from zero", () => {
  const v = dexMarketStats(curve, source, 1);
  assert.equal(v?.marketId, curve.id);
  assert.equal(v?.priceUsd, Number(source.priceUsd));
  assert.equal(v?.marketCapUsd, source.marketCap);
  assert.notEqual(v?.marketCapUsd, v?.fdvUsd);
  assert.equal(v?.liquidityUsd, 0);
  assert.deepEqual(v?.windows.m5, { changePct: -1.42, volumeUsd: null, buys: 10, sells: 2 });
  assert.deepEqual(v?.windows.h1, { changePct: 0, volumeUsd: 1337.015, buys: 0, sells: 0 });
  assert.deepEqual(v?.windows.h24, { changePct: null, volumeUsd: null, buys: null, sells: null });
  assert.equal(dexMarketStats(curve, { ...source, priceUsd: "0x123", marketCap: -2 }, 1)?.priceUsd, null);
});

test("wrong sibling, venue, reversed or non-SOL quote never substitutes for displayed market", () => {
  for (const p of [
    { ...source, pairAddress: "other" },
    { ...source, chainId: "base" },
    { ...source, dexId: "pumpswap" },
    { ...source, baseToken: source.quoteToken, quoteToken: source.baseToken },
    { ...source, quoteToken: { address: "USDC" } },
  ]) assert.equal(dexMarketStats(curve, p, 1), null);
  assert.equal(dexMarketStats({ ...curve, id: "wrong" }, source, 1), null);
  assert.equal(dexMarketStats(curve, source, 0), null);
});
