import { test } from "node:test";
import assert from "node:assert/strict";
import { createHistoryService, DENSE_SLOT_MIN, TTL_MS } from "../src/history/service.ts";
import { RpcLimited } from "../src/history/rpc.ts";
import { curve, eventData, market, sig, tx } from "./helpers.ts";

const slot = 600, sec = 1_700_000_000;
const signed = (signature: string, price: number, wrongCurve = false) => {
  const t = tx(slot, sec, [eventData({ sol: BigInt(price) * 1_000_000_000n, tok: 1_000_000n, buy: true })], { parentCurve: !wrongCurve });
  return { ...t, transaction: { ...t.transaction, signatures: [signature] } };
};
const records = Array.from({ length: DENSE_SLOT_MIN }, (_, i) => ({ id: "test-" + i, price: i + 1 }));
const create = (mode: "batch" | "fallback" | "limited" | "quiet") => {
  let now = 1_800_000_000_000;
  const calls: string[] = [];
  const m = market();
  const svc = createHistoryService({
    now: () => now, coolingDown: () => false, later: () => {},
    rpc: async <T,>(method: string, params: any[]): Promise<T> => {
      calls.push(method);
      if (method === "getSignaturesForAddress") return (mode === "quiet" ? [] : records.map(r => sig(r.id, slot))) as T;
      if (method === "getBlock") {
        assert.equal(params[0], slot);
        if (mode === "limited") throw new RpcLimited(429);
        if (mode === "fallback") return null as T;
        return { blockTime: sec, transactions: [signed("unlisted", 1000), ...records.map(r => signed(r.id, r.price)).reverse().slice(0, -1), signed(records[0].id, records[0].price, true)] } as T;
      }
      const r = records.find(r => r.id === params[0])!;
      return signed(r.id, r.price) as T;
    },
  });
  const run = async () => { svc.history(m, m.id, 1); await svc._inflight(m.id); return svc.history(m, m.id, 1); };
  return { svc, run, calls, advance: (ms: number) => { now += ms; } };
};
test("busy launches verify a slot with one read and order same-second open/close by actual block order", async () => {
  const f = create("batch");
  const h = await f.run();
  assert.deepEqual(f.calls, ["getSignaturesForAddress", "getBlock"]);
  assert.equal(h.swaps, DENSE_SLOT_MIN - 1, "unknown signatures and non-selected curve events are not charted");
  assert.equal(h.candles[0].o, DENSE_SLOT_MIN);
  assert.equal(h.candles[0].c, 2);
  assert.equal(h.poolVerified, undefined);
  assert.equal(f.svc.stats.denseSlotVerified, DENSE_SLOT_MIN);
  await f.run();
  assert.equal(f.calls.filter(x => x === "getBlock").length, 1);
});
test("an unavailable block falls back; a rate limit is never bypassed", async () => {
  const f = create("fallback");
  const h = await f.run();
  assert.equal(h.swaps, DENSE_SLOT_MIN);
  assert.equal(f.calls.filter(x => x === "getTransaction").length, DENSE_SLOT_MIN);
  const limit = create("limited");
  const incomplete = await limit.run();
  assert.equal(incomplete.state, "partial"); // test's injected coolingDown false; rate-limit is already stale
  assert.equal(incomplete.swaps, 0);
  assert.deepEqual(limit.calls, ["getSignaturesForAddress", "getBlock"]);
});
test("quiet market does not take extra shared history requests every time chart is polled", async () => {
  const f = create("quiet");
  const empty = await f.run();
  assert.equal(empty.state, "empty");
  for (let i = 0; i < 3; i++) { f.advance(1000); await f.run(); }
  assert.deepEqual(f.calls, ["getSignaturesForAddress"]);
  f.advance(TTL_MS);
  await f.run();
  assert.deepEqual(f.calls, ["getSignaturesForAddress", "getSignaturesForAddress"]);
  assert.ok(curve);
});

test("a live burst reads one exact confirmed block instead of a transaction request per hint", async () => {
  const calls: Array<[string, unknown]> = [];
  let paused = true;
  const m = market();
  const items = Array.from({length: 35}, (_, i) => ({ id: "live-" + i, price: i + 1 }));
  const svc = createHistoryService({
    now: () => 1_800_000_000_000, coolingDown: () => paused, later: () => {},
    rpc: async <T,>(method: string, params: any[], priority: any): Promise<T> => {
      calls.push([method, priority]);
      if (method === "getSignaturesForAddress") return [] as T;
      assert.equal(method, "getBlock", "no per-signature work even for bursty live hints");
      assert.equal(params[0], slot);
      return {blockTime:sec,transactions:[signed("other-market",9999),...items.map(x=>signed(x.id,x.price))]} as T;
    },
  });
  svc.history(m,m.id,1);
  for (const item of [...items].reverse()) svc.hint({curve,signature:item.id,slot,receivedAt:1_800_000_000_000});
  paused=false;
  svc.history(m,m.id,1);
  await svc._inflight(m.id);
  const result=svc.history(m,m.id,1);
  assert.deepEqual(calls,[["getBlock",0],["getSignaturesForAddress",1]]);
  assert.equal(result.swaps,items.length);
  assert.deepEqual([result.candles[0].o,result.candles[0].c],[1,35]);
  assert.equal(result.pendingTransactions,0);
  assert.equal(result.droppedTransactions,0);
});
