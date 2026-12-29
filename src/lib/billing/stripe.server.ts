import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  BLOCKS_NEW_CHECKOUT, STRIPE_API_VERSION, checkoutIdempotencyKey, checkoutParams, hasAccess, isPlanPrice, isReusableSession,
  PLAN_PRICE_IDS, billingCredentials, checkoutConfigured, checkoutSalesOpen, billingReturnAllowed, isStripeHostedUrl, parseBillingMode, pickSubscription, type BillingCredentials, type BillingMode, type PlanCurrency,
} from "./core";

const API = "https://api.stripe.com/v1";
/**
 * The mode is read from this backend's own switch, which only the service role can read or change.
 * Nothing in the request (host, origin, headers, body) and no environment value alone can choose it.
 * null = billing is off (disabled, or this mode's key is missing or of the wrong kind).
 */
export async function billingContext(): Promise<BillingCredentials | null> {
  const { data, error } = await supabaseAdmin.rpc("billing_mode");
  if (error) throw new Error("billing_mode_unavailable");
  return billingCredentials(parseBillingMode(data), process.env);
}

/** Reject stale in-flight billing operations when a trusted deployment switch has changed. */
async function contextIsCurrent(ctx: BillingCredentials): Promise<boolean> {
  const fresh = await billingContext();
  return fresh?.mode === ctx.mode && fresh.key === ctx.key && fresh.webhookSecret === ctx.webhookSecret;
}

type Json = Record<string, unknown>;
async function stripe(ctx: BillingCredentials, method: "GET" | "POST", path: string, params?: [string, string][], idempotencyKey?: string): Promise<Json> {
  const query = params ? new URLSearchParams(params).toString() : "";
  const res = await fetch(`${API}${path}${method === "GET" && query ? `?${query}` : ""}`, {
    method, signal: AbortSignal.timeout(10000),
    headers: {
      Authorization: `Bearer ${ctx.key}`, "Stripe-Version": STRIPE_API_VERSION,
      ...(method === "POST" ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
      ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
    },
    ...(method === "POST" ? { body: query } : {}),
  });
  const json = (await res.json().catch(() => null)) as Json | null;
  if (!res.ok || !json) {
    const error = json?.["error"] as Json | undefined;
    console.error("[billing] Stripe request failed", method, path, res.status, error?.["code"] ?? error?.["type"] ?? "");
    throw new Error("stripe_request_failed");
  }
  // Every Stripe object must be of the trusted mode. Lists carry no flag; their items are checked one by one.
  const live = ctx.mode === "live";
  if (json["object"] === "list" ? json["livemode"] !== undefined && json["livemode"] !== live : json["livemode"] !== live) throw new Error("wrong_mode_refused");
  return json;
}
const list = (j: Json): unknown[] => (Array.isArray(j["data"]) ? j["data"] : []);

export type MembershipView = {
  configured: boolean; mode: BillingMode | null; active: boolean; status: string | null; currency: string | null;
  currentPeriodEnd: string | null; cancelAtPeriodEnd: boolean;
};

async function customerRow(userId: string, mode: BillingMode) {
  const { data, error } = await supabaseAdmin.from("memberships").select("*").eq("mode", mode).eq("user_id", userId).maybeSingle();
  if (error) throw new Error("membership_read_failed");
  return data;
}

/** Re-reads the user's subscriptions from Stripe and stores the result. Stripe is the source of truth. */
export async function syncMembership(userId: string, ctx: BillingCredentials) {
  const row = await customerRow(userId, ctx.mode);
  if (!row) return row;
  // Stamp the read before asking Stripe, so a slower, older read can never overwrite a newer one.
  const observedAt = new Date().toISOString();
  const subs = await stripe(ctx, "GET", "/subscriptions", [["customer", row.stripe_customer_id], ["status", "all"], ["limit", "100"]]);
  if (subs["has_more"] === true) throw new Error("subscription_list_incomplete");
  const best = pickSubscription(list(subs), userId, row.stripe_customer_id, ctx.mode);
  const { data, error } = await supabaseAdmin.from("memberships").update({
    stripe_subscription_id: best?.subscriptionId ?? null, status: best?.status ?? null, currency: best?.currency ?? null,
    current_period_end: best?.currentPeriodEnd != null ? new Date(best.currentPeriodEnd * 1000).toISOString() : null,
    cancel_at_period_end: best?.cancelAtPeriodEnd ?? false, synced_at: observedAt,
  }).eq("mode", ctx.mode).eq("user_id", userId).or(`synced_at.is.null,synced_at.lte."${observedAt}"`).select("*").maybeSingle();
  if (error) throw new Error("membership_write_failed");
  return data ?? customerRow(userId, ctx.mode);
}

export async function syncCustomer(customerId: string, ctx: BillingCredentials) {
  const { data, error } = await supabaseAdmin.from("memberships").select("user_id").eq("mode", ctx.mode).eq("stripe_customer_id", customerId).maybeSingle();
  if (error) throw new Error("membership_read_failed");
  if (data) await syncMembership(data.user_id, ctx);
  return !!data;
}

export type MembershipRow = { mode: string; status: string | null; currency: string | null; current_period_end: string | null; cancel_at_period_end: boolean };
/**
 * `rows` are the caller's own rows (test and/or live), read with their session, never a client value.
 * Only the row of the trusted mode counts; with billing off nothing is active.
 */
export async function membershipView(userId: string, rows: MembershipRow[] | null, _refresh: boolean): Promise<MembershipView> {
  const ctx = await billingContext();
  const configured = ctx !== null;
  let current: MembershipRow | null = ctx ? rows?.find(r => r.mode === ctx.mode) ?? null : null;
  // Every gate/action asks Stripe for current status. A failed read never unlocks from cached status.
  if (ctx && current) current = await syncMembership(userId, ctx);
  if (ctx && (!await contextIsCurrent(ctx) || (current && current.mode !== ctx.mode))) current = null;
  return {
    configured, mode: ctx?.mode ?? null, status: current?.status ?? null, currency: current?.currency ?? null,
    currentPeriodEnd: current?.current_period_end ?? null, cancelAtPeriodEnd: current?.cancel_at_period_end ?? false,
    active: configured && hasAccess(current ? { status: current.status, currentPeriodEnd: current.current_period_end } : null),
  };
}

async function ensureCustomer(ctx: BillingCredentials, userId: string, email: string | null) {
  const existing = await customerRow(userId, ctx.mode);
  if (existing) return existing.stripe_customer_id;
  const params: [string, string][] = [["metadata[user_id]", userId]];
  if (email) params.push(["email", email]);
  // The idempotency key makes concurrent first checkouts resolve to one Stripe customer.
  const customer = await stripe(ctx, "POST", "/customers", params, `bondfire-customer-${userId}`);
  const id = customer["id"];
  if (typeof id !== "string") throw new Error("stripe_request_failed");
  await supabaseAdmin.from("memberships").upsert({ mode: ctx.mode, user_id: userId, stripe_customer_id: id }, { onConflict: "mode,user_id", ignoreDuplicates: true });
  const saved = await customerRow(userId, ctx.mode);
  if (!saved) throw new Error("membership_write_failed");
  return saved.stripe_customer_id;
}

export type BillingLink = { url: string } | { error: "not_configured" | "sales_held" | "already_subscribed" | "no_customer" | "unavailable" };

/** Recheck the hold at each awaited checkout stage and at both URL-return paths.
 * Other billing functions deliberately keep using contextIsCurrent, never the sales flag.
 */
async function checkoutContextIsCurrent(ctx: BillingCredentials): Promise<boolean> {
  return await contextIsCurrent(ctx) && checkoutSalesOpen(ctx, process.env["BILLING_LIVE_CHECKOUT_OPEN"]);
}

export async function createCheckout(userId: string, email: string | null, currency: PlanCurrency, origin: string): Promise<BillingLink> {
  let ctx: BillingCredentials | null;
  try { ctx = await billingContext(); } catch { return { error: "unavailable" }; }
  if (!ctx || !checkoutConfigured(ctx)) return { error: "not_configured" };
  if (!checkoutSalesOpen(ctx, process.env["BILLING_LIVE_CHECKOUT_OPEN"])) return { error: "sales_held" };
  if (!billingReturnAllowed(ctx.mode, origin)) return { error: "unavailable" };
  const mode = ctx.mode;
  const token = crypto.randomUUID();
  let locked = false;
  try {
    if (!await checkoutContextIsCurrent(ctx)) return { error: "unavailable" };
    const customer = await ensureCustomer(ctx, userId, email);
    if (!await checkoutContextIsCurrent(ctx)) return { error: "unavailable" };
    const lock = await supabaseAdmin.rpc("acquire_membership_checkout", { p_user_id: userId, p_token: token });
    if (lock.error || !lock.data) return { error: "unavailable" };
    locked = true;
    if (!await checkoutContextIsCurrent(ctx)) return { error: "unavailable" };
    const synced = await syncMembership(userId, ctx);
    if (synced?.status && BLOCKS_NEW_CHECKOUT.has(synced.status)) return { error: "already_subscribed" };
    // Reuse an open checkout instead of starting a second one that could create a duplicate subscription.
    // An open checkout made with any other settings is closed first, so it can never be completed later.
    const openList = await stripe(ctx, "GET", "/checkout/sessions", [["customer", customer], ["status", "open"], ["limit", "100"]]);
    if (openList["has_more"] === true) return { error: "unavailable" };
    const sessions = list(openList) as Json[];
    const newest = (list(await stripe(ctx, "GET", "/checkout/sessions", [["customer", customer], ["limit", "1"]])) as Json[])[0]?.["id"];
    let reuse: string | null = null;
    for (const s of sessions) {
      if (s["status"] !== "open" || typeof s["id"] !== "string") continue;
      if (!reuse && isReusableSession(s, { userId, customer, currency, origin, mode })) {
        const lines = await stripe(ctx, "GET", `/checkout/sessions/${encodeURIComponent(s["id"])}/line_items`, [["limit", "2"]]);
        const items = list(lines) as Json[];
        if (items.length === 1 && items[0]?.["quantity"] === 1 && isPlanPrice(items[0]?.["price"], currency, mode)) { reuse = s["url"] as string; continue; }
      }
      if (!await checkoutContextIsCurrent(ctx)) return { error: "unavailable" };
      await stripe(ctx, "POST", `/checkout/sessions/${encodeURIComponent(s["id"])}/expire`);
    }
    if (reuse) return await checkoutContextIsCurrent(ctx) ? { url: reuse } : { error: "unavailable" };
    // The exact listed price for this mode, read back from Stripe and checked field by field.
    const price = await stripe(ctx, "GET", `/prices/${PLAN_PRICE_IDS[mode][currency]}`);
    if (!isPlanPrice(price, currency, mode) || typeof price["id"] !== "string") {
      console.error("[billing] the listed price does not match the plan for", mode, currency);
      return { error: "unavailable" };
    }
    // A retry after a timeout or crash repeats the same key, so Stripe returns the first attempt's
    // session instead of making a second one. The key changes once a newer session exists.
    const idem = checkoutIdempotencyKey({ userId, currency, priceId: price["id"], origin, latestSessionId: typeof newest === "string" ? newest : null });
    if (!await checkoutContextIsCurrent(ctx)) return { error: "unavailable" };
    const session = await stripe(ctx, "POST", "/checkout/sessions", checkoutParams({ customer, userId, priceId: price["id"], origin }), idem);
    return await checkoutContextIsCurrent(ctx) && isReusableSession(session, { userId, customer, currency, origin, mode }) ? { url: session["url"] as string } : { error: "unavailable" };
  } catch { return { error: "unavailable" }; }
  finally {
    if (locked) await supabaseAdmin.rpc("release_membership_checkout", { p_user_id: userId, p_token: token });
  }
}

export async function createPortal(userId: string, origin: string): Promise<BillingLink> {
  let ctx: BillingCredentials | null;
  try { ctx = await billingContext(); } catch { return { error: "unavailable" }; }
  if (!ctx || !checkoutConfigured(ctx)) return { error: "not_configured" };
  if (!billingReturnAllowed(ctx.mode, origin)) return { error: "unavailable" };
  try {
    const row = await customerRow(userId, ctx.mode);
    if (!row) return { error: "no_customer" };
    if (!await contextIsCurrent(ctx)) return { error: "unavailable" };
    const session = await stripe(ctx, "POST", "/billing_portal/sessions", [["customer", row.stripe_customer_id], ["return_url", `${origin}/membership?checkout=portal`]]);
    return await contextIsCurrent(ctx) && isStripeHostedUrl(session["url"]) ? { url: session["url"] } : { error: "unavailable" };
  } catch { return { error: "unavailable" }; }
}

/**
 * Records a Stripe event. It counts as handled only once `finishEvent` has run, so an event whose
 * processing failed or was cut off is processed again on Stripe's next delivery instead of being lost.
 */
export async function beginEvent(mode: BillingMode, id: string, type: string): Promise<"new" | "retry" | "done"> {
  const { error } = await supabaseAdmin.from("stripe_events").insert({ mode, id, type });
  if (!error) return "new";
  if (error.code !== "23505") throw new Error("event_write_failed");
  const { data, error: readError } = await supabaseAdmin.from("stripe_events").select("processed_at").eq("mode", mode).eq("id", id).maybeSingle();
  if (readError || !data) throw new Error("event_read_failed");
  return data.processed_at ? "done" : "retry";
}
export async function finishEvent(mode: BillingMode, id: string) {
  const { error } = await supabaseAdmin.from("stripe_events").update({ processed_at: new Date().toISOString(), last_error: null }).eq("mode", mode).eq("id", id);
  if (error) throw new Error("event_write_failed");
}
export async function failEvent(mode: BillingMode, id: string, reason: string) {
  await supabaseAdmin.from("stripe_events").update({ last_error: reason.slice(0, 200) }).eq("mode", mode).eq("id", id);
}

// Temporary private-preview pilot. No public checkout flag changes; scope is one verified account,
// one fixed GBP price, the pre-applied SLIPZ promotion, and zero due. Never publish.
export async function createOwnerPilotCheckout(userId: string, email: string, origin: string): Promise<BillingLink> {
  const { pilotOwnerAllowed, pilotOrigin, pilotParams, validPilotSession, PILOT_TAG } = await import("./owner-pilot.server");
  if (!pilotOrigin(origin) || !await pilotOwnerAllowed(userId) || !email) return { error: "unavailable" };
  let ctx: BillingCredentials | null;
  try { ctx = await billingContext(); } catch { return { error: "unavailable" }; }
  if (!ctx || ctx.mode !== "live" || !checkoutConfigured(ctx) || checkoutSalesOpen(ctx, process.env["BILLING_LIVE_CHECKOUT_OPEN"])) return { error: "sales_held" };
  const c = ctx;
  const held = async () => await contextIsCurrent(c) && !checkoutSalesOpen(c, process.env["BILLING_LIVE_CHECKOUT_OPEN"]);
  const token = crypto.randomUUID();
  let locked = false;
  try {
    if (!await held()) return { error: "unavailable" };
    const customer = await ensureCustomer(c, userId, email);
    if (!await held()) return { error: "unavailable" };
    const lock = await supabaseAdmin.rpc("acquire_membership_checkout", { p_user_id: userId, p_token: token });
    if (lock.error || !lock.data) return { error: "unavailable" };
    locked = true;
    if (!await held()) return { error: "unavailable" };
    const synced = await syncMembership(userId, c);
    if (synced?.stripe_subscription_id || synced?.status) return { error: "already_subscribed" };
    const sessions = await stripe(c, "GET", "/checkout/sessions", [["customer",customer],["limit","100"]]);
    if (sessions["has_more"] === true) return { error: "unavailable" };
    const prior = list(sessions) as Json[];
    // Exactly one session for the pilot, even if a retry follows an expired or completed session.
    if (prior.length) {
      const first = prior[0];
      if (prior.length !== 1 || !first || !validPilotSession(first,customer,userId,origin) || typeof first["id"] !== "string") return { error: "unavailable" };
      const lines = list(await stripe(c,"GET",`/checkout/sessions/${encodeURIComponent(first["id"])}/line_items`,[["limit","2"]])) as Json[];
      if (lines.length !== 1 || lines[0]?.["quantity"] !== 1 || !isPlanPrice(lines[0]?.["price"],"gbp","live")) return { error: "unavailable" };
      return await held() ? { url: first["url"] as string } : { error: "unavailable" };
    }
    const price = await stripe(c,"GET",`/prices/${PLAN_PRICE_IDS.live.gbp}`);
    if (!isPlanPrice(price,"gbp","live") || !await held()) return { error: "unavailable" };
    // Stable key prevents duplicate creates on retries. No voluntarily payable session is exposed.
    const session = await stripe(c,"POST","/checkout/sessions",pilotParams(customer,userId,origin),`bondfire-${PILOT_TAG}-${userId}`);
    return await held() && validPilotSession(session,customer,userId,origin) ? {url: session["url"] as string} : {error:"unavailable"};
  } catch { return { error: "unavailable" }; }
  finally { if (locked) await supabaseAdmin.rpc("release_membership_checkout",{p_user_id:userId,p_token:token}); }
}
