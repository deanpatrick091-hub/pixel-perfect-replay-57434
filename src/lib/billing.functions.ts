import { createServerFn } from "@tanstack/react-start";
import { getRequestHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { QA_LOCAL_ORIGIN,qaLocalReturnAllowed } from "@/lib/billing/qa-return.server";
import { RETURN_ORIGINS, checkoutConfigured, currencyForCountry, returnOrigin } from "@/lib/billing/core";
import { billingContext, createCheckout, createPortal, membershipView } from "@/lib/billing/stripe.server";
import { workerAccessFor, workerSigning, type WorkerAccessResult } from "@/lib/billing/worker-access.server";

// The country comes from the hosting edge, which sets this header itself and overwrites any value a
// visitor sends. Nothing the page sends (language, time zone, a form field) is ever used for currency.
const billingCurrency = () => currencyForCountry(getRequestHeader("cf-ipcountry"));
// The page may say which address it is open on, but only an exact listed address is ever used.
const ReturnHint = z.object({ returnTo: z.string().max(200).optional() }).strict();
const origin = async (hint: string | undefined) => {
  const requestOrigin = getRequestHeader("origin");
  if (hint===QA_LOCAL_ORIGIN || requestOrigin===QA_LOCAL_ORIGIN) {
    // Never fall back from QA's loopback to any branded/live destination.
    const ctx=await billingContext().catch(()=>null);
    return requestOrigin===QA_LOCAL_ORIGIN && hint===QA_LOCAL_ORIGIN && qaLocalReturnAllowed(ctx?.mode??null,QA_LOCAL_ORIGIN,process.env)
      ? QA_LOCAL_ORIGIN : null;
  }
  const picked = returnOrigin([requestOrigin, hint]);
  return RETURN_ORIGINS.includes(picked) ? picked : null;
};

/** Public: which static price applies here and whether checkout is switched on. Never calls Stripe. */
export const getPlan = createServerFn({ method: "GET" }).handler(async () => {
  const ctx = await billingContext().catch(() => null);
  return { currency: billingCurrency(), configured: checkoutConfigured(ctx), mode: ctx?.mode ?? null };
});

/** The caller's own membership, read with their session; `refresh` re-checks it against Stripe. */
export const getMembership = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ refresh: z.boolean().optional() }).parse(d ?? {}))
  .handler(async ({ data, context }) => {
    const verified = await context.supabase.auth.getUser();
    if (verified.error || verified.data.user?.id !== context.userId || !verified.data.user.email_confirmed_at) throw new Error("A verified signed-in account is required.");
    const { data: row, error } = await context.supabase.from("memberships")
      .select("mode,status,currency,current_period_end,cancel_at_period_end").eq("user_id", context.userId).limit(2);
    if (error) throw new Error("Membership status is unavailable.");
    return membershipView(context.userId, row, data.refresh === true);
  });

/** The user, customer, price, currency and return pages are all decided on the server. */
export const startCheckout = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => ReturnHint.parse(d ?? {}))
  .handler(async ({ data, context }) => {
    const verified = await context.supabase.auth.getUser();
    if (verified.error || verified.data.user?.id !== context.userId || !verified.data.user.email_confirmed_at) throw new Error("A verified signed-in account is required.");
    const base = await origin(data.returnTo);
    if (!base) return { error: "unavailable" as const };
    const email = typeof context.claims["email"] === "string" ? context.claims["email"] : null;
    return createCheckout(context.userId, email, billingCurrency(), base);
  });

export const openBillingPortal = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => ReturnHint.parse(d ?? {}))
  .handler(async ({ data, context }) => {
    const verified = await context.supabase.auth.getUser();
    if (verified.error || verified.data.user?.id !== context.userId || !verified.data.user.email_confirmed_at) throw new Error("A verified signed-in account is required.");
    const base = await origin(data.returnTo);
    if (!base) return { error: "unavailable" as const };
    return createPortal(context.userId, base);
  });

/**
 * A short-lived pass for the market service, for the caller's own account only. Issued after the
 * account's email is confirmed and its membership has just been re-read from Stripe as active.
 */
export const getWorkerAccess = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<WorkerAccessResult> => {
    const verified = await context.supabase.auth.getUser();
    if (verified.error || verified.data.user?.id !== context.userId || !verified.data.user.email_confirmed_at) return { error: "membership" };
    const { data: row, error } = await context.supabase.from("memberships")
      .select("mode,status,currency,current_period_end,cancel_at_period_end").eq("user_id", context.userId).limit(2);
    if (error) return { error: "unavailable" };
    let view;
    try { view = await membershipView(context.userId, row, true); } catch { return { error: "unavailable" }; }
    // The live signing secret is used only when the trusted mode is live; test has its own secret and audience.
    const signing = workerSigning(view.mode, process.env);
    return workerAccessFor(context.userId, view, signing?.secret, Date.now(), signing?.audience);
  });
