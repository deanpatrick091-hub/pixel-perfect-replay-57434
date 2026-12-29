// Temporary owner-only checkout preflight. Never publish this module.
import { isStripeHostedUrl, PLAN_PRICE_IDS } from "./core";
export const PILOT_ORIGINS = [
  "https://id-preview--05c8e19c-2db3-4f33-896c-0f9126c1b9fe.lovable.app",
  "https://id-preview-1--05c8e19c-2db3-4f33-896c-0f9126c1b9fe.lovable.app",
] as const;
export const PILOT_TAG = "owner-slipz-20261229";
export const PILOT_PROMOTION = "promo_1Upvy0FZxqsqN3Bmg2uNZysv";
// Set to SHA-256 of the actual confirmed owner's UUID before syncing. No raw personal identifier in Git.
export const PILOT_OWNER_HASH = "c360e6446e0f7b7c432a294bd996443b1d71472d705f5359bcef8ae04045f47f";
export const pilotOrigin = (origin: string | undefined | null): origin is typeof PILOT_ORIGINS[number] =>
  PILOT_ORIGINS.some(o => o === origin);
export async function pilotOwnerAllowed(uid: string, expected = PILOT_OWNER_HASH) {
  if (!/^[a-f0-9]{64}$/.test(expected) || !/^[a-f0-9-]{36}$/i.test(uid)) return false;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(uid)));
  return Array.from(digest, v => v.toString(16).padStart(2,"0")).join("") === expected;
}
export const pilotParams = (customer: string, userId: string, origin: string): [string,string][] => [
  ["mode","subscription"], ["customer",customer], ["client_reference_id", userId],
  ["line_items[0][price]",PLAN_PRICE_IDS.live.gbp], ["line_items[0][quantity]","1"],
  ["discounts[0][promotion_code]",PILOT_PROMOTION], ["payment_method_collection","if_required"],
  ["metadata[user_id]",userId], ["metadata[pilot]",PILOT_TAG],
  ["subscription_data[metadata][user_id]",userId], ["subscription_data[metadata][pilot]",PILOT_TAG],
  ["adaptive_pricing[enabled]","false"],
  ["automatic_tax[enabled]","false"],
  ["success_url", origin + "/membership?checkout=success"],
  ["cancel_url", origin + "/membership?checkout=cancelled&pilot=1"],
];
type Json = Record<string, unknown>;
export function validPilotSession(s: Json, customer: string, userId: string, origin: string): boolean {
  const metadata = s["metadata"] as Json | undefined;
  const total = s["total_details"] as Json | undefined;
  const adaptive = s["adaptive_pricing"] as Json | undefined;
  return s["livemode"] === true && s["mode"] === "subscription" && s["status"] === "open" &&
    s["customer"] === customer && s["client_reference_id"] === userId && metadata?.["user_id"] === userId &&
    metadata?.["pilot"] === PILOT_TAG && s["currency"] === "gbp" && s["amount_subtotal"] === 500 &&
    s["amount_total"] === 0 && total?.["amount_discount"] === 500 && s["payment_method_collection"] === "if_required" &&
    s["allow_promotion_codes"] !== true && adaptive?.["enabled"] === false &&
    s["success_url"] === origin + "/membership?checkout=success" &&
    s["cancel_url"] === origin + "/membership?checkout=cancelled&pilot=1" &&
    isStripeHostedUrl(s["url"]) && String(s["url"]).startsWith("https://checkout.stripe.com/");
}
