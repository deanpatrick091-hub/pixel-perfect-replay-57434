import { useEffect, type ReactNode } from "react";
import { Link, useHydrated } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { LogOut } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useFeed } from "@/lib/feed/client";
import { usePractice } from "@/lib/practice/store";
import { fmtUsd } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { StatusDot } from "./bits";

export function usePaperAccount(enabled: boolean) {
  return useQuery({
    queryKey: ["paper-account"],
    enabled,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("my_paper_account");
      if (error) throw error;
      return data?.[0] ?? null;
    },
    refetchInterval: 15_000,
  });
}

function BalanceChip() {
  const { user, ready: authReady } = useAuth();
  const { account, ready, failure } = usePractice();
  return (
    <div className="flex items-center gap-1 sm:gap-2">
      <Link to="/portfolio" aria-label="Practice cash and portfolio"
        className="flex items-center gap-1 rounded border border-border bg-surface px-2 py-1 hover:border-primary/50">
        <span className="hidden text-[10px] text-muted-foreground sm:inline">Practice</span>
        <span className="num whitespace-nowrap text-xs font-semibold">{ready && !failure ? fmtUsd(account.cashUsd) : "—"}</span>
      </Link>
      {authReady && user && <Button size="icon-xs" variant="ghost" aria-label="Sign out" onClick={() => supabase.auth.signOut()}>
        <LogOut />
      </Button>}
    </div>
  );
}

const NAV = [
  { to: "/", label: "Discover" },
  { to: "/portfolio", label: "Portfolio" },
  { to: "/status", label: "Coverage" },
  { to: "/membership", label: "Membership" },
] as const;

export function AppShell({ children }: { children: ReactNode }) {
  const feed = useFeed();
  useEffect(() => () => feed.stop(), [feed]);
  return (
    <div className="flex h-dvh flex-col">
      <a href="#bondfire-main" className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-background focus:px-4 focus:py-3 focus:text-foreground">Skip to main content</a>
      <header className="flex h-11 shrink-0 items-center gap-1 border-b border-border bg-sidebar px-2 sm:gap-4 sm:px-3">
        <Link to="/" aria-label="Bondfire Discover" className="flex items-center gap-1.5 font-semibold tracking-tight">
          <span className="grid h-5 w-5 place-items-center rounded-sm bg-primary text-[11px] font-bold text-primary-foreground">B</span>
          <span className="hidden sm:inline">bondfire</span>
        </Link>
        <nav aria-label="Main navigation" className="flex items-center gap-1">
          {NAV.map((n) => (
            <Link
              key={n.to}
              to={n.to}
              activeOptions={{ exact: n.to === "/" }}
              className="inline-flex h-11 items-center whitespace-nowrap rounded px-1 text-xs text-muted-foreground hover:text-foreground sm:h-auto sm:px-2 sm:py-1 data-[status=active]:bg-surface-2 data-[status=active]:text-foreground"
            >
              {n.label}
            </Link>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-3">
          <Link to="/status" className="hidden sm:block"><StatusDot status={feed.status} lastAt={feed.lastMessageAt} kind={feed.setupKind} /></Link>
          <BalanceChip />
        </div>
      </header>
      <main id="bondfire-main" tabIndex={-1} className="min-h-0 flex-1">{children}</main>
    </div>
  );
}

export function SetupState() {
  const feed = useFeed();
  // The shared feed can finish checking before this route hydrates. Match
  // the server's setup text until this view has attached to the document.
  const hydrated = useHydrated();
  const checking = !hydrated || feed.status === "checking";
  const loading = checking || feed.setupKind === "waking";
  const title = loading ? "Loading markets…" : "Market data unavailable";
  return (
    <div className="grid h-full place-items-center p-6">
      <div className="panel max-w-lg p-5" role="status">
        <div className="mb-2 flex items-center gap-2">
          <span aria-hidden className={loading ? "h-2 w-2 rounded-full bg-muted-foreground pulse-dot" : "h-2 w-2 rounded-full bg-muted-foreground"} />
          <h2 className="text-sm font-semibold">{title}</h2>
        </div>
        <p className="text-sm text-muted-foreground">
          {loading ? "Markets will appear as soon as data is available." : "Check again in a moment or retry now."}
        </p>
        <div className="mt-4 flex gap-2">
          <Button size="sm" onClick={feed.retry} disabled={checking}>{checking ? "Checking…" : "Retry now"}</Button>
          <Button asChild size="sm" variant="secondary"><Link to="/status">See market coverage</Link></Button>
        </div>
      </div>
    </div>
  );
}
