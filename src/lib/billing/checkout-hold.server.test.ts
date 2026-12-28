import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const s = vi.hoisted(() => ({
  from: vi.fn(), rpc: vi.fn(), row: {} as Record<string, unknown>,
}));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: {
  from: s.from, rpc: s.rpc,
} }));
import { CANONICAL_ORIGIN, PLAN_PRICE_IDS, PLAN_PRODUCT } from "./core";
import { billingContext, createCheckout, createPortal, membershipView } from "./stripe.server";
import { handleStripeWebhook } from "./webhook";

const currency = "gbp";
const flag = "BILLING_LIVE_CHECKOUT_OPEN";
const webhook = "whsec_fixture";
const price = {
  id: PLAN_PRICE_IDS.live[currency], product: PLAN_PRODUCT, active: true, livemode: true, type: "recurring",
  currency, unit_amount: 500, recurring: { interval: "month", interval_count: 1, usage_type: "licensed" },
};
const session = {
  id: "cs_fixture", object: "checkout.session", livemode: true, mode: "subscription", status: "open",
  url: "https://checkout.stripe.com/c/pay/cs_fixture", client_reference_id: "user-a", customer: "cus_A",
  currency, allow_promotion_codes: true, payment_method_collection: "if_required", adaptive_pricing: { enabled: false },
  metadata: { user_id: "user-a" }, success_url: CANONICAL_ORIGIN + "/membership?checkout=success",
  cancel_url: CANONICAL_ORIGIN + "/membership?checkout=cancelled",
};
const list = (data: unknown[]) => ({ object: "list", data, has_more: false });
const response = (value: object) => new Response(JSON.stringify(value), { status: 200 });
const fetchSpy = vi.fn<typeof fetch>();
const start = () => createCheckout("user-a", null, currency, CANONICAL_ORIGIN);

beforeEach(() => {
  // A synthetic credential, mocked DB and mocked fetch: no Stripe or Supabase network traffic.
  vi.stubEnv("STRIPE_LIVE_SECRET_KEY", ["rk", "live", "fixture"].join("_"));
  vi.stubEnv("STRIPE_LIVE_WEBHOOK_SECRET", webhook);
  vi.stubEnv("STRIPE_TEST_WEBHOOK_SECRET", "");
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "");
  vi.stubEnv(flag, "");
  s.row = { mode: "live", user_id: "user-a", stripe_customer_id: "cus_A", status: null,
    currency: null, current_period_end: null, cancel_at_period_end: false };
  s.rpc.mockImplementation(async (name: string) => ({ data: name === "billing_mode" ? "live" : true, error: null }));
  s.from.mockImplementation(() => {
    const q = { select: () => q, eq: () => q, or: () => q,
      update: (values: object) => { Object.assign(s.row, values); return q; },
      maybeSingle: async () => ({ data: s.row, error: null }) };
    return q;
  });
  fetchSpy.mockImplementation(async () => { throw new Error("unexpected mocked request"); });
  vi.stubGlobal("fetch", fetchSpy);
});
afterEach(() => {
  vi.unstubAllEnvs(); vi.unstubAllGlobals(); fetchSpy.mockReset(); s.rpc.mockReset(); s.from.mockReset();
});

describe("live checkout sales hold", () => {
  it("refuses all new or reusable checkout URLs before touching customer records or Stripe", async () => {
    for (const value of [undefined, "", "false", "TRUE", "1"]) {
      vi.stubEnv(flag, value);
      expect(await start()).toEqual({ error: "sales_held" });
    }
    expect(s.from).not.toHaveBeenCalled();
    expect(s.rpc.mock.calls.every(([name]) => name === "billing_mode")).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
  it("does not return an existing open URL if the hold closes during its line-item check", async () => {
    vi.stubEnv(flag, "true");
    fetchSpy.mockImplementation(async (input) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith("/subscriptions")) return response(list([]));
      if (path.endsWith("/checkout/sessions")) return response(list([session]));
      if (path.endsWith("/line_items")) { vi.stubEnv(flag, "false"); return response(list([{ quantity: 1, price }])); }
      throw new Error("unexpected mocked request");
    });
    expect(await start()).toEqual({ error: "unavailable" });
    expect(fetchSpy.mock.calls.every(([, init]) => init?.method !== "POST")).toBe(true);
    expect(s.rpc).toHaveBeenCalledWith("release_membership_checkout", expect.any(Object));
  });
  it("does not create a new session if the hold closes during the exact price lookup", async () => {
    vi.stubEnv(flag, "true");
    fetchSpy.mockImplementation(async (input) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith("/subscriptions") || path.endsWith("/checkout/sessions")) return response(list([]));
      if (path.includes("/prices/")) { vi.stubEnv(flag, "false"); return response(price); }
      throw new Error("unexpected mocked request");
    });
    expect(await start()).toEqual({ error: "unavailable" });
    expect(fetchSpy.mock.calls.every(([, init]) => init?.method !== "POST")).toBe(true);
    expect(s.rpc).toHaveBeenCalledWith("release_membership_checkout", expect.any(Object));
  });
  it("with deliberate opt-in returns the exact existing session or creates one when none exists", async () => {
    vi.stubEnv(flag, "true");
    let existing = true;
    fetchSpy.mockImplementation(async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith("/subscriptions")) return response(list([]));
      if (path.endsWith("/line_items")) return response(list([{ quantity: 1, price }]));
      if (path.includes("/prices/")) return response(price);
      if (path.endsWith("/checkout/sessions") && init?.method === "GET") return response(list(existing ? [session] : []));
      if (path.endsWith("/checkout/sessions") && init?.method === "POST") return response(session);
      throw new Error("unexpected mocked request");
    });
    expect(await start()).toEqual({ url: session.url });
    expect(fetchSpy.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0);
    existing = false;
    expect(await start()).toEqual({ url: session.url });
    expect(fetchSpy.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  });
  it("keeps existing member access, signed live notifications and the billing portal working while held", async () => {
    const end = Math.floor(Date.now() / 1000) + 3600;
    const sub = {
      id: "sub_fixture", livemode: true, customer: "cus_A", status: "active", metadata: { user_id: "user-a" },
      current_period_end: end, cancel_at_period_end: false, items: { data: [{ quantity: 1, price }] },
    };
    fetchSpy.mockImplementation(async (input) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith("/subscriptions")) return response(list([sub]));
      if (path.endsWith("/billing_portal/sessions")) return response({ object: "billing_portal.session", livemode: true,
        url: "https://billing.stripe.com/p/session/fixture" });
      throw new Error("unexpected mocked request");
    });
    const ctx = await billingContext();
    expect(ctx?.mode).toBe("live");
    expect(await membershipView("user-a", [{ mode: "live", status: null, currency: null, current_period_end: null, cancel_at_period_end: false }], true)).toMatchObject({ active: true, status: "active" });
    expect(await createPortal("user-a", CANONICAL_ORIGIN)).toEqual({ url: "https://billing.stripe.com/p/session/fixture" });
    const body = JSON.stringify({ id: "evt_fixture", type: "invoice.paid", livemode: true, data: { object: { customer: "cus_A" } } });
    const stamp = Math.floor(Date.now() / 1000);
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey("raw", enc.encode(webhook), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const mac = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(stamp + "." + body)))].map(b => b.toString(16).padStart(2, "0")).join("");
    const request = new Request(CANONICAL_ORIGIN + "/api/public/stripe-webhook", { method: "POST", body, headers: { "stripe-signature": "t=" + stamp + ",v1=" + mac } });
    const sync = vi.fn(async () => true), finish = vi.fn(async () => {});
    expect((await handleStripeWebhook(request, ctx?.webhookSecret ?? undefined, async () => ({
      begin: async () => "new", sync, finish, fail: async () => {},
    }), Date.now(), true)).status).toBe(200);
    expect(sync).toHaveBeenCalledWith("cus_A");
    expect(finish).toHaveBeenCalledWith("evt_fixture");
    expect(await start()).toEqual({ error: "sales_held" });
  });
});
