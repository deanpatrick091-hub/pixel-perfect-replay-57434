import { useEffect, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Check } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useMembership } from "@/hooks/use-membership";
import { getPlan, openBillingPortal, startCheckout, startOwnerPilot } from "@/lib/billing.functions";
import { formatPlanPrice, isStripeHostedUrl, PLAN } from "@/lib/billing/core";

const TITLE = "Bondfire Membership | Monthly Paper Trading Access";
const DESCRIPTION = "Bondfire membership opens the markets, charts, simulated buy and sell, portfolio and P&L cards. £5.00 per month in the UK, $6.00 per month elsewhere.";

export const Route = createFileRoute("/membership")({
  validateSearch: (search: Record<string, unknown>): { checkout?: "success" | "cancelled" | "portal"; pilot?: "1" } => {
    const v = search["checkout"];
    return { ...(v === "success" || v === "cancelled" || v === "portal" ? { checkout: v } : {}), ...(String(search["pilot"]) === "1" ? { pilot: "1" as const } : {}) };
  },
  head: () => ({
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
const INCLUDED = ["Live Solana market discovery and charts", "Simulated buy and sell on those markets", "Practice portfolio, positions and fill history", "Shareable P&L cards"];

function Membership() {
  const { checkout, pilot } = Route.useSearch();
  const membership = useMembership();
  const fetchPlan = useServerFn(getPlan);
  const checkoutFn = useServerFn(startCheckout);
  const portalFn = useServerFn(openBillingPortal);
  const pilotFn = useServerFn(startOwnerPilot);
  const plan = useQuery({ queryKey: ["membership-plan"], queryFn: () => fetchPlan(), staleTime: 300_000 });
  const [busy, setBusy] = useState(false);
  const [privatePreview, setPrivatePreview] = useState(false);
  useEffect(() => { setPrivatePreview(["https://id-preview--05c8e19c-2db3-4f33-896c-0f9126c1b9fe.lovable.app","https://id-preview-1--05c8e19c-2db3-4f33-896c-0f9126c1b9fe.lovable.app"].includes(window.location.origin)); }, []);
  // Stripe's pages refuse to load inside another page, so an embedded preview opens them in a new tab on a click.
  const [link, setLink] = useState<string | null>(null);
  const { state, data, refresh } = membership;
  const signedIn = state !== "signed_out" && state !== "loading";

  // Returning from Stripe proves nothing by itself: access only follows the server's own check with Stripe.
  useEffect(() => {
    if (!checkout || !signedIn) return;
    void refresh().catch(() => {});
  }, [checkout, signedIn, refresh]);

  async function go(action: () => Promise<{ url: string } | { error: keyof typeof MESSAGES }>) {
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
  return (
    <div className="scroll-thin h-full overflow-y-auto bg-background p-4">
      <div className="mx-auto flex max-w-xl flex-col gap-4 py-4">
        <header>
          <h1 className="text-xl font-semibold tracking-tight">{PLAN.name}</h1>
          <p className="mt-1 text-sm text-muted-foreground">Access to Bondfire’s simulated Solana meme-coin paper-trading software. Every part of the app needs a signed-in account with an active membership.</p>
        </header>

        {plan.data?.mode === "test" && <p role="status" className="rounded border border-border bg-surface px-3 py-2 text-xs text-muted-foreground">Test mode. Checkout uses Stripe’s sandbox and takes no real payment.</p>}
        {checkout === "success" && <p role="status" className="rounded border border-border px-3 py-2 text-xs">{state === "active" ? "Membership confirmed." : "Checking your payment with Stripe. Access starts once it is confirmed."}</p>}
        {checkout === "cancelled" && <p role="status" className="rounded border border-border px-3 py-2 text-xs">Checkout was cancelled. You have not been charged.</p>}

        <section aria-label="Price" className="panel p-4">
          <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
            {(["gbp", "usd"] as const).map(c => (
              <div key={c} className={currency && currency !== c ? "opacity-50" : undefined}>
                <div className="num text-3xl font-semibold">{formatPlanPrice(c)}<span className="ml-1 text-sm font-normal text-muted-foreground">per month</span></div>
                <div className="text-xs text-muted-foreground">{c === "gbp" ? "United Kingdom · billed in GBP" : "United States and everywhere else · billed in USD"}</div>
              </div>
            ))}
          </div>
          <p className="mt-3 text-xs text-muted-foreground">One monthly subscription. Renews automatically every month at the same price until cancelled. No free trial. Prices are fixed per currency, not converted. A promotion code can be entered on the Stripe checkout page.</p>
          <ul className="mt-4 flex flex-col gap-1.5 text-sm">
            {INCLUDED.map(i => <li key={i} className="flex items-start gap-2"><Check aria-hidden className="mt-0.5 size-4 shrink-0 text-primary" />{i}</li>)}
          </ul>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            {state === "loading" ? <p role="status" className="text-xs text-muted-foreground">Checking membership…</p>
              : state === "signed_out" ? <><Button asChild><Link to="/auth" search={{ mode: "signup" }}>Create account to subscribe</Link></Button><Button variant="secondary" asChild><Link to="/auth">Sign in</Link></Button></>
              : state === "error" ? <Button onClick={membership.retry}>Try again</Button>
              : <>
                {state !== "active" && !(data?.status && ["past_due", "unpaid", "incomplete", "paused"].includes(data.status)) &&
                  <Button disabled={busy || !plan.data?.configured} onClick={() => void go(() => checkoutFn({ data: { returnTo: window.location.origin } }))}>
                    Subscribe{currency ? ` · ${formatPlanPrice(currency)} per month` : ""}
                  </Button>}
                {pilot === "1" && privatePreview && state === "none" && <Button disabled={busy} onClick={() => void go(() => pilotFn({ data: { returnTo: window.location.origin } }))}>Owner pilot · £0 with SLIPZ</Button>}
                {state === "active" && <Button asChild><Link to="/">Start practising</Link></Button>}
                <Button variant="secondary" disabled={busy} onClick={() => void recheck()}>Refresh membership</Button>
                {data?.status && <Button variant="secondary" disabled={busy} onClick={() => void go(() => portalFn({ data: { returnTo: window.location.origin } }))}>Manage billing</Button>}
              </>}
          </div>
          {link && <p role="status" className="mt-3 rounded border border-border px-3 py-2 text-xs">
            Stripe opens in a new tab. <a className="font-medium text-primary underline" href={link} target="_blank" rel="noopener noreferrer">Open Stripe in a new tab</a>
            {" "}When you have finished there, come back to this tab and press Refresh membership.
          </p>}
          {signedIn && state !== "active" && plan.data && !plan.data.configured && <p className="mt-2 text-xs text-muted-foreground">{plan.data.mode === "live" ? MESSAGES.sales_held : MESSAGES.not_configured}</p>}
          {state === "active" && <p className="mt-2 text-xs text-muted-foreground">Membership active{end ? data?.cancelAtPeriodEnd ? ` · ends ${end}` : ` · renews ${end}` : ""}. Cancel or update payment in Manage billing.</p>}
          {state === "lapsed" && <p className="mt-2 text-xs text-muted-foreground">Membership not active (status: {data?.status?.replace(/_/g, " ")}). Bondfire is locked until it is active again.</p>}
        </section>

        <section aria-label="What this is" className="text-xs text-muted-foreground">
          <ul className="flex list-disc flex-col gap-1 pl-4">
            <li>Educational simulation software using real market data. No real crypto is bought, sold or held, and no real order is sent.</li>
            <li>Virtual cash has no value and cannot be deposited, withdrawn, redeemed or exchanged. There are no wallets, wagers or cash prizes.</li>
            <li>Nothing here is financial advice.</li>
            <li>Practice balances and history are saved to your account. Cancelling or a failed payment locks the app but never resets them.</li>
            <li>Practice trades made in a browser before membership stay in that browser. They are not copied into your account.</li>
          </ul>
        </section>
      </div>
    </div>
  );
}
