import { formatPlanPrice, type PlanCurrency } from "./core";

/**
 * Private checkout candidate. Do not enable live purchases using this revision until the owner
 * approves the actual terms, tax treatment, refund procedure and notices, and end-to-end delivery
 * and Stripe checks pass. Change this identifier whenever the reviewed text changes.
 */
export const TERMS_VERSION = "qa-synthetic-1";
export const TERMS_SUPPORT = "qa-bondfire@example.invalid";
export const COOLING_OFF_MAILTO = "mailto:" + TERMS_SUPPORT + "?subject=Bondfire%20statutory%20cancellation%20or%20refund";
export const TERMS_ACK_LABEL = "I have read the subscription information and terms.";
export const IMMEDIATE_ACCESS_LABEL = "I expressly request that Bondfire starts supplying access immediately after my payment is confirmed. I keep my statutory cancellation rights.";

/** All figures derive from the trusted plan; no client-supplied price or invented market claim. */
export function keySubscriptionInformation(currency: PlanCurrency): readonly string[] {
  const price = formatPlanPrice(currency);
  return [
    "SYNTHETIC QA FIXTURE ONLY — NOT CUSTOMER TERMS, NOT AN OFFER.",
    "Test price " + price + " per fixture month.",
    "Synthetic 14-day cooling-off period fixture; test immediate-access request does not waive the fixture right.",
    "Synthetic receipt testing only. No real payment, support request or legal agreement.",
  ];
}

/** One durable packet: this exact content and version are displayed and sent as plain text. */
export function subscriptionInformation(currency: PlanCurrency): string {
  return [
    "SYNTHETIC TEST PACKET. NOT CUSTOMER TERMS.",
    "Revision: " + TERMS_VERSION,
    ...keySubscriptionInformation(currency),
    "This fixture must never be used on a live website or shown to customers.",
  ].join("\n");
}

/** Exact immutable versioned text needs publishing/review before the readiness flag can be set. */
export function termsConsent(a: unknown): a is { termsVersion: typeof TERMS_VERSION; termsAccepted: true; immediateAccess: true; termsCode: string } {
  if (!a || typeof a !== "object") return false;
  const v = a as Record<string, unknown>;
  return v["termsVersion"] === TERMS_VERSION && v["termsAccepted"] === true && v["immediateAccess"] === true &&
    typeof v["termsCode"] === "string" && /^[a-f0-9]{32}$/.test(v["termsCode"].trim().toLowerCase());
}
