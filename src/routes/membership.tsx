import { useEffect, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ArrowRight, Check } from "lucide-react";
import { toast } from "sonner";
import { OnboardingBrand, OnboardingFrame, OnboardingPolicies } from "@/components/onboarding/OnboardingFrame";
import { useMembership } from "@/hooks/use-membership";
import { ownerEmailProbe, ownerEmailProbeDiagnostics } from "@/lib/owner-email-probe.functions";
import { getPlan, openBillingPortal, startCheckout } from "@/lib/billing.functions";
import { BLOCKS_NEW_CHECKOUT, CANONICAL_ORIGIN, formatPlanPrice, isStripeHostedUrl, PLAN } from "@/lib/billing/core";

const TITLE = "Bondfire Membership | Monthly Paper Trading Access";
const DESCRIPTION = "Bondfire membership opens the markets, charts, simulated buy and sell, portfolio and P&L cards. £5.00 per month in the UK, $6.00 per month elsewhere.";

export const Route = createFileRoute("/membership")({
  validateSearch: (search: Record<string, unknown>): { checkout?: "success" | "cancelled" | "portal" } => {
    const v = search["checkout"];
    return v === "success" || v === "cancelled" || v === "portal" ? { checkout: v } : {};
  },
  head: () => ({
    links: [{ rel: "canonical", href: CANONICAL_ORIGIN + "/membership" }],
    meta: [
      { title: TITLE }, { name: "description", content: DESCRIPTION },
      { property: "og:title", content: TITLE }, { property: "og:description", content: DESCRIPTION },
      { property: "og:type", content: "website" }, { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Membership,
});

const MESSAGES = {
  not_configured: "Membership checkout isn’t set up yet.",
  sales_held: "New memberships aren’t open yet. Please check back shortly.",
  already_subscribed: "This account already has a membership. Use Manage billing.",
  no_customer: "This account has no billing record yet.",
  unavailable: "Billing is unavailable right now. Try again shortly.",
} as const;
const INCLUDED = ["Live Solana market discovery and professional charts", "Simulated buying and selling", "Portfolio, positions and trade history", "Real-time simulated P&L and shareable cards"];

function Membership() {
  const { checkout } = Route.useSearch();
  const membership = useMembership();
  const fetchPlan = useServerFn(getPlan);
  const checkoutFn = useServerFn(startCheckout);
  const portalFn = useServerFn(openBillingPortal);
  const plan = useQuery({ queryKey: ["membership-plan"], queryFn: () => fetchPlan(), staleTime: 0 });
  const [busy, setBusy] = useState(false);
  // Stripe's pages refuse to load inside another page, so an embedded preview opens them in a new tab on a click.
  const [link, setLink] = useState<string | null>(null);
  const { state, data, refresh } = membership;
  const probe = useServerFn(ownerEmailProbe);
  const [probeStatus, setProbeStatus] = useState<string>("unavailable");
  const [probeBusy, setProbeBusy] = useState(false);
  const diagnose = useServerFn(ownerEmailProbeDiagnostics);
  const [probeDiagnostics, setProbeDiagnostics] = useState<Awaited<ReturnType<typeof diagnose>>>(null);
  const signedIn = state !== "signed_out" && state !== "loading";

  // No send happens on mount; the authenticated availability check is limited to this preview.
  useEffect(() => {
    if (!signedIn || window.location.origin !== "https://id-preview--05c8e19c-2db3-4f33-896c-0f9126c1b9fe.lovable.app") return;
    let cancelled = false;
    void diagnose().then(result => { if (!cancelled) setProbeDiagnostics(result); }).catch(() => {});
    void probe({ data: { action: "check" } }).then(result => { if (!cancelled) setProbeStatus(result); }).catch(() => {});
    return () => { cancelled = true; setProbeStatus("unavailable"); setProbeDiagnostics(null); };
  }, [signedIn, probe, diagnose]);
  async function confirmProbe() {
    if (probeBusy || probeStatus !== "ready") return;
    setProbeBusy(true);
    setProbeStatus("attempted");
    try { setProbeStatus(await probe({ data: { action: "confirm-one-owner-test-email" } })); }
    catch { setProbeStatus("attempted"); }
    finally { setProbeBusy(false); }
  }

  // Returning from Stripe proves nothing by itself: access only follows the server's own check with Stripe.
  useEffect(() => {
    if (!checkout || !signedIn) return;
    void refresh().catch(() => {});
  }, [checkout, signedIn, refresh]);

  async function go(action: () => Promise<{ url: string } | { error: keyof typeof MESSAGES }>) {
    if (busy) return;
    setBusy(true);
    try {
      const r = await action();
      if ("url" in r) {
        if (!isStripeHostedUrl(r.url)) { toast.error(MESSAGES.unavailable); setBusy(false); return; }
        if (window.self === window.top) { window.location.assign(r.url); return; }
        setLink(r.url);
      } else toast.error(MESSAGES[r.error]);
    } catch { toast.error(MESSAGES.unavailable); }
    setBusy(false);
  }

  async function recheck() {
    if (busy) return;
    setBusy(true);
    try {
      const fresh = await refresh();
      if (fresh.active) setLink(null);
      toast(fresh.active ? "Membership confirmed with Stripe." : "Stripe shows no active membership for this account yet.");
    } catch { toast.error("Couldn’t check your membership. Try again."); }
    setBusy(false);
  }

  const currency = plan.data?.currency ?? null;
  const end = data?.currentPeriodEnd ? new Date(data.currentPeriodEnd).toLocaleDateString() : null;
  const canSubscribe = (state === "none" || state === "lapsed") &&
    !(data?.status && BLOCKS_NEW_CHECKOUT.has(data.status));
  const displayCurrencies = currency === "usd" ? (["usd", "gbp"] as const) : (["gbp", "usd"] as const);
  const primary = "bf-onboarding-action";
  const secondary = "bf-onboarding-action bf-onboarding-action--secondary";

  return (
    <OnboardingFrame wide>
      <div className="bf-onboarding-intro">
        <OnboardingBrand />
        <h1 className="bf-onboarding-title">One subscription. <span>Full access.</span></h1>
        <p className="bf-onboarding-description">Every trading tool. One membership. Practise on real Solana markets with virtual funds.</p>
      </div>

      <section className="bf-onboarding-panel" aria-labelledby="bf-membership-title">
        <div className="bf-onboarding-panel-top">
          <h2 id="bf-membership-title">{state === "active" ? "Your membership" : PLAN.name}</h2>
          <p>{state === "active" ? "Your account is ready to practise." : "Simple monthly billing. No additional tiers."}</p>
        </div>

        {plan.data?.mode === "test" && <p role="status" className="bf-onboarding-status bf-onboarding-status--top">Test mode. Checkout uses Stripe’s sandbox and takes no real payment.</p>}
        {checkout === "success" && <p role="status" className="bf-onboarding-status bf-onboarding-status--top">{state === "active" ? "Membership confirmed." : "Checking your payment with Stripe. Access starts once it is confirmed."}</p>}
        {checkout === "cancelled" && <p role="status" className="bf-onboarding-status bf-onboarding-status--top">Checkout was cancelled. You have not been charged.</p>}

        {state === "active" ? (
          <p role="status" className="bf-onboarding-status"><strong>Membership active{end ? data?.cancelAtPeriodEnd ? " · ends " + end : " · renews " + end : ""}.</strong> View your billing details, including any applied discount, and manage cancellation through Stripe.</p>
        ) : <>
          <p className="bf-onboarding-price-label">{currency ? "Your regional standard price" : "Standard monthly prices"}</p>
          <section aria-label="Price" className="bf-onboarding-prices">
            {displayCurrencies.map(c => <div key={c} className={"bf-onboarding-price" + (currency && currency !== c ? " bf-onboarding-price--other" : "")}>
              <strong>{formatPlanPrice(c)}</strong><small>/ month</small>
              <p>{c === "gbp" ? "United Kingdom · GBP" : "Other supported countries · USD"}</p>
            </div>)}
          </section>
          <p id="bf-membership-disclosure" className="bf-onboarding-disclosure">Renews automatically every month until cancelled. No free trial. Prices are fixed per currency. Review the total and any promotion in secure Stripe Checkout before confirming payment. Cancel from the billing portal.</p>
        </>}

        <div className="bf-onboarding-cta">
          {state === "loading" ? <p role="status" className="bf-onboarding-loader">Checking membership…</p>
            : state === "signed_out" ? <>
              <Link className={primary} to="/auth" search={{ mode: "signup" }} aria-describedby="bf-membership-disclosure">{plan.data?.configured ? "Create account to subscribe" : "Create account"} <ArrowRight size={17} aria-hidden="true" /></Link>
              <Link className={secondary} to="/auth">Sign in</Link>
            </>
            : state === "error" ? <button className={primary} onClick={membership.retry}>Try again</button>
            : <>
              {canSubscribe &&
                <button className={primary} aria-describedby="bf-membership-disclosure" disabled={busy || plan.isFetching || plan.isError || !plan.data?.configured} onClick={() => void go(() => checkoutFn({ data: { returnTo: window.location.origin } }))}>
                  {busy ? "Please wait…" : "Subscribe" + (currency ? " · " + formatPlanPrice(currency) + " per month" : "")} <ArrowRight size={17} aria-hidden="true" />
                </button>}
              {state === "active" && <Link className={primary} to="/">Start practising <ArrowRight size={17} aria-hidden="true" /></Link>}
              <div className="bf-onboarding-cta-group">
                {data?.status && <button className={secondary} disabled={busy} onClick={() => void go(() => portalFn({ data: { returnTo: window.location.origin } }))}>Manage billing</button>}
                <button className={secondary} disabled={busy} onClick={() => void recheck()}>Refresh membership</button>
              </div>
            </>}
        </div>
        {link && <p role="status" className="bf-onboarding-status bf-onboarding-status--bottom">Stripe opens in a new tab. <a href={link} target="_blank" rel="noopener noreferrer">Open Stripe in a new tab</a>. When you have finished there, return here and press Refresh membership.</p>}
        {state !== "active" && plan.isError && <div className="bf-onboarding-status bf-onboarding-status--bottom" role="status">Couldn’t confirm checkout availability. <button className="bf-onboarding-link" disabled={busy || plan.isFetching} onClick={() => void plan.refetch()}>Try again</button></div>}
        {state !== "active" && plan.data && !plan.data.configured && <p className="bf-onboarding-status bf-onboarding-status--bottom" role="status">{plan.data.mode === "live" ? MESSAGES.sales_held : MESSAGES.not_configured}</p>}
        {state === "lapsed" && <p className="bf-onboarding-status bf-onboarding-status--bottom">Membership not active{data?.status ? " (" + data.status.replace(/_/g, " ") + ")" : ""}. Access resumes after Stripe confirms an active subscription.</p>}
        <p className="bf-onboarding-disclosure">Practice balances, positions and fills stay saved to your account if a subscription lapses. Earlier browser-only practice history is not copied into your account.</p>
        {signedIn && probeDiagnostics && <section aria-label="Private owner email diagnostics">
          <p>Private read-only email QA · no send</p>
          <ul>{Object.entries(probeDiagnostics).map(([key, ok]) => <li key={key}>{key}: {ok ? "pass" : "fail"}</li>)}</ul>
        </section>}
        {signedIn && probeStatus !== "unavailable" && <section aria-label="Private owner email delivery test">
          <p>TEST — one email to the verified owner account. No subscription or charge.</p>
          {probeStatus === "ready" ? <button type="button" className={secondary} disabled={probeBusy} onClick={() => void confirmProbe()}>Confirm and send one test email</button> :
            <p role="status">{probeStatus === "accepted" ? "Email accepted by the delivery service. Verify receipt in the inbox." : "Test attempted. Do not retry; verify delivery status first."}</p>}
        </section>}
        <OnboardingPolicies />
      </section>
      <div className="bf-onboarding-detail">
        <ul aria-label="Included in your membership" className="bf-onboarding-feature-list">
          {INCLUDED.map(i => <li key={i}><Check size={17} aria-hidden="true" />{i}</li>)}
        </ul>
        <p className="bf-onboarding-note">All trading on Bondfire is simulated. Your subscription is a real payment for software access; virtual funds cannot be withdrawn. Not financial advice. See <Link to="/about" className="underline underline-offset-2">how the simulation works and its limitations</Link>.</p>
      </div>
    </OnboardingFrame>
  );
}
