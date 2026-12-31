import type { TermsProof } from "./subscription-terms.server";

/**
 * Bondfire membership rules. Dependency-free so the server, the webhook and tests share them.
 * Amounts are static minor units per currency: no FX conversion, no client-supplied price.
 */
export const PLAN = {
  name: "Bondfire membership",
  interval: "month",
  prices: {
    gbp: { unitAmount: 500 },
    usd: { unitAmount: 600 },
  },
} as const;
export type PlanCurrency = keyof typeof PLAN.prices;

/** Billing runs in exactly one mode at a time. Test and live never share a key, a price or a record. */
export type BillingMode = "test" | "live";
export const parseBillingMode = (v: unknown): BillingMode | null => (v === "test" || v === "live" ? v : null);
export const PLAN_PRODUCT = "prod_VreyR5ZMWC2rM3";
/** The only prices that count, by exact Stripe id, per mode. */
export const PLAN_PRICE_IDS = {
  test: { gbp: "price_1UpvetJuO0lP2kCCkTIK7hKC", usd: "price_1UpvetJuO0lP2kCCaFFCshwQ" },
  live: { gbp: "price_1UpvshFZxqsqN3BmrEYAObqO", usd: "price_1UpvsgFZxqsqN3Bm8co6cO1m" },
} as const satisfies Record<BillingMode, Record<PlanCurrency, string>>;

/** UK visitors are billed in GBP; the US and everywhere else in USD. */
export const currencyForCountry = (country: string | null | undefined): PlanCurrency =>
  country?.trim().toUpperCase() === "GB" ? "gbp" : "usd";

export function formatPlanPrice(currency: PlanCurrency) {
  const amount = (PLAN.prices[currency].unitAmount / 100).toFixed(2);
  return currency === "gbp" ? `£${amount}` : `$${amount}`;
}

export const isTestKey = (key: string | undefined): key is string => !!key && /^(sk|rk)_test_[A-Za-z0-9]+$/.test(key);
export const isLiveKey = (key: string | undefined): key is string => !!key && /^(sk|rk)_live_[A-Za-z0-9]+$/.test(key);

export type BillingCredentials = { mode: BillingMode; key: string; webhookSecret: string | null };
/**
 * The key and webhook secret for the trusted mode, or null (billing off). `mode` must come from the
 * backend's own service-role-only switch. Each mode has its own settings and the key must be of that
 * mode's kind: a live key is never used in test, a test key never in live. The old STRIPE_SECRET_KEY /
 * STRIPE_WEBHOOK_SECRET names count for test only.
 */
export function billingCredentials(mode: BillingMode | null, env: Record<string, string | undefined>): BillingCredentials | null {
  const testWebhook = env["STRIPE_TEST_WEBHOOK_SECRET"] || env["STRIPE_WEBHOOK_SECRET"] || null;
  const liveWebhook = env["STRIPE_LIVE_WEBHOOK_SECRET"] || null;
  // Even an accidentally duplicated secret must not authenticate both modes.
  const sharedWebhook = !!testWebhook && testWebhook === liveWebhook;
  if (mode === "test") {
    const key = env["STRIPE_TEST_SECRET_KEY"] || env["STRIPE_SECRET_KEY"];
    return isTestKey(key) ? { mode, key, webhookSecret: sharedWebhook ? null : testWebhook } : null;
  }
  if (mode === "live") {
    const key = env["STRIPE_LIVE_SECRET_KEY"];
    return isLiveKey(key) ? { mode, key, webhookSecret: sharedWebhook ? null : liveWebhook } : null;
  }
  return null;
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : null);
export const idOf = (v: unknown): string | null => (typeof v === "string" ? v : typeof obj(v)?.["id"] === "string" ? (obj(v)!["id"] as string) : null);

/** The price Stripe returned must be exactly this mode's listed monthly price for that currency. */
export function isPlanPrice(price: unknown, currency: PlanCurrency, mode: BillingMode): boolean {
  const p = obj(price);
  const r = obj(p?.["recurring"]);
  const plan = PLAN.prices[currency];
  return !!p && !!r && p["active"] !== false && p["livemode"] === (mode === "live") && p["type"] === "recurring" &&
    p["id"] === PLAN_PRICE_IDS[mode][currency] && idOf(p["product"]) === PLAN_PRODUCT &&
    p["currency"] === currency && p["unit_amount"] === plan.unitAmount &&
    r["interval"] === PLAN.interval && r["interval_count"] === 1 && (r["usage_type"] ?? "licensed") === "licensed" &&
    r["trial_period_days"] == null;
}
const priceCurrency = (price: unknown, mode: BillingMode): PlanCurrency | null =>
  (Object.keys(PLAN.prices) as PlanCurrency[]).find(c => isPlanPrice(price, c, mode)) ?? null;

export type MembershipRecord = {
  subscriptionId: string; status: string; currency: PlanCurrency; currentPeriodEnd: number | null; cancelAtPeriodEnd: boolean;
};
const RANK: Record<string, number> = { active: 0, past_due: 1, unpaid: 2, incomplete: 3, paused: 4, canceled: 5, incomplete_expired: 6 };
/** Statuses that mean a subscription already exists and a second one must not be started. */
export const BLOCKS_NEW_CHECKOUT = new Set(["active", "trialing", "past_due", "unpaid", "incomplete", "paused"]);

/**
 * Picks the subscription that defines access. A subscription only counts when it belongs to this
 * Stripe customer, is stamped with this user's id, is in the given mode and is for that mode's price.
 */
export function pickSubscription(subscriptions: unknown[], userId: string, customerId: string, mode: BillingMode): MembershipRecord | null {
  const valid: (MembershipRecord & { created: number })[] = [];
  for (const raw of subscriptions) {
    const s = obj(raw);
    if (!s || s["livemode"] !== (mode === "live") || idOf(s["customer"]) !== customerId) continue;
    if (obj(s["metadata"])?.["user_id"] !== userId) continue;
    const items = obj(s["items"])?.["data"];
    if (!Array.isArray(items) || items.length !== 1) continue;
    const item = obj(items[0]);
    const currency = priceCurrency(item?.["price"], mode);
    const id = idOf(s);
    const status = s["status"];
    if (!currency || !id || typeof status !== "string" || (item?.["quantity"] ?? 1) !== 1) continue;
    const end = typeof s["current_period_end"] === "number" ? s["current_period_end"]
      : typeof item?.["current_period_end"] === "number" ? item["current_period_end"] : null;
    valid.push({ subscriptionId: id, status, currency, currentPeriodEnd: end,
      cancelAtPeriodEnd: s["cancel_at_period_end"] === true, created: typeof s["created"] === "number" ? s["created"] : 0 });
  }
  valid.sort((a, b) => (RANK[a.status] ?? 9) - (RANK[b.status] ?? 9) || b.created - a.created);
  const best = valid[0];
  if (!best) return null;
  const { created: _created, ...record } = best;
  return record;
}

/** Access needs a paid, current subscription. Failed payments, cancellations and expired periods stop new trades. */
export function hasAccess(m: { status: string | null; currentPeriodEnd: string | number | null } | null, now = Date.now()): boolean {
  if (!m || m.status !== "active" || m.currentPeriodEnd == null) return false;
  const end = typeof m.currentPeriodEnd === "number" ? m.currentPeriodEnd * 1000 : Date.parse(m.currentPeriodEnd);
  return Number.isFinite(end) && end > now;
}

/** The live address. Stripe return pages default to it and never point at a local or unlisted host. */
export const CANONICAL_ORIGIN = "https://bondfirecrypto.com";
/** Exact return origins: the live site, its old address, and this project's two preview hosts. No wildcards. */
export const RETURN_ORIGINS: readonly string[] = [
  CANONICAL_ORIGIN,
  "https://pixel-perfect-replay-57434.lovable.app",
  "https://id-preview--05c8e19c-2db3-4f33-896c-0f9126c1b9fe.lovable.app",
  "https://id-preview-1--05c8e19c-2db3-4f33-896c-0f9126c1b9fe.lovable.app",
];
/**
 * Picks where Stripe sends the browser back. A candidate counts only when it is exactly one of the
 * listed origins; anything else (localhost, another lovable.app host, a forged header) gets the live address.
 */
export function returnOrigin(candidates: readonly (string | null | undefined)[]): string {
  for (const c of candidates) if (typeof c === "string" && RETURN_ORIGINS.includes(c)) return c;
  return CANONICAL_ORIGIN;
}
/** The live return origin is fixed; explicit preview hosts are available only to sandbox checkout.
 * A test configuration can never accept a return URL outside the enumerated set.
 * Live checkout stays disabled until a distinct live signing secret is present.
 */
export const LIVE_RETURN_ORIGINS: readonly string[] = [CANONICAL_ORIGIN, "https://pixel-perfect-replay-57434.lovable.app"];
export function checkoutConfigured(ctx: Pick<BillingCredentials, "mode" | "webhookSecret"> | null): boolean {
  return !!ctx && (ctx.mode === "test" || !!ctx.webhookSecret?.startsWith("whsec_"));
}
/** New live sales are closed by default, independent of billing, entitlement and webhook handling.
 * Only the server-side deployment flag may open them; sandbox checkout remains available for isolated QA.
 */
export function checkoutSalesOpen(ctx: Pick<BillingCredentials, "mode" | "webhookSecret"> | null, liveSalesFlag: string | undefined): boolean {
  return checkoutConfigured(ctx) && (ctx?.mode === "test" || liveSalesFlag === "true");
}
export function billingReturnAllowed(mode: BillingMode, origin: string): boolean {
  return (mode === "live" ? LIVE_RETURN_ORIGINS : RETURN_ORIGINS).includes(origin);
}
export const checkoutUrls = (origin: string) => ({
  success: `${origin}/membership?checkout=success`, cancel: `${origin}/membership?checkout=cancelled`,
});
/** Only Stripe's own hosted pages may be opened from a billing action. */
export const isStripeHostedUrl = (url: unknown): url is string =>
  typeof url === "string" && (url.startsWith("https://checkout.stripe.com/") || url.startsWith("https://billing.stripe.com/"));
/** Stripe API version that supports turning currency conversion off per Checkout session. */
export const STRIPE_API_VERSION = "2024-11-20.acacia";

/**
 * The whole Checkout request. Every value is decided on the server: the browser supplies nothing.
 * Promotion codes are typed on Stripe's own page (never stored here), and no card is collected
 * when the first invoice total is zero. Stripe's currency conversion is off: the price is charged
 * in its own currency, exactly as listed.
 */
function proofMetadata(proof?: TermsProof): [string, string][] {
  return proof ? [
    ["terms_version", proof.version], ["terms_packet_sha256", proof.packetHash],
    ["terms_receipt_fingerprint", proof.receiptFingerprint], ["terms_receipt_window", proof.receiptWindow],
    ["immediate_service_requested", "true"],
  ] : [];
}
export function checkoutParams(a: { customer: string; userId: string; priceId: string; origin: string; proof?: TermsProof | undefined }): [string, string][] {
  const proof = proofMetadata(a.proof);
  return [
    ["mode", "subscription"], ["customer", a.customer], ["client_reference_id", a.userId],
    ["line_items[0][price]", a.priceId], ["line_items[0][quantity]", "1"],
    ["allow_promotion_codes", "true"], ["payment_method_collection", "if_required"],
    ["metadata[user_id]", a.userId], ["subscription_data[metadata][user_id]", a.userId],
    ["adaptive_pricing[enabled]", "false"],
    ...proof.map(([key, v]): [string, string] => [`metadata[${key}]`, v]),
    ...proof.map(([key, v]): [string, string] => [`subscription_data[metadata][${key}]`, v]),
    ...(a.proof ? [["expires_at", String((Number(a.proof.receiptWindow) + 4) * 1800)] as [string, string], ["custom_text[submit][message]", "Monthly subscription renews automatically until cancelled. Review the recurring amount and any promotion above. Cancel before renewal from https://bondfirecrypto.com/membership. Your separate statutory cancellation/refund rights are not waived by immediate access. Full subscription information was sent to your account email."] as [string, string]] : []),
    ["success_url", checkoutUrls(a.origin).success], ["cancel_url", checkoutUrls(a.origin).cancel],
  ];
}

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
/** Stripe-Signature check over the raw body (HMAC-SHA256 of `t.body`), with a replay window. */
export async function verifyStripeSignature(body: string, header: string | null, secret: string, nowMs = Date.now(), toleranceSec = 300) {
  if (!header || !secret) return false;
  let t: string | null = null;
  const v1: string[] = [];
  for (const part of header.split(",")) {
    const i = part.indexOf("=");
    const k = part.slice(0, i).trim(), v = part.slice(i + 1).trim();
    if (k === "t") t = v; else if (k === "v1") v1.push(v);
  }
  if (!t || !/^\d+$/.test(t) || !v1.length || Math.abs(nowMs / 1000 - Number(t)) > toleranceSec) return false;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const expected = hex(await crypto.subtle.sign("HMAC", key, enc.encode(`${t}.${body}`)));
  return v1.some(sig => safeEqual(sig, expected));
}

export const MEMBERSHIP_EVENTS = new Set([
  "checkout.session.completed", "customer.subscription.created", "customer.subscription.updated",
  "customer.subscription.deleted", "customer.subscription.paused", "customer.subscription.resumed",
  "invoice.paid", "invoice.payment_failed", "invoice.upcoming",
]);
/** The Stripe customer an event is about; the event body is never trusted for status. */
export function eventCustomer(event: unknown): string | null {
  return idOf(obj(obj(obj(event)?.["data"])?.["object"])?.["customer"]);
}

/**
 * True only for an open Checkout session that is exactly what the server would create now:
 * this user, this currency, this return address, promotion codes on, no card for a zero total,
 * and currency conversion off. Anything else is closed rather than reused.
 */
export function isReusableSession(session: unknown, a: { userId: string; customer: string; currency: PlanCurrency; origin: string; mode: BillingMode; proof?: TermsProof | undefined }): boolean {
  const s = obj(session);
  const urls = checkoutUrls(a.origin);
  return !!s && s["livemode"] === (a.mode === "live") && s["mode"] === "subscription" && s["status"] === "open" && isStripeHostedUrl(s["url"]) &&
    s["client_reference_id"] === a.userId && idOf(s["customer"]) === a.customer && s["currency"] === a.currency &&
    s["allow_promotion_codes"] === true && s["payment_method_collection"] === "if_required" &&
    obj(s["adaptive_pricing"])?.["enabled"] === false && obj(s["metadata"])?.["user_id"] === a.userId &&
    s["success_url"] === urls.success && s["cancel_url"] === urls.cancel &&
    proofMetadata(a.proof).every(([key, value]) => obj(s["metadata"])?.[key] === value) &&
    (!a.proof || s["expires_at"] === (Number(a.proof.receiptWindow) + 4) * 1800);
}
/** Same key for a retry of the same attempt; a new key once Stripe shows a newer session for the customer. */
export function checkoutIdempotencyKey(a: { userId: string; currency: PlanCurrency; priceId: string; origin: string; latestSessionId: string | null; proof?: TermsProof | undefined }): string {
  // A changed terms/receipt fingerprint can never reuse Stripe's previous idempotent result.
  const base = `bondfire-checkout-${a.userId}-${a.currency}-${a.priceId}-${RETURN_ORIGINS.indexOf(a.origin)}-${a.latestSessionId ?? "first"}`;
  return a.proof ? base + "-terms-" + a.proof.receiptFingerprint.slice(0, 40) : base;
}
