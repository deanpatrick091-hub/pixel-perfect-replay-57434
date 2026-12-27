import test from "node:test";
import assert from "node:assert/strict";
import { createIngestPusher } from "../src/ingest.ts";
import { CHART_ONLY_MIGRATION, Store, type Market } from "../src/store.ts";

function fixture() {
  const store = new Store();
  const market: Market = {
    id: "solana:curve:fixture", chain: "solana", kind: "curve", address: "fixture", mint: "mint",
    venue: "pumpfun", quoteCcy: "SOL", name: "Fixture", symbol: "FIX", imageUri: null,
    launchedAt: 1, status: "active", stage: "new", curveProgress: 0.3, reserveQuote: 30,
    reserveBase: 100, priceQuote: 0.3, totalSupply: 100, circulatingSupply: 100,
    liquidityUsd: null, liquidityAt: null, tradeFeed: "unavailable", quoteModel: "pump_curve_v1",
    stateSource: "fixture", stateUpdatedAt: 1, migratedTo: null, migratedFrom: null,
    lastTradeAt: null, launchSignature: null,
  };
  store.markets.set(market.id, market);
  store.dirty.add(market.id);
  return { store, market };
}

type Body = { markets: { price_quote: number }[]; heartbeat?: { marker: number } };
function harness(statuses: number[], retryAfter?: string) {
  const { store, market } = fixture();
  let time = 0;
  const bodies: Body[] = [];
  const pusher = createIngestPusher({
    url: "https://fixture.invalid/ingest", secret: "test-key-not-production", now: () => time,
    report: () => {},
    request: async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      const status = statuses.shift() ?? 200;
      return new Response("{}", { status, headers: retryAfter ? { "retry-after": retryAfter } : {} });
    },
  });
  return { ...pusher, store, market, bodies, advance: (ms: number) => { time += ms; } };
}

test("401 retries no sooner than 60s, preserves dirty latest row and coalesces heartbeat", async () => {
  const h = harness([401, 401, 200]);
  await h.push(h.store, { marker: 1 });
  assert.equal(h.bodies.length, 1);
  assert.equal(h.stats.retryAt, 60_000);
  assert.equal(h.stats.lastError, "HTTP 401");
  assert.equal(h.store.dirty.has(h.market.id), true);
  for (let t = 1; t < 60; t++) {
    h.advance(1000);
    h.market.priceQuote = 0.5;
    h.store.dirty.add(h.market.id);
    await h.push(h.store, { marker: t + 1 });
  }
  assert.equal(h.bodies.length, 1);
  h.advance(1000);
  await h.push(h.store);
  assert.equal(h.bodies.length, 2);
  assert.equal(h.bodies[1].markets[0].price_quote, 0.5);
  assert.equal(h.bodies[1].heartbeat?.marker, 60);
  assert.equal(h.stats.retryAt, 180_000);
  h.advance(120_000);
  await h.push(h.store);
  assert.equal(h.bodies.length, 3);
  assert.equal(h.stats.consecutiveFailures, 0);
  assert.equal(h.stats.retryAt, 0);
  assert.equal(h.store.dirty.size, 0);
  assert.equal(h.stats.pushes, 1);
  assert.ok(h.stats.bytesSent > 0);
});

test("429 honors Retry-After beyond normal cap; server errors use exponential retry", async () => {
  const h = harness([429, 503, 200], "90");
  await h.push(h.store);
  assert.equal(h.stats.retryAt, 90_000);
  h.advance(89_000);
  await h.push(h.store);
  assert.equal(h.bodies.length, 1);
  h.advance(1000);
  await h.push(h.store);
  assert.equal(h.stats.retryAt, 180_000);
  h.advance(90_000);
  await h.push(h.store);
  assert.equal(h.stats.pushes, 1);
  const other = harness([503, 503, 200]);
  await other.push(other.store);
  assert.equal(other.stats.retryAt, 2000);
  other.advance(2000);
  await other.push(other.store);
  assert.equal(other.stats.retryAt, 6000);
});

test("single flight never overlaps; a successful older request preserves newer dirty state and latest heartbeat", async () => {
  const { store, market } = fixture();
  let finish!: (res: Response) => void;
  const bodies: Body[] = [];
  const pusher = createIngestPusher({
    url: "https://fixture.invalid/ingest", secret: "test-secret", report: () => {},
    request: async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      if (bodies.length === 1) return new Promise<Response>(resolve => { finish = resolve; });
      return new Response("{}");
    },
  });
  const first = pusher.push(store, { marker: 1 });
  market.priceQuote = 0.8;
  store.dirty.add(market.id);
  await pusher.push(store, { marker: 2 });
  await pusher.push(store, { marker: 3 });
  assert.equal(bodies.length, 1);
  assert.equal(pusher.stats.inFlight, true);
  finish(new Response("{}"));
  await first;
  assert.equal(store.dirty.has(market.id), true);
  await pusher.push(store);
  assert.equal(bodies.length, 2);
  assert.equal(bodies[1].markets[0].price_quote, 0.8);
  assert.equal(bodies[1].heartbeat?.marker, 3);
  assert.equal(store.dirty.size, 0);
  assert.equal(pusher.stats.inFlight, false);
});

test("timed-out network request releases writer and keeps newest state, excluding chart-only/evicted rows", async () => {
  const { store, market } = fixture();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let signalSeen = false;
  let now = 0;
  const pusher = createIngestPusher({
    url: "https://fixture.invalid/ingest", secret: "test-secret", now: () => now, report: () => {},
    timeoutSignal: () => { const controller = new AbortController(); timer = setTimeout(() => controller.abort(), 20); return controller.signal; },
    request: async (_url, init) => new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      assert.ok(signal);
      signal.addEventListener("abort", () => { signalSeen = true; reject(new Error("aborted")); }, { once: true });
    }),
  });
  try {
    await pusher.push(store);
    assert.equal(signalSeen, true);
    assert.equal(pusher.stats.inFlight, false);
    assert.equal(pusher.stats.retryAt, 2000);
    assert.equal(store.dirty.has(market.id), true);
    market.stateSource = CHART_ONLY_MIGRATION;
    now = 2000;
    await pusher.push(store);
    assert.equal(store.dirty.size, 0);
    assert.equal(pusher.stats.failures, 1);
  } finally { clearTimeout(timer); }
});
