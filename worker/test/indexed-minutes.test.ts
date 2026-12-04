import assert from "node:assert/strict";
import test from "node:test";
import { createIndexedMinutes, decodeIndexedMinutes } from "../src/history/indexedMinutes.ts";

const address = "AQnCSZ4XfGuuuE9xTB56B6NFpx9zpYjovTQnmGCv9x5f";
const mint = "63Zo2sSYcDh8RT4pWKtdjq1WJDC5W5ZVW4rf8ju4pump";
const market = { id: "solana:curve:" + address, kind: "curve" as const, chain: "solana", address, mint, quoteCcy: "SOL" };
const now = 1_796_403_840_000;
const t = now / 1000 - 180;
const payload = (rows: number[][], quote = "So11111111111111111111111111111111111111112", base = mint) => ({
  meta: { base: { address: base }, quote: { address: quote } },
  data: { attributes: { ohlcv_list: rows } },
});

test("indexed candles require exact selected base and SOL quote, closed traded intervals only", () => {
  const rows = [[t+180, 1, 2, 1, 2, 4], [t+120, 1, 2, 1, 2, 3], [t+60, 1, 1, 1, 1, 0], [t, 3, 6, 1, 2, 30]];
  assert.deepEqual(decodeIndexedMinutes(payload(rows), mint, 60, now), [
    { t, o: 3, h: 6, l: 1, c: 2, v: 0, buys: 0, sells: 0 },
    { t: t+120, o: 1, h: 2, l: 1, c: 2, v: 0, buys: 0, sells: 0 },
  ]);
  assert.equal(decodeIndexedMinutes(payload(rows, "not-sol"), mint, 60, now), null);
  assert.equal(decodeIndexedMinutes(payload(rows, undefined, address), mint, 60, now), null);
  assert.equal(decodeIndexedMinutes(payload(rows), mint, 1, now), null);
  assert.equal(decodeIndexedMinutes(payload([[t, 1, 1, 1, 2, 22]]), mint, 60, now), null);
  assert.equal(decodeIndexedMinutes(payload([rows[3]!, rows[3]!]), mint, 60, now), null);
  assert.equal(decodeIndexedMinutes(payload([[t + 1, 1, 2, 1, 2, 22]]), mint, 60, now), null);
});

test("requests share a bounded budget, cap coverage, use source parameters and honor Retry-After", async () => {
  let at = now, hits = 0, rateLimit = false;
  const client = createIndexedMinutes({ now: () => at,
    fetch: async (url) => {
      hits++;
      const u = new URL(String(url));
      assert.ok(u.pathname.endsWith(`/${address}/ohlcv/minute`));
      assert.equal(u.searchParams.get("token"), mint);
      assert.equal(u.searchParams.get("currency"), "token");
      assert.equal(u.searchParams.get("include_empty_intervals"), "false");
      assert.equal(u.searchParams.get("limit"), "120");
      if (rateLimit) return new Response("", { status: 429, headers: { "retry-after": "180" } });
      return Response.json(payload([[t, 3, 6, 1, 2, 30]]));
    },
  });
  assert.equal(await client.minutes(market, market.id, "1s"), null);
  assert.equal(await client.minutes({ ...market, quoteCcy: "USD" }, market.id, "1m"), null);
  const a = client.minutes(market, market.id, "1m"), b = client.minutes(market, market.id, "1m");
  assert.equal(await client.minutes(market, market.id, "5m"), null);
  assert.equal((await a)?.candles.length, 1);
  assert.deepEqual(await a, await b);
  assert.deepEqual(await client.minutes(market, market.id, "1m"), await a);
  assert.equal(hits, 1);
  at += 91_000; rateLimit = true;
  const previous = await client.minutes(market, market.id, "1m");
  assert.equal(previous?.fetchedAt, now);
  assert.equal(client.stats.cooldownUntil, at + 180_000);
  at += 125_000;
  assert.deepEqual(await client.minutes(market, market.id, "1m"), previous);
  assert.equal(await client.minutes(market, market.id, "5m"), null);
  assert.equal(hits, 2);
});
