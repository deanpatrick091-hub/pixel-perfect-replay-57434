import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { LogOut } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";

const NAV = [
  { to: "/membership", label: "Membership" },
  { to: "/getting-started", label: "Getting started" },
  { to: "/faq", label: "FAQ" },
] as const;

/** Frame for pages anyone may open. It loads no market feed, account or balance. */
export function PublicShell({ children }: { children: ReactNode }) {
  const { user, ready } = useAuth();
  return (
    <div className="flex h-dvh flex-col">
      <a href="#bondfire-main" className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-background focus:px-4 focus:py-3 focus:text-foreground">Skip to main content</a>
      <header className="flex h-11 shrink-0 items-center gap-1 border-b border-border bg-sidebar px-2 sm:gap-4 sm:px-3">
        <Link to="/" aria-label="Bondfire" className="flex items-center gap-1.5 font-semibold tracking-tight">
          <span className="grid h-5 w-5 place-items-center rounded-sm bg-primary text-[11px] font-bold text-primary-foreground">B</span>
          <span className="hidden sm:inline">bondfire</span>
        </Link>
        <nav aria-label="Main navigation" className="flex min-w-0 items-center gap-1">
          {NAV.map((n) => (
            <Link key={n.to} to={n.to}
              className="inline-flex h-11 items-center whitespace-nowrap rounded px-1 text-xs text-muted-foreground hover:text-foreground sm:h-auto sm:px-2 sm:py-1 data-[status=active]:bg-surface-2 data-[status=active]:text-foreground">
              {n.label}
            </Link>
          ))}
        </nav>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {ready && (user
            ? <Button size="icon-xs" variant="ghost" aria-label="Sign out" onClick={() => supabase.auth.signOut()}><LogOut /></Button>
            : <Button asChild size="xs" variant="secondary"><Link to="/auth">Sign in</Link></Button>)}
        </div>
      </header>
      <main id="bondfire-main" tabIndex={-1} className="min-h-0 flex-1">{children}</main>
    </div>
  );
}
