import { useEffect, useRef, type ReactNode } from "react";
import { useMembership, type MembershipState } from "@/hooks/use-membership";
import { useWorkerAccess } from "@/hooks/use-worker-access";
import { MembershipPaywall } from "./MembershipPaywall";
import { PublicShell } from "./PublicShell";
import { MembershipLanding } from "./MembershipLanding";

/** A full page load, so a market connection opened while the membership was active cannot stay open. */
const leave = (state: MembershipState) => window.location.assign(state === "signed_out" ? "/auth" : "/membership");

/**
 * Nothing inside mounts (no app frame, feed, market, chart, portfolio or P&L) until the server
 * has confirmed that the signed-in account has an active membership. A return from checkout,
 * a query string or anything stored in the browser never counts.
 */
export function MemberGate({ children, onLapse = leave, landing = false }: { children: ReactNode; onLapse?: (state: MembershipState) => void; landing?: boolean }) {
  const { state, retry } = useMembership();
  const wasActive = useRef(false);
  useEffect(() => {
    if (state === "active") { wasActive.current = true; return; }
    if (wasActive.current && (state === "signed_out" || state === "none" || state === "lapsed" || state === "error")) {
      wasActive.current = false;
      onLapse(state);
    }
  }, [state, onLapse]);
  // The market-service pass is in place before anything inside mounts, so the feed never starts without it.
  const access = useWorkerAccess(state === "active", retry);
  if (state === "active" && access.status === "ready") return <>{children}</>;
  if (state === "active") return <PublicShell><MembershipPaywall state={access.status === "error" ? "error" : "loading"} onRetry={access.retry} /></PublicShell>;
  if (landing) return <MembershipLanding state={state} onRetry={retry} />;
  return <PublicShell><MembershipPaywall state={state} onRetry={retry} /></PublicShell>;
}
