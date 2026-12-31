import { supabaseAdmin, noticeStoreReady } from "./qa-memory-db";
import {
  BLOCKS_NEW_CHECKOUT, STRIPE_API_VERSION, idOf, checkoutIdempotencyKey, checkoutParams, hasAccess, isPlanPrice, isReusableSession,
  PLAN_PRICE_IDS, billingCredentials, checkoutConfigured, billingReturnAllowed, isStripeHostedUrl, parseBillingMode, pickSubscription, type BillingCredentials, type BillingMode, type PlanCurrency,
} from "./core";
import { newCheckoutAvailable, requiresSubscriptionTerms, verifyTermsProof } from "./subscription-terms.server";

const API = "https://api.stripe.com/v1";
/**
 * The mode is read from this backend's own switch, which only the service role can read or change.
 * Nothing in the request (host, origin, headers, body) and no environment value alone can choose it.
 * null = billing is off (disabled, or this mode's key is missing or of the wrong kind).
 */
export async function billingContext(): Promise<BillingCredentials | null> {
  // TEST FIXTURE ONLY: this copy uses in-memory DB and a test-only key. No production DB import.
  if (process.env["RUN_PRIVATE_BONDFIRE_CHECKOUT_QA"] !== "1" || !process.env["STRIPE_TEST_SECRET_KEY"]?.startsWith("rk_test_")) return null;
  const { data, error } = await supabaseAdmin.rpc("billing_mode");
  if (error) throw new Error("billing_mode_unavailable");
  if (parseBillingMode(data) !== "test") return null;
  return billingCredentials("test", process.env);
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

export type BillingLink = { url: string } | { error: "not_configured" | "sales_held" | "already_subscribed" | "no_customer" | "unavailable" | "terms_required" };

/** Recheck the hold at each awaited checkout stage and at both URL-return paths.
 * Other billing functions deliberately keep using contextIsCurrent, never the sales flag.
 */
async function checkoutContextIsCurrent(ctx: BillingCredentials): Promise<boolean> {
  return await contextIsCurrent(ctx) && newCheckoutAvailable(ctx, process.env);
}

export async function createCheckout(userId: string, email: string | null, currency: PlanCurrency, origin: string, terms?: unknown): Promise<BillingLink> {
  let ctx: BillingCredentials | null;
  try { ctx = await billingContext(); } catch { return { error: "unavailable" }; }
  if (!ctx || !checkoutConfigured(ctx)) return { error: "not_configured" };
  if (!newCheckoutAvailable(ctx, process.env)) return { error: "sales_held" };
  if(requiresSubscriptionTerms(ctx.mode,process.env)&&!(await noticeStoreReady()))return {error:"sales_held"};
  const proof = requiresSubscriptionTerms(ctx.mode, process.env)
    ? await verifyTermsProof({ userId, email: email ?? "", currency, mode: ctx.mode }, terms, process.env) : null;
  if (requiresSubscriptionTerms(ctx.mode, process.env) && !proof) return { error: "terms_required" };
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
      if (idOf(s["customer"]) !== customer || s["livemode"] !== (mode === "live")) return { error: "unavailable" };
      if (s["mode"] !== "subscription") continue;
      const lines = await stripe(ctx, "GET", `/checkout/sessions/${encodeURIComponent(s["id"])}/line_items`, [["limit", "2"]]);
      if (lines["has_more"] === true) return { error: "unavailable" };
      const items = list(lines) as Json[];
      // Identify a stale Bondfire checkout by exact configured price IDs, even if a historical price has since been archived.
      // Never expire other products or ambiguous/mismatched ownership. Refuse checkout if such an ambiguous Bondfire session exists.
      const matching = items.filter(i => Object.values(PLAN_PRICE_IDS[mode]).some(id => idOf(i?.["price"]) === id));
      if (!matching.length) continue;
      if (items.length !== 1 || s["client_reference_id"] !== userId ||
          (s["metadata"] as Record<string, unknown> | null)?.["user_id"] !== userId) return { error: "unavailable" };
      if (!reuse && isReusableSession(s, { userId, customer, currency, origin, mode, proof: proof ?? undefined }) &&
          items[0]?.["quantity"] === 1 && isPlanPrice(items[0]?.["price"], currency, mode)) { reuse = s["url"] as string; continue; }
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
    const idem = checkoutIdempotencyKey({ userId, currency, priceId: price["id"], origin, latestSessionId: typeof newest === "string" ? newest : null, proof: proof ?? undefined });
    if (!await checkoutContextIsCurrent(ctx)) return { error: "unavailable" };
    const session = await stripe(ctx, "POST", "/checkout/sessions", checkoutParams({ customer, userId, priceId: price["id"], origin, proof: proof ?? undefined }), idem);
    return await checkoutContextIsCurrent(ctx) && isReusableSession(session, { userId, customer, currency, origin, mode, proof: proof ?? undefined }) ? { url: session["url"] as string } : { error: "unavailable" };
  } catch { return { error: "unavailable" }; }
  finally {
    if (locked) await supabaseAdmin.rpc("release_membership_checkout", { p_user_id: userId, p_token: token });
  }
}
