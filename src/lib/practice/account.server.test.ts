import { afterEach, describe, expect, it, vi } from "vitest";

const s = vi.hoisted(() => ({ active: true, rpc: vi.fn(), view: vi.fn(), market: null as object | null, ref: null as object | null, writes: 0 }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: {
  from: (table: string) => {
    const data = table === "markets" ? s.market : table === "reference_prices" ? s.ref : { mode: "test", status: "active" };
    const write = () => { s.writes += 1; return q; };
    const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data, error: null }), limit: async () => ({ data: table === "memberships" ? [data] : [], error: null }), insert: write, update: write, upsert: write, delete: write };
    return q;
  },
  rpc: s.rpc,
} }));
vi.mock("@/lib/billing/stripe.server", () => ({ membershipView: s.view }));
import { ingestedQuote, placeAccountOrder } from "./account.server";
import { PracticeOrderInput } from "./order-input";

const pool = "AXj4Cmyov118B4s48CPHxHqQU1hi1pVwJPKXgwNKnfWy", mint = "8ynqhTVtdsa88LpPTiXejth8NsZRqYuciyCh8MW1pump";
const order = { id: "order-0001", marketId: `solana:pool:${pool}`, mint, side: "buy" as const, amount: 25, all: false };
const pair = (over: object = {}) => ({ pairs: [{ chainId: "solana", dexId: "pumpswap", pairAddress: pool, priceUsd: "0.5", priceNative: "0.0025",
  baseToken: { address: mint, symbol: "SHEKEL" }, quoteToken: { address: "So11111111111111111111111111111111111111112" }, ...over }] });
const respond = (body: object, init: ResponseInit = {}) => vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify(body), { headers: { date: new Date().toUTCString() }, ...init }));
const fillRow = { id: order.id, market_id: order.marketId, mint, symbol: "SHEKEL", side: "buy", filled_at: new Date().toISOString(), quote_at: new Date().toISOString(),
  qty: 49.5, price_usd: 0.5, price_sol: 0.0025, notional_cents: 2475, fee_cents: 25, realized_cents: null };

afterEach(() => { vi.unstubAllGlobals(); s.rpc.mockReset(); s.view.mockReset(); s.market = null; s.ref = null; s.writes = 0; });

describe("server-side practice order", () => {
  it("refuses a non-member before fetching a price or touching the ledger", async () => {
    s.view.mockResolvedValue({ active: false });
    const fetchSpy = respond(pair()); vi.stubGlobal("fetch", fetchSpy);
    expect(await placeAccountOrder("user-a", order)).toMatchObject({ ok: false, code: "membership" });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(s.rpc).not.toHaveBeenCalled();
  });
  it.each([
    ["a different token in the pool", pair({ baseToken: { address: "So11111111111111111111111111111111111111112" } })],
    ["a different pool address", pair({ pairAddress: mint })],
    ["a non-SOL quote", pair({ quoteToken: { address: mint } })],
    ["another venue", pair({ dexId: "raydium" })],
    ["no price", pair({ priceUsd: null })],
  ])("fills nothing when the listing shows %s", async (_name, body) => {
    s.view.mockResolvedValue({ active: true }); vi.stubGlobal("fetch", respond(body));
    expect(await placeAccountOrder("user-a", order)).toMatchObject({ ok: false, code: "quote" });
    expect(s.rpc).not.toHaveBeenCalled();
  });
  it("fills nothing when the price request fails or the answer is stale", async () => {
    s.view.mockResolvedValue({ active: true });
    vi.stubGlobal("fetch", respond(pair(), { status: 429 }));
    expect(await placeAccountOrder("user-a", order)).toMatchObject({ ok: false, code: "quote" });
    vi.stubGlobal("fetch", respond(pair(), { headers: { date: new Date().toUTCString(), age: "120" } }));
    expect(await placeAccountOrder("user-a", order)).toMatchObject({ ok: false, code: "quote" });
    expect(s.rpc).not.toHaveBeenCalled();
  });
  it("passes the verified user and the server's own price for the exact market to the ledger", async () => {
    s.view.mockResolvedValue({ active: true }); const fetchSpy = respond(pair()); vi.stubGlobal("fetch", fetchSpy);
    s.rpc.mockResolvedValue({ data: { duplicate: false, revision: 3, fill: fillRow }, error: null });
    const r = await placeAccountOrder("user-a", order);
    expect(String(fetchSpy.mock.calls[0]?.[0])).toBe(`https://api.dexscreener.com/latest/dex/pairs/solana/${pool}`);
    expect(s.rpc).toHaveBeenCalledWith("apply_practice_order", expect.objectContaining({
      p_user_id: "user-a", p_order_id: order.id, p_market_id: order.marketId, p_mint: mint, p_symbol: "SHEKEL", p_price_usd: 0.5, p_price_sol: 0.0025, p_amount: 25 }));
    expect(r).toMatchObject({ ok: true, duplicate: false, revision: 3, fill: { priceUsd: 0.5, qty: 49.5, feeUsd: 0.25, notionalUsd: 24.75 } });
  });
  it("turns the ledger's membership refusal and its own rejections into plain errors", async () => {
    s.view.mockResolvedValue({ active: true }); vi.stubGlobal("fetch", respond(pair()));
    s.rpc.mockResolvedValueOnce({ data: null, error: { code: "42501", message: "membership required" } });
    expect(await placeAccountOrder("user-a", order)).toMatchObject({ ok: false, code: "membership" });
    s.rpc.mockResolvedValueOnce({ data: null, error: { code: "P0001", message: "Not enough virtual cash." } });
    expect(await placeAccountOrder("user-a", order)).toEqual({ ok: false, code: "rejected", error: "Not enough virtual cash." });
  });
  it("rejects any browser attempt to send a price, balance, user or quote time", () => {
    expect(PracticeOrderInput.safeParse(order).success).toBe(true);
    for (const extra of [{ priceUsd: 0.0001 }, { cashUsd: 1e9 }, { userId: "user-b" }, { quoteAt: 1 }, { account: {} }]) {
      expect(PracticeOrderInput.safeParse({ ...order, ...extra }).success).toBe(false);
    }
    expect(PracticeOrderInput.safeParse({ ...order, marketId: "solana:symbol:SHEKEL" }).success).toBe(false);
    expect(PracticeOrderInput.safeParse({ ...order, amount: -1 }).success).toBe(false);
  });
});

describe("practice price from worker-delivered market state", () => {
  const curve = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU", fresh = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
  const marketId = `solana:curve:${curve}`, now = 1_800_000_000_000;
  const iso = (ms: number) => new Date(ms).toISOString();
  const row = (over: object = {}) => ({ id: marketId, chain: "solana", kind: "curve", address: curve, mint: fresh, quote_ccy: "SOL", status: "active",
    quote_model: "pump_curve_v1", price_quote: 0.00000003, state_updated_at: iso(now - 2_000), symbol: "NEW", ...over });
  const ref = (over: object = {}) => ({ price: 150, updated_at: iso(now - 10_000), ...over });

  it("prices a fresh launch no public listing has indexed, using the older of the two source times", () => {
    const r = ingestedQuote(row(), ref(), marketId, fresh, now);
    expect(r.quote).toMatchObject({ marketId, mint: fresh, symbol: "NEW", sol: 0.00000003, at: now - 10_000 });
    expect(r.quote?.usd).toBeCloseTo(0.0000045, 12);
    expect(ingestedQuote(row({ price_quote: "0.00000003" }), ref({ price: "150" }), marketId, fresh, now).quote?.sol).toBe(0.00000003);
  });
  it.each([
    ["stale market state", row({ state_updated_at: iso(now - 45_000) }), ref()],
    ["stale SOL/USD reference", row(), ref({ updated_at: iso(now - 46_000) })],
    ["market state stamped in the future", row({ state_updated_at: iso(now + 6_000) }), ref()],
    ["reference stamped in the future", row(), ref({ updated_at: iso(now + 6_000) })],
    ["no SOL/USD reference", row(), null],
    ["zero reference", row(), ref({ price: 0 })],
    ["no price", row({ price_quote: null }), ref()],
    ["negative price", row({ price_quote: -1 }), ref()],
    ["no quote model", row({ quote_model: null }), ref()],
    ["no state time", row({ state_updated_at: null }), ref()],
  ])("gives no worker price with %s, leaving only the exact-pair lookup", (_n, m, r) => {
    expect(ingestedQuote(m, r, marketId, fresh, now)).toEqual({ quote: null, refused: false });
  });
  it.each([
    ["a different token", row({ mint: pool })],
    ["a different address", row({ address: pool })],
    ["a migrated curve", row({ status: "migrated" })],
    ["an ended market", row({ status: "retired" })],
    ["a non-SOL quote", row({ quote_ccy: "USDC" })],
    ["another chain", row({ chain: "base" })],
    ["a pool recorded under a curve id", row({ kind: "amm" })],
  ])("refuses outright, with no fallback, when the stored market is %s", (_n, m) => {
    expect(ingestedQuote(m, ref(), marketId, fresh, now)).toEqual({ quote: null, refused: true });
  });
  it("accepts a pool recorded as an AMM market under its pool id", () => {
    const poolId = `solana:pool:${pool}`;
    const r = ingestedQuote(row({ id: poolId, kind: "amm", address: pool, mint, quote_model: "cpmm_reserves" }), ref(), poolId, mint, now);
    expect(r.quote).toMatchObject({ marketId: poolId, mint });
  });
  it("treats an unknown market as unknown, not refused", () => {
    expect(ingestedQuote(null, ref(), marketId, fresh, now)).toEqual({ quote: null, refused: false });
  });

  const liveOrder = { ...order, marketId, mint: fresh };
  it("fills a fresh unindexed curve from worker state without calling the public listing or writing market data", async () => {
    s.view.mockResolvedValue({ active: true }); const fetchSpy = respond({ pairs: null }); vi.stubGlobal("fetch", fetchSpy);
    s.market = row({ state_updated_at: iso(Date.now() - 1_000) }); s.ref = ref({ updated_at: iso(Date.now() - 3_000) });
    s.rpc.mockResolvedValue({ data: { duplicate: false, revision: 1, fill: { ...fillRow, market_id: marketId, mint: fresh } }, error: null });
    expect(await placeAccountOrder("user-a", liveOrder)).toMatchObject({ ok: true });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(s.writes).toBe(0);
    const args = s.rpc.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(args).toMatchObject({ p_market_id: marketId, p_mint: fresh, p_price_sol: 0.00000003, p_symbol: "NEW" });
    expect(Date.now() - Date.parse(String(args["p_quote_at"]))).toBeGreaterThanOrEqual(3_000);
  });
  it("refuses a wrong token or a migrated curve without asking the public listing", async () => {
    s.view.mockResolvedValue({ active: true }); const fetchSpy = respond(pair()); vi.stubGlobal("fetch", fetchSpy);
    for (const m of [row({ mint: pool }), row({ status: "migrated" })]) {
      s.market = m; s.ref = ref({ updated_at: iso(Date.now()) });
      expect(await placeAccountOrder("user-a", liveOrder)).toMatchObject({ ok: false, code: "quote" });
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(s.rpc).not.toHaveBeenCalled();
  });
  it("with a stale SOL/USD reference falls back to the exact pair, and fills nothing when that has no listing", async () => {
    s.view.mockResolvedValue({ active: true }); const fetchSpy = respond({ pairs: null }); vi.stubGlobal("fetch", fetchSpy);
    s.market = row({ state_updated_at: iso(Date.now()) }); s.ref = ref({ updated_at: iso(Date.now() - 120_000) });
    expect(await placeAccountOrder("user-a", liveOrder)).toMatchObject({ ok: false, code: "quote" });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(s.rpc).not.toHaveBeenCalled();
  });
});
