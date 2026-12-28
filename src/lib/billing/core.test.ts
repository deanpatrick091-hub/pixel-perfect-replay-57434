import { describe, expect, it } from "vitest";
import {
  PLAN, PLAN_PRICE_IDS, PLAN_PRODUCT, billingCredentials, billingReturnAllowed, checkoutConfigured, checkoutSalesOpen, isLiveKey, parseBillingMode, checkoutParams, currencyForCountry, formatPlanPrice, hasAccess, isPlanPrice, isTestKey, pickSubscription,
  CANONICAL_ORIGIN, RETURN_ORIGINS, STRIPE_API_VERSION, checkoutIdempotencyKey, isReusableSession, isStripeHostedUrl, returnOrigin, verifyStripeSignature,
} from "./core";

const price = (currency: "gbp" | "usd", over: object = {}) => ({
  id: PLAN_PRICE_IDS.test[currency], product: PLAN_PRODUCT, active: true, livemode: false, type: "recurring", currency,
  unit_amount: PLAN.prices[currency].unitAmount,
  recurring: { interval: "month", interval_count: 1, usage_type: "licensed", trial_period_days: null }, ...over,
});
const sub = (over: object = {}) => ({
  id: "sub_1", livemode: false, customer: "cus_A", metadata: { user_id: "user-a" }, status: "active", created: 10,
  current_period_end: 2_000_000_000, cancel_at_period_end: false, items: { data: [{ quantity: 1, price: price("gbp") }] }, ...over,
});
async function sign(body: string, secret: string, t: number) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, enc.encode(`${t}.${body}`));
  return `t=${t},v1=${[...new Uint8Array(mac)].map(b => b.toString(16).padStart(2, "0")).join("")}`;
}

describe("membership plan", () => {
  it("charges exactly £5.00 in the UK and $6.00 everywhere else, from fixed lookup keys", () => {
    expect(currencyForCountry("GB")).toBe("gbp");
    for (const c of ["US", "FR", "", null, undefined]) expect(currencyForCountry(c)).toBe("usd");
    expect([formatPlanPrice("gbp"), formatPlanPrice("usd")]).toEqual(["£5.00", "$6.00"]);
    expect(PLAN.prices.gbp).toEqual({ unitAmount: 500 });
    expect(PLAN.prices.usd).toEqual({ unitAmount: 600 });
    expect(PLAN_PRODUCT).toBe("prod_VreyR5ZMWC2rM3");
    expect(PLAN_PRICE_IDS).toEqual({
      test: { gbp: "price_1UpvetJuO0lP2kCCkTIK7hKC", usd: "price_1UpvetJuO0lP2kCCaFFCshwQ" },
      live: { gbp: "price_1UpvshFZxqsqN3BmrEYAObqO", usd: "price_1UpvsgFZxqsqN3Bm8co6cO1m" },
    });
  });
  it("accepts only the exact monthly test price", () => {
    expect(isPlanPrice(price("gbp"), "gbp", "test")).toBe(true);
    expect(isPlanPrice(price("gbp"), "usd", "test")).toBe(false);
    expect(isPlanPrice(price("gbp", { unit_amount: 1 }), "gbp", "test")).toBe(false);
    expect(isPlanPrice(price("usd", { livemode: true }), "usd", "test")).toBe(false);
    expect(isPlanPrice(price("usd", { id: "price_other" }), "usd", "test")).toBe(false);
    expect(isPlanPrice(price("usd", { product: "prod_other" }), "usd", "test")).toBe(false);
    expect(isPlanPrice(price("usd", { recurring: { interval: "year", interval_count: 1 } }), "usd", "test")).toBe(false);
  });
  it("never treats a live key as configured", () => {
    expect(isTestKey("rk_test_abc123")).toBe(true);
    expect(isTestKey("sk_test_abc123")).toBe(true);
    for (const k of ["sk_live_abc123", "rk_live_abc123", "", undefined, "pk_test_abc"]) expect(isTestKey(k)).toBe(false);
  });
});

describe("billing mode", () => {
  const tk = "rk_test_abc123", lk = "rk_live_abc123";
  it("is off unless the trusted mode is exactly test or live", () => {
    for (const v of ["disabled", "", null, undefined, "LIVE", "Test", 1, true]) expect(parseBillingMode(v)).toBeNull();
    expect([parseBillingMode("test"), parseBillingMode("live")]).toEqual(["test", "live"]);
    const all = { STRIPE_TEST_SECRET_KEY: tk, STRIPE_SECRET_KEY: tk, STRIPE_LIVE_SECRET_KEY: lk, STRIPE_TEST_WEBHOOK_SECRET: "wt", STRIPE_LIVE_WEBHOOK_SECRET: "wl" };
    expect(billingCredentials(null, all)).toBeNull();
  });
  it("uses only the matching mode's key and webhook secret, and only a key of that kind", () => {
    const all = { STRIPE_TEST_SECRET_KEY: tk, STRIPE_LIVE_SECRET_KEY: lk, STRIPE_TEST_WEBHOOK_SECRET: "wt", STRIPE_LIVE_WEBHOOK_SECRET: "wl" };
    expect(billingCredentials("test", all)).toEqual({ mode: "test", key: tk, webhookSecret: "wt" });
    expect(billingCredentials("live", all)).toEqual({ mode: "live", key: lk, webhookSecret: "wl" });
    expect(billingCredentials("test", { STRIPE_TEST_SECRET_KEY: lk, STRIPE_SECRET_KEY: tk })).toBeNull();
    expect(billingCredentials("test", { STRIPE_LIVE_SECRET_KEY: lk })).toBeNull();
    expect(billingCredentials("live", { STRIPE_LIVE_SECRET_KEY: tk })).toBeNull();
    expect(isLiveKey(lk) && !isLiveKey(tk) && !isLiveKey("pk_live_abc")).toBe(true);
  });
  it("refuses a webhook secret accidentally shared by test and live", () => {
    const env = { STRIPE_TEST_SECRET_KEY: tk, STRIPE_LIVE_SECRET_KEY: lk, STRIPE_TEST_WEBHOOK_SECRET: "shared", STRIPE_LIVE_WEBHOOK_SECRET: "shared" };
    expect(billingCredentials("test", env)?.webhookSecret).toBeNull();
    expect(billingCredentials("live", env)?.webhookSecret).toBeNull();
  });
  it("treats the old key and webhook names as test only, never live", () => {
    expect(billingCredentials("test", { STRIPE_SECRET_KEY: tk, STRIPE_WEBHOOK_SECRET: "old" })).toEqual({ mode: "test", key: tk, webhookSecret: "old" });
    expect(billingCredentials("live", { STRIPE_SECRET_KEY: lk, STRIPE_TEST_SECRET_KEY: lk, STRIPE_WEBHOOK_SECRET: "old" })).toBeNull();
    expect(billingCredentials("live", { STRIPE_LIVE_SECRET_KEY: lk, STRIPE_WEBHOOK_SECRET: "old", STRIPE_TEST_WEBHOOK_SECRET: "wt" })?.webhookSecret).toBeNull();
  });
  it("requires a separate live webhook and production return origin before opening live checkout", () => {
    expect(checkoutConfigured(null)).toBe(false);
    expect(checkoutConfigured({ mode: "test", webhookSecret: null })).toBe(true);
    expect(checkoutConfigured({ mode: "live", webhookSecret: null })).toBe(false);
    expect(checkoutConfigured({ mode: "live", webhookSecret: "not-webhook" })).toBe(false);
    expect(checkoutConfigured({ mode: "live", webhookSecret: "whsec_mock" })).toBe(true);
    expect(billingReturnAllowed("live", CANONICAL_ORIGIN)).toBe(true);
    expect(billingReturnAllowed("live", "https://pixel-perfect-replay-57434.lovable.app")).toBe(true);
    for (const o of RETURN_ORIGINS.slice(2)) {
      expect(billingReturnAllowed("live", o)).toBe(false);
      expect(billingReturnAllowed("test", o)).toBe(true);
    }
    expect(billingReturnAllowed("test", "https://evil.example")).toBe(false);
  });
  it("holds new live sales unless the exact deployment opt-in is present, without disabling billing", () => {
    const live = { mode: "live" as const, webhookSecret: "whsec_fixture" };
    expect(checkoutConfigured(live)).toBe(true);
    for (const flag of [undefined, "", "false", "1", "TRUE", " true", "true "]) {
      expect(checkoutSalesOpen(live, flag)).toBe(false);
    }
    expect(checkoutSalesOpen(live, "true")).toBe(true);
    expect(checkoutSalesOpen({ mode: "live", webhookSecret: null }, "true")).toBe(false);
    expect(checkoutSalesOpen(null, "true")).toBe(false);
    expect(checkoutSalesOpen({ mode: "test", webhookSecret: null }, undefined)).toBe(true);
  });
  it("never counts a test payment in live or a live payment in test", () => {
    const livePrice = price("gbp", { id: PLAN_PRICE_IDS.live.gbp, livemode: true });
    expect(isPlanPrice(livePrice, "gbp", "live")).toBe(true);
    expect(isPlanPrice(livePrice, "gbp", "test")).toBe(false);
    expect(isPlanPrice(price("gbp"), "gbp", "live")).toBe(false);
    expect(isPlanPrice(price("gbp", { livemode: true }), "gbp", "live")).toBe(false); // test id flagged live
    expect(isPlanPrice(price("gbp", { id: PLAN_PRICE_IDS.live.gbp }), "gbp", "test")).toBe(false); // live id flagged test
    const liveSub = sub({ livemode: true, items: { data: [{ quantity: 1, price: livePrice }] } });
    expect(pickSubscription([liveSub], "user-a", "cus_A", "live")?.status).toBe("active");
    expect(pickSubscription([liveSub], "user-a", "cus_A", "test")).toBeNull();
    expect(pickSubscription([sub()], "user-a", "cus_A", "live")).toBeNull();
    expect(pickSubscription([sub({ livemode: true })], "user-a", "cus_A", "live")).toBeNull();
  });
});

describe("checkout request", () => {
  const params = checkoutParams({ customer: "cus_A", userId: "user-a", priceId: "price_gbp", origin: "https://app.example" });
  const map = new Map(params);
  it("allows promotion codes on Stripe's page and collects a card only when something is due", () => {
    expect(map.get("allow_promotion_codes")).toBe("true");
    expect(map.get("payment_method_collection")).toBe("if_required");
    // No code or discount is ever set by the app: the member types it on Stripe's page.
    expect(params.some(([k]) => k.startsWith("discounts") || k.includes("coupon"))).toBe(false);
    expect(params.some(([k]) => k.includes("trial"))).toBe(false);
  });
  it("binds the subscription to the account and returns only to fixed membership pages", () => {
    expect(map.get("mode")).toBe("subscription");
    expect(map.get("client_reference_id")).toBe("user-a");
    expect(map.get("subscription_data[metadata][user_id]")).toBe("user-a");
    expect(map.get("line_items[0][quantity]")).toBe("1");
    expect(map.get("success_url")).toBe("https://app.example/membership?checkout=success");
    expect(map.get("cancel_url")).toBe("https://app.example/membership?checkout=cancelled");
  });
  it("turns Stripe's currency conversion off on an API version that supports it", () => {
    expect(map.get("adaptive_pricing[enabled]")).toBe("false");
    expect(STRIPE_API_VERSION >= "2024-11-20").toBe(true);
  });
  it("returns only to an exact listed address, and to the live address for anything else", () => {
    expect(CANONICAL_ORIGIN).toBe("https://bondfirecrypto.com");
    for (const o of RETURN_ORIGINS) expect(returnOrigin([o])).toBe(o);
    expect(returnOrigin(["https://pixel-perfect-replay-57434.lovable.app"])).toBe("https://pixel-perfect-replay-57434.lovable.app");
    const misleadingReturn = new URL("https://evil.example");
    misleadingReturn.username = "bondfirecrypto.com"; // Synthetic URL user-info, never a credential.
    for (const bad of [null, undefined, "", "http://localhost:8080", "http://127.0.0.1:8080", "https://evil.example", "https://evil.lovable.app",
      "https://id-preview-2--05c8e19c-2db3-4f33-896c-0f9126c1b9fe.lovable.app", "http://bondfirecrypto.com", "https://bondfirecrypto.com/",
      "https://bondfirecrypto.com.evil.example", misleadingReturn.href, "https://www.bondfirecrypto.com", "HTTPS://BONDFIRECRYPTO.COM"]) {
      expect(returnOrigin([bad])).toBe(CANONICAL_ORIGIN);
    }
    // A forged first value never wins, and never blocks a listed second one.
    expect(returnOrigin(["http://localhost:8080", RETURN_ORIGINS[3]])).toBe(RETURN_ORIGINS[3]);
    expect(RETURN_ORIGINS.every(o => o.startsWith("https://") && !o.includes("*") && !o.includes("localhost"))).toBe(true);
  });
  it("opens only Stripe's own hosted pages", () => {
    expect(isStripeHostedUrl("https://checkout.stripe.com/c/pay/cs_test_1")).toBe(true);
    expect(isStripeHostedUrl("https://billing.stripe.com/p/session/test_1")).toBe(true);
    for (const bad of ["https://checkout.stripe.com.evil.example/x", "http://checkout.stripe.com/x", "javascript:alert(1)", "https://evil.example", null]) expect(isStripeHostedUrl(bad)).toBe(false);
  });
});

describe("reusing an open checkout", () => {
  const origin = "https://bondfirecrypto.com";
  const who = { userId: "user-a", customer: "cus_A", currency: "gbp" as const, origin };
  const open = (over: object = {}) => ({ id: "cs_test_1", livemode: false, mode: "subscription", status: "open", url: "https://checkout.stripe.com/c/pay/cs_test_1",
    client_reference_id: "user-a", customer: "cus_A", currency: "gbp", allow_promotion_codes: true, payment_method_collection: "if_required",
    adaptive_pricing: { enabled: false }, metadata: { user_id: "user-a" },
    success_url: `${origin}/membership?checkout=success`, cancel_url: `${origin}/membership?checkout=cancelled`, ...over });
  it("reuses only a session identical to what would be created now", () => {
    expect(isReusableSession(open(), { ...who, mode: "test" })).toBe(true);
    expect(isReusableSession(open(), { ...who, mode: "live" })).toBe(false);
    expect(isReusableSession(open({ livemode: true }), { ...who, mode: "live" })).toBe(true);
  });
  it.each([
    ["the other currency", { currency: "usd" }],
    ["currency conversion on", { adaptive_pricing: { enabled: true } }],
    ["no conversion setting (made on the old API version)", { adaptive_pricing: null }],
    ["a localhost return page", { success_url: "http://localhost:8080/membership?checkout=success" }],
    ["another listed address", { success_url: "https://pixel-perfect-replay-57434.lovable.app/membership?checkout=success" }],
    ["a different cancel page", { cancel_url: `${origin}/` }],
    ["another account", { client_reference_id: "user-b" }],
    ["another account's metadata", { metadata: { user_id: "user-b" } }],
    ["another customer", { customer: "cus_B" }],
    ["promotion codes off", { allow_promotion_codes: false }],
    ["card always collected", { payment_method_collection: "always" }],
    ["a one-off payment", { mode: "payment" }],
    ["a finished session", { status: "complete" }],
    ["an expired session", { status: "expired" }],
    ["live mode", { livemode: true }],
    ["a non-Stripe link", { url: "https://evil.example/pay" }],
  ])("refuses a session with %s", (_n, over) => {
    expect(isReusableSession(open(over), { ...who, mode: "test" })).toBe(false);
  });
  it("repeats the same key for a retry and changes it per account, currency, address and newer session", () => {
    const base = { userId: "user-a", currency: "gbp" as const, priceId: "price_1", origin, latestSessionId: null };
    const key = checkoutIdempotencyKey(base);
    expect(checkoutIdempotencyKey({ ...base })).toBe(key);
    expect(key.length).toBeLessThanOrEqual(255);
    const others = [{ userId: "user-b" }, { currency: "usd" as const }, { priceId: "price_2" }, { origin: RETURN_ORIGINS[1] as string }, { latestSessionId: "cs_test_9" }]
      .map(o => checkoutIdempotencyKey({ ...base, ...o }));
    expect(new Set([key, ...others]).size).toBe(6);
  });
});

describe("access", () => {
  it("needs an active subscription whose paid period has not ended", () => {
    const now = 1_000_000;
    expect(hasAccess({ status: "active", currentPeriodEnd: new Date(now + 1000).toISOString() }, now)).toBe(true);
    expect(hasAccess({ status: "active", currentPeriodEnd: new Date(now - 1).toISOString() }, now)).toBe(false);
    for (const status of ["past_due", "unpaid", "canceled", "incomplete", "paused", "trialing", null]) {
      expect(hasAccess({ status, currentPeriodEnd: new Date(now + 1000).toISOString() }, now)).toBe(false);
    }
    expect(hasAccess(null, now)).toBe(false);
    expect(hasAccess({ status: "active", currentPeriodEnd: null }, now)).toBe(false);
  });
  it("ignores subscriptions that belong to another user, customer, price or to live mode", () => {
    expect(pickSubscription([sub()], "user-a", "cus_A", "test")?.status).toBe("active");
    expect(pickSubscription([sub()], "user-b", "cus_A", "test")).toBeNull();
    expect(pickSubscription([sub()], "user-a", "cus_B", "test")).toBeNull();
    expect(pickSubscription([sub({ livemode: true })], "user-a", "cus_A", "test")).toBeNull();
    expect(pickSubscription([sub({ items: { data: [{ quantity: 1, price: price("gbp", { unit_amount: 1 }) }] } })], "user-a", "cus_A", "test")).toBeNull();
    expect(pickSubscription([sub({ metadata: {} })], "user-a", "cus_A", "test")).toBeNull();
  });
  it("reports a cancelled or failed subscription as not active", () => {
    expect(pickSubscription([sub({ status: "canceled" })], "user-a", "cus_A", "test")?.status).toBe("canceled");
    expect(pickSubscription([sub({ status: "past_due" }), sub({ id: "sub_0", status: "canceled", created: 1 })], "user-a", "cus_A", "test")?.status).toBe("past_due");
  });
});

describe("Stripe signature", () => {
  const body = JSON.stringify({ id: "evt_1" }), secret = "whsec_test", t = 1_700_000_000;
  it("accepts a correct signature and rejects a wrong secret, altered body, missing header or replay", async () => {
    const header = await sign(body, secret, t);
    expect(await verifyStripeSignature(body, header, secret, t * 1000)).toBe(true);
    expect(await verifyStripeSignature(body, header, "whsec_other", t * 1000)).toBe(false);
    expect(await verifyStripeSignature(body + " ", header, secret, t * 1000)).toBe(false);
    expect(await verifyStripeSignature(body, null, secret, t * 1000)).toBe(false);
    expect(await verifyStripeSignature(body, header, secret, (t + 301) * 1000)).toBe(false);
  });
});
