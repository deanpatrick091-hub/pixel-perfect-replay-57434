import { checkoutConfigured, checkoutSalesOpen, type BillingCredentials, type BillingMode, type PlanCurrency } from "./core";
import { subscriptionInformation, TERMS_SUPPORT, TERMS_VERSION, termsConsent } from "./subscription-terms";
import { noticeTransportConfigured } from "./subscription-operations-config";

type Env = Record<string, string | undefined>;
const WINDOW_MS = 30 * 60 * 1000;
const encoder = new TextEncoder();
const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join("");
async function mac(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, encoder.encode(message)));
}
async function sha256(message: string): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", encoder.encode(message)));
}
function constantEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
export function requiresSubscriptionTerms(mode: BillingMode, env: Env): boolean {
  return mode === "live" || env["BILLING_TEST_TERMS_REQUIRED"] === "true";
}
function termsSecret(mode: BillingMode, env: Env): string | null {
  const secret = mode === "live" ? env["BILLING_TERMS_LIVE_SECRET"] : env["BILLING_TERMS_TEST_SECRET"];
  // Different secrets for live and sandbox; neither key is ever returned to a client.
  if (!secret || secret.length < 32 || (env["BILLING_TERMS_LIVE_SECRET"] && env["BILLING_TERMS_TEST_SECRET"] && env["BILLING_TERMS_LIVE_SECRET"] === env["BILLING_TERMS_TEST_SECRET"])) return null;
  return secret;
}
export function termsReady(mode: BillingMode, env: Env): boolean {
  // The exact revision must be explicitly approved after the full legal & notice process passes.
  // The candidate must fail closed even when the pre-existing sales switch is true.
  return !!termsSecret(mode, env) && !!env["LOVABLE_API_KEY"] &&
    ((mode === "test" && (env["BILLING_TEST_TERMS_REQUIRED"]!=="true" || noticeTransportConfigured(mode,env))) || (mode === "live" && env["BILLING_TERMS_REVIEWED_VERSION"] === TERMS_VERSION && env["BILLING_NOTICES_READY_VERSION"] === TERMS_VERSION && noticeTransportConfigured(mode,env)));
}
export function newCheckoutAvailable(ctx: Pick<BillingCredentials, "mode" | "webhookSecret"> | null, env: Env): boolean {
  return !!ctx && checkoutConfigured(ctx) && checkoutSalesOpen(ctx, env["BILLING_LIVE_CHECKOUT_OPEN"]) &&
    (!requiresSubscriptionTerms(ctx.mode, env) || termsReady(ctx.mode, env));
}
type Subject = { userId: string; email: string; currency: PlanCurrency; mode: BillingMode };
export type TermsProof = { version: string; packetHash: string; receiptFingerprint: string; receiptWindow: string; immediateAccess: true };
/** Exact email/account version, mode and currency are part of the MAC; no client parameters choose price. */
function basis(who: Subject, window: number) {
  return JSON.stringify(["bondfire-terms-delivery-1", who.mode, who.userId, who.email.trim().toLowerCase(), who.currency, TERMS_VERSION, window, subscriptionInformation(who.currency)]);
}
export async function makeTermsChallenge(who: Subject, env: Env, now = Date.now()) {
  const secret = termsSecret(who.mode, env);
  if (!secret || !termsReady(who.mode, env) || !who.email) return null;
  const window = Math.floor(now / WINDOW_MS);
  const bound = basis(who, window);
  return {
    code: (await mac(secret, "email-code:" + bound)).slice(0, 32),
    // At most one managed email for a single account, revision, currency and 30 minute window.
    idempotencyKey: "bondfire-terms-" + (await sha256(bound)),
    information: subscriptionInformation(who.currency),
  };
}
/** The email API accepting a send never proves delivery. Only possession of the code in the
 * personally addressed immutable message can satisfy this check. The code is not stored in Stripe. */
export async function verifyTermsProof(who: Subject, input: unknown, env: Env, now = Date.now()): Promise<TermsProof | null> {
  const secret = termsSecret(who.mode, env);
  if (!secret || !termsReady(who.mode, env) || !who.email || !termsConsent(input)) return null;
  const code = input.termsCode.trim().toLowerCase();
  const current = Math.floor(now / WINDOW_MS);
  for (const window of [current, current - 1]) {
    const bound = basis(who, window);
    if (!constantEqual(code, (await mac(secret, "email-code:" + bound)).slice(0, 32))) continue;
    return {
      version: TERMS_VERSION, packetHash: await sha256(subscriptionInformation(who.currency)),
      receiptFingerprint: await mac(secret, "receipt-fingerprint:" + bound), receiptWindow: String(window), immediateAccess: true,
    };
  }
  return null;
}
export async function requestTermsEmail(who: Subject, env: Env, send: (name: string, to: string, options: {templateData: Record<string,string>; idempotencyKey: string; replyTo: string; essential: boolean; attachments: {filename: string; content: Uint8Array; content_type: string}[]}) => Promise<{sent:boolean}>, now = Date.now()): Promise<boolean> {
  const challenge = await makeTermsChallenge(who, env, now);
  if (!challenge) return false;
  try {
    const result = await send("subscription-terms", who.email, {
      templateData: { information: challenge.information, code: challenge.code, revision: TERMS_VERSION },
      idempotencyKey: challenge.idempotencyKey,
      replyTo: TERMS_SUPPORT, essential: true,
      // An attachment preserves the exact bytes of the version whose digest is stored with Stripe.
      attachments: [{ filename: "Bondfire-subscription-information-" + TERMS_VERSION + ".txt",
        content: encoder.encode(challenge.information), content_type: "text/plain" }],
    });
    return result.sent === true;
  } catch { return false; } // Do not log code/email/PPI or expose provider errors to customers.
}
