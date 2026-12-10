import assert from "node:assert/strict";
import test from "node:test";
import { applySubscriptionMessage as apply, MAX_WS_MARKET_TOPICS, MAX_WS_MESSAGE_BYTES } from "../src/subscriptions.ts";

const topic = (suffix: string, kind = "pool") => `market:solana:${kind}:${"1".repeat(32)}${suffix}`;
test("existing discovery and exact-market switching retains no stale subscriptions", () => {
  const s = new Set<string>();
  const launch = topic("A", "curve"), pool = topic("B");
  assert.equal(apply(s, { op: "sub", topics: ["discovery", launch] }), true);
  assert.equal(apply(s, { op: "sub", topics: [launch] }), false);
  assert.equal(apply(s, { op: "unsub", topics: [launch] }), true);
  assert.equal(apply(s, { op: "sub", topics: [pool] }), true);
  assert.deepEqual([...s], ["discovery", pool]);
});
test("valid watch state remains bounded across several messages, reserving a discovery slot", () => {
  const s = new Set<string>();
  for (const c of "ABCDEFGHJKLMNPQRSTUVWXYZ") apply(s, { op: "sub", topics: [topic(c)] });
  assert.equal(s.size, MAX_WS_MARKET_TOPICS);
  assert.equal(apply(s, { op: "sub", topics: ["discovery", topic("z")] }), true);
  assert.equal(s.size, MAX_WS_MARKET_TOPICS + 1);
  assert.equal(apply(s, { op: "unsub", topics: [topic("A")] }), true);
  assert.equal(apply(s, { op: "sub", topics: [topic("z")] }), true);
  assert.equal(s.size, MAX_WS_MARKET_TOPICS + 1);
  assert.equal(MAX_WS_MESSAGE_BYTES, 8192);
});
test("malformed or unsupported messages do not change watches", () => {
  const s = new Set<string>();
  for (const msg of [null, {}, {op:"x",topics:["discovery"]},{op:"sub",topics:["",false,"market:solana:pool:invalid"]}])
    assert.equal(apply(s,msg),false);
  assert.equal(s.size,0);
});
