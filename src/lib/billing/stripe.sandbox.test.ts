/**
 * Opt-in checks against the real Stripe sandbox and this draft's own local data. Skipped unless
 * RUN_STRIPE_SANDBOX=1 with a test key and a local backend. Takes no payment and completes no checkout.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CANONICAL_ORIGIN, RETURN_ORIGINS, isTestKey } from "./core";

const env = process.env;
const local = (() => { try { const u = new URL(env["SUPABASE_URL"] ?? ""); return ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname) && ["http:", "https:"].includes(u.protocol) && !u.username && !u.password; } catch { return false; } })();
const key = env["STRIPE_TEST_SECRET_KEY"] || env["STRIPE_SECRET_KEY"] || "";
const enabled = env["RUN_STRIPE_SANDBOX"] === "1" && isTestKey(key) && local && !!env["SUPABASE_SERVICE_ROLE_KEY"];
const realFetch = globalThis.fetch;
type Json = Record<string, unknown>;
const stripeGet = async (path: string) => (await (await realFetch(`https://api.stripe.com/v1${path}`, { headers: { Authorization: `Bearer ${key}`, "Stripe-Version": "2024-11-20.acacia" } })).json()) as Json;
const admin = (path: string, init: RequestInit = {}) => realFetch(`${env["SUPABASE_URL"]}${path}`, { ...init,
  headers: { apikey: env["SUPABASE_SERVICE_ROLE_KEY"] ?? "", Authorization: `Bearer ${env["SUPABASE_SERVICE_ROLE_KEY"] ?? ""}`, "Content-Type": "application/json" } });

// Synthetic sandbox checks may only flip the isolated local database and must restore it.
let previousMode: "disabled" | "test" | undefined;
beforeAll(async () => {
  if (!enabled) return;
  const r = await admin("/rest/v1/access_gate?id=eq.true&select=billing_mode");
  expect(r.ok).toBe(true);
  const rows = await r.json() as { billing_mode: "disabled" | "test" | "live" }[];
  expect(rows).toHaveLength(1);
  const mode = rows[0]?.billing_mode;
  if (mode !== "disabled" && mode !== "test") throw new Error("Refusing a live backend");
  previousMode = mode;
  const changed = await admin("/rest/v1/access_gate?id=eq.true", { method: "PATCH", body: JSON.stringify({ billing_mode: "test" }) });
  expect(changed.ok).toBe(true);
});
afterAll(async () => {
  if (!enabled || !previousMode) return;
  const restored = await admin("/rest/v1/access_gate?id=eq.true", { method: "PATCH", body: JSON.stringify({ billing_mode: previousMode }) });
  expect(restored.ok).toBe(true);
});

describe.skipIf(!enabled)("checkout against the Stripe sandbox", () => {
  let userId = "", customer = "";
  const email = `qa-checkout-${Date.now()}@example.com`;
  const openSessions = async () => ((await stripeGet(`/checkout/sessions?customer=${customer}&status=open&limit=100`))["data"] as Json[]);
  const load = async () => import("./stripe.server");

  beforeAll(async () => {
    const res = await admin("/auth/v1/admin/users", { method: "POST", body: JSON.stringify({ email, email_confirm: true }) });
    userId = ((await res.json()) as { id: string }).id;
    expect(userId).toMatch(/^[0-9a-f-]{36}$/);
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    if (customer) for (const s of await openSessions()) {
      await realFetch(`https://api.stripe.com/v1/checkout/sessions/${String(s["id"])}/expire`, { method: "POST", headers: { Authorization: `Bearer ${key}` } });
    }
    if (userId) await admin(`/auth/v1/admin/users/${userId}`, { method: "DELETE" });
  });

  it("eight simultaneous starts leave exactly one open GBP checkout with conversion off and the live return address", async () => {
    const { createCheckout } = await load();
    const results = await Promise.all(Array.from({ length: 8 }, () => createCheckout(userId, email, "gbp", CANONICAL_ORIGIN)));
    const urls = new Set(results.flatMap(r => ("url" in r ? [r.url] : [])));
    expect(urls.size).toBe(1);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    customer = (await supabaseAdmin.from("memberships").select("stripe_customer_id").eq("mode", "test").eq("user_id", userId).single()).data?.stripe_customer_id ?? "";
    const open = await openSessions();
    expect(open).toHaveLength(1);
    const s = open[0] as Json;
    expect(s).toMatchObject({ livemode: false, mode: "subscription", currency: "gbp", amount_subtotal: 500, amount_total: 500,
      allow_promotion_codes: true, payment_method_collection: "if_required", adaptive_pricing: { enabled: false }, client_reference_id: userId,
      success_url: "https://bondfirecrypto.com/membership?checkout=success", cancel_url: "https://bondfirecrypto.com/membership?checkout=cancelled" });
    expect(String(s["success_url"])).not.toContain("localhost");
    expect([...urls][0]).toBe(s["url"]);
  }, 120_000);

  it("a later start reuses that checkout instead of making a second one", async () => {
    const { createCheckout } = await load();
    const before = await openSessions();
    const again = await createCheckout(userId, email, "gbp", CANONICAL_ORIGIN);
    expect(again).toEqual({ url: before[0]?.["url"] });
    expect(await openSessions()).toHaveLength(1);
  }, 60_000);

  it("a lost answer from Stripe does not create a second checkout on retry", async () => {
    const { createCheckout } = await load();
    for (const s of await openSessions()) await realFetch(`https://api.stripe.com/v1/checkout/sessions/${String(s["id"])}/expire`, { method: "POST", headers: { Authorization: `Bearer ${key}` } });
    // Stripe really creates the session, but the answer is lost on the way back.
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await realFetch(input, init);
      if (init?.method === "POST" && String(input).endsWith("/checkout/sessions")) throw new Error("connection lost");
      return res;
    });
    expect(await createCheckout(userId, email, "gbp", CANONICAL_ORIGIN)).toEqual({ error: "unavailable" });
    vi.stubGlobal("fetch", realFetch);
    const created = await openSessions();
    expect(created).toHaveLength(1);
    expect(await createCheckout(userId, email, "gbp", CANONICAL_ORIGIN)).toEqual({ url: created[0]?.["url"] });
    expect(await openSessions()).toHaveLength(1);
  }, 120_000);

  it("a different currency or return address closes the old checkout and opens the right one", async () => {
    const { createCheckout } = await load();
    const old = (await openSessions())[0]?.["id"];
    const usd = await createCheckout(userId, email, "usd", CANONICAL_ORIGIN);
    expect("url" in usd).toBe(true);
    let open = await openSessions();
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ currency: "usd", amount_total: 600, adaptive_pricing: { enabled: false } });
    expect(open[0]?.["id"]).not.toBe(old);
    const preview = RETURN_ORIGINS[3] as string;
    expect("url" in await createCheckout(userId, email, "usd", preview)).toBe(true);
    open = await openSessions();
    expect(open).toHaveLength(1);
    expect(open[0]?.["success_url"]).toBe(`${preview}/membership?checkout=success`);
    expect((await stripeGet(`/checkout/sessions/${String(old)}`))["status"]).toBe("expired");
  }, 120_000);
});

/** Needs a QA account that finished a sandbox checkout: QA_MEMBER_UID and QA_MEMBER_CUSTOMER. */
const memberUid = env["QA_MEMBER_UID"] ?? "", memberCustomer = env["QA_MEMBER_CUSTOMER"] ?? "";
describe.skipIf(!enabled || !memberUid || !memberCustomer)("a real sandbox member", () => {
  const secret = `whsec_local_${crypto.randomUUID().replace(/-/g, "")}`;
  const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");
  async function signed(id: string, customer: string, withSecret = secret) {
    const body = JSON.stringify({ id, type: "customer.subscription.updated", livemode: false, data: { object: { customer, status: "canceled" } } });
    const t = Math.floor(Date.now() / 1000);
    const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(withSecret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const sig = hex(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(`${t}.${body}`)));
    return new Request("http://localhost/api/public/stripe-webhook", { method: "POST", body, headers: { "stripe-signature": `t=${t},v1=${sig}` } });
  }
  const deps = async () => {
    const m = await load();
    const ctx = await m.billingContext();
    if (!ctx || ctx.mode !== "test") throw new Error("Isolated Stripe sandbox mode required");
    return {
      begin: (id: string, type: string) => m.beginEvent("test", id, type),
      sync: (customerId: string) => m.syncCustomer(customerId, ctx),
      finish: (id: string) => m.finishEvent("test", id),
      fail: (id: string, reason: string) => m.failEvent("test", id, reason),
    };
  };
  const load = async () => import("./stripe.server");
  const db = async () => (await import("@/integrations/supabase/client.server")).supabaseAdmin;
  const row = async () => (await (await db()).from("memberships").select("status,currency,synced_at").eq("mode", "test").eq("user_id", memberUid).single()).data;

  it("a signed notification re-reads Stripe (ignoring what the notification claims); a forged or repeated one changes nothing", async () => {
    const { handleStripeWebhook } = await import("./webhook");
    const sb = await db();
    await sb.from("memberships").update({ status: null, synced_at: null }).eq("mode", "test").eq("user_id", memberUid);
    const forged = await handleStripeWebhook(await signed(`evt_qa_forged_${Date.now()}`, memberCustomer, "whsec_wrong"), secret, deps);
    expect(forged.status).toBe(400);
    expect((await row())?.status).toBeNull();
    const id = `evt_qa_${Date.now()}`;
    const first = await handleStripeWebhook(await signed(id, memberCustomer), secret, deps);
    expect(first.status).toBe(200);
    expect((await row())?.status).toBe("active");
    const stored = await sb.from("stripe_events").select("processed_at").eq("mode", "test").eq("id", id).single();
    expect(stored.data?.processed_at).toBeTruthy();
    const again = await handleStripeWebhook(await signed(id, memberCustomer), secret, deps);
    expect(await again.json()).toMatchObject({ duplicate: true });
    await sb.from("stripe_events").delete().eq("mode", "test").eq("id", id);
  }, 60_000);

  it("the member's order is priced by the server, and a repeat of the same order does not move money twice", async () => {
    const { placeAccountOrder } = await import("@/lib/practice/account.server");
    const order = { id: `qa-order-${Date.now()}`, marketId: "solana:pool:3knRoa81oD2XNwms3RkbEVkF8RQp4LTESmMo11kC2jyT",
      mint: "8ynqhTVtdsa88LpPTiXejth8NsZRqYuciyCh8MW1pump", side: "buy" as const, amount: 25, all: false };
    const first = await placeAccountOrder(memberUid, order);
    console.log("[qa] member order:", first.ok ? "filled" : first.code);
    if (!first.ok) { expect(first.code).toBe("quote"); return; }
    const second = await placeAccountOrder(memberUid, order);
    expect(second).toMatchObject({ ok: true, duplicate: true, revision: first.revision });
  }, 60_000);

  it("fills a fresh, unlisted curve from worker-delivered state, once, and never from stale or mismatched state", async () => {
    const { placeAccountOrder } = await import("@/lib/practice/account.server");
    const sb = await db();
    const curve = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU", mint = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
    const marketId = `solana:curve:${curve}`;
    const before = await sb.from("reference_prices").select("*").eq("pair", "SOL/USD").maybeSingle();
    const cash = async () => Number((await sb.from("practice_accounts").select("cash_cents").eq("user_id", memberUid).maybeSingle()).data?.cash_cents ?? 1_000_000);
    const state = (over: object = {}) => sb.from("markets").upsert({ id: marketId, chain: "solana", kind: "curve", address: curve, mint, venue: "pumpfun", quote_ccy: "SOL",
      symbol: "QAFRESH", status: "active", stage: "new", price_quote: 0.00000003, quote_model: "pump_curve_v1", trade_feed: "unavailable",
      state_updated_at: new Date().toISOString(), ...over } as never, { onConflict: "id" });
    const fx = (at: number) => sb.from("reference_prices").upsert({ pair: "SOL/USD", price: 150, source: "qa", updated_at: new Date(at).toISOString() } as never, { onConflict: "pair" });
    const order = (id: string, m = mint) => ({ id, marketId, mint: m, side: "buy" as const, amount: 25, all: false });
    try {
      const start = await cash();
      expect((await state()).error).toBeNull();
      expect((await fx(Date.now())).error).toBeNull();
      const id = `qa-fresh-${Date.now()}`;
      const first = await placeAccountOrder(memberUid, order(id));
      expect(first).toMatchObject({ ok: true, duplicate: false, fill: { marketId, mint, priceSol: 0.00000003 } });
      if (first.ok) expect(first.fill.priceUsd).toBeCloseTo(0.0000045, 12);
      expect(await cash()).toBe(start - 2500);
      expect(await placeAccountOrder(memberUid, order(id))).toMatchObject({ ok: true, duplicate: true });
      expect(await cash()).toBe(start - 2500);
      // The order path never writes market or feed state.
      const kept = await sb.from("markets").select("trade_feed,price_quote").eq("id", marketId).single();
      expect(kept.data).toMatchObject({ trade_feed: "unavailable" });
      await fx(Date.now() - 120_000);
      expect(await placeAccountOrder(memberUid, order(`qa-stalefx-${Date.now()}`))).toMatchObject({ ok: false, code: "quote" });
      await fx(Date.now());
      await state({ state_updated_at: new Date(Date.now() - 60_000).toISOString() });
      expect(await placeAccountOrder(memberUid, order(`qa-stale-${Date.now()}`))).toMatchObject({ ok: false, code: "quote" });
      await state({ state_updated_at: new Date(Date.now() + 30_000).toISOString() });
      expect(await placeAccountOrder(memberUid, order(`qa-future-${Date.now()}`))).toMatchObject({ ok: false, code: "quote" });
      await state();
      expect(await placeAccountOrder(memberUid, order(`qa-mint-${Date.now()}`, curve))).toMatchObject({ ok: false, code: "quote" });
      await state({ status: "migrated" });
      expect(await placeAccountOrder(memberUid, order(`qa-migrated-${Date.now()}`))).toMatchObject({ ok: false, code: "quote" });
      expect(await cash()).toBe(start - 2500);
    } finally {
      await sb.from("markets").delete().eq("id", marketId);
      if (before.data) await sb.from("reference_prices").upsert(before.data as never, { onConflict: "pair" });
      else await sb.from("reference_prices").delete().eq("pair", "SOL/USD").eq("source", "qa");
    }
  }, 120_000);

  it("an account with no membership is refused before any price is fetched", async () => {
    const { placeAccountOrder } = await import("@/lib/practice/account.server");
    const r = await placeAccountOrder(crypto.randomUUID(), { id: `qa-order-${Date.now()}`, marketId: "solana:pool:3knRoa81oD2XNwms3RkbEVkF8RQp4LTESmMo11kC2jyT",
      mint: "8ynqhTVtdsa88LpPTiXejth8NsZRqYuciyCh8MW1pump", side: "buy", amount: 25, all: false });
    expect(r).toMatchObject({ ok: false, code: "membership" });
  }, 30_000);
});
