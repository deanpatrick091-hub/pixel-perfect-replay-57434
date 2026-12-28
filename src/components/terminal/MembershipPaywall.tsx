import { Link } from "@tanstack/react-router";
import { Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { MembershipState } from "@/hooks/use-membership";

/** Shown in place of the whole app until the server confirms a signed-in, active membership. */
export function MembershipPaywall({ state, onRetry }: { state: Exclude<MembershipState, "active">; onRetry: () => void }) {
  if (state === "loading") return <div className="grid h-full place-items-center p-6"><p role="status" className="text-xs text-muted-foreground">Checking membership…</p></div>;
  return (
    <div className="grid h-full place-items-center p-6">
      <section aria-label="Membership required" className="panel flex w-full max-w-md flex-col gap-3 p-5">
        <div className="flex items-center gap-2">
          <Lock aria-hidden className="size-4 text-primary" />
          <h1 className="text-sm font-semibold">Members only</h1>
        </div>
        <p className="text-sm text-muted-foreground">
          {state === "error" ? "We couldn’t confirm your membership, so Bondfire stays locked."
            : state === "lapsed" ? "Your membership isn’t active, so Bondfire is locked. Your practice account and history have not been changed."
            : state === "signed_out" ? "Sign in to open Bondfire. Markets, charts, paper trading and the portfolio need an active membership."
            : "This account has no active membership. Markets, charts, paper trading and the portfolio need one."}
        </p>
        <div className="flex flex-wrap gap-2">
          {state === "error" ? <Button size="sm" onClick={onRetry}>Try again</Button>
            : state === "signed_out" ? <Button asChild size="sm"><Link to="/auth">Sign in</Link></Button> : null}
          <Button asChild size="sm" variant={state === "none" || state === "lapsed" ? "default" : "secondary"}>
            <Link to="/membership">View membership</Link>
          </Button>
        </div>
      </section>
    </div>
  );
}
