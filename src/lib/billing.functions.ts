import { createServerFn } from "@tanstack/react-start";
import { getRequestHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { RETURN_ORIGINS, checkoutSalesOpen, currencyForCountry, returnOrigin } from "@/lib/billing/core";
import { billingContext, createCheckout, createPortal, membershipView } from "@/lib/billing/stripe.server";
import { workerAccessFor, workerSigning, type WorkerAccessResult } from "@/lib/billing/worker-access.server";

// The country comes from the hosting edge, which sets this header itself and overwrites any value a
// visitor sends. Nothing the page sends (language, time zone, a form field) is ever used for currency.
const billingCurrency = () => currencyForCountry(getRequestHeader("cf-ipcountry"));
// The page may say which address it is open on, but only an exact listed address is ever used.
const ReturnHint = z.object({ returnTo: z.string().max(200).optional() }).strict();
const origin = (hint: string | undefined) => {
  const picked = returnOrigin([getRequestHeader("origin"), hint]);
  return RETURN_ORIGINS.includes(picked) ? picked : null;
};

/** Public: which static price applies here and whether checkout is switched on. Never calls Stripe. */
export const getPlan = createServerFn({ method: "GET" }).handler(async () => {
  const ctx = await billingContext().catch(() => null);
  return { currency: billingCurrency(), configured: checkoutSalesOpen(ctx, process.env["BILLING_LIVE_CHECKOUT_OPEN"]), mode: ctx?.mode ?? null };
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
    const base = origin(data.returnTo);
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
    const base = origin(data.returnTo);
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

// Temporary owner-only pilot, never published. Verified session, exact preview origin and
// a server-only hashed account allowlist, with the public checkout hold still closed.
export const startOwnerPilot = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => ReturnHint.parse(d ?? {}))
  .handler(async ({ data, context }) => {
    const verified = await context.supabase.auth.getUser();
    if (verified.error || verified.data.user?.id !== context.userId || !verified.data.user.email_confirmed_at ||
        !verified.data.user.email || !data.returnTo || getRequestHeader("origin") !== data.returnTo) return { error: "unavailable" as const };
    const { createOwnerPilotCheckout } = await import("@/lib/billing/stripe.server");
    return createOwnerPilotCheckout(context.userId, verified.data.user.email, data.returnTo);
  });
