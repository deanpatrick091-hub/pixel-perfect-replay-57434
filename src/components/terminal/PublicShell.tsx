import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { toast } from "sonner";
import "./PublicShell.css";

const NAV = [
  { to: "/membership", label: "Pricing" },
  { to: "/getting-started", label: "How it works" },
  { to: "/faq", label: "FAQ" },
] as const;

/** Public-only frame. No market feed, account or balance is requested here. */
export function PublicShell({ children }: { children: ReactNode }) {
  const { user, ready } = useAuth();
  const signOut = async () => {
    const { error } = await supabase.auth.signOut();
    if (error) { toast.error("Couldn't sign out. Try again."); return; }
    window.location.assign("/");
  };
  return (
    <div className="bf-public-shell">
      <a href="#bondfire-main" className="bf-public-skip">Skip to main content</a>
      <header className="bf-public-header">
        <Link to="/" aria-label="Bondfire home" className="bf-public-brand">
          <svg aria-hidden="true" viewBox="0 0 64 64" className="bf-public-mark">
            <path d="M20 15h13c8 0 13 4.5 13 10.5 0 4.2-2.3 6.4-5.3 7.6C45 34.3 47 37.1 47 41c0 6.2-5.3 10-13 10H20V15zm8 7v8h5c3 0 4.8-1.4 4.8-4.2 0-2.4-1.8-3.8-4.8-3.8h-5zm0 15v7h6c3.2 0 4.9-1.2 4.9-3.5S37 37 34 37z" fill="currentColor" />
          </svg>
          <span>bondfire</span>
        </Link>
        <nav aria-label="Main navigation" className="bf-public-nav">
          {NAV.map(n => <Link key={n.to} to={n.to}>{n.label}</Link>)}
        </nav>
        <div className="bf-public-account">
          {ready && user
            ? <button type="button" onClick={() => void signOut()}>Sign out</button>
            : <Link to="/auth">Sign in</Link>}
        </div>
      </header>
      <main id="bondfire-main" tabIndex={-1} className="bf-public-main">{children}</main>
    </div>
  );
}
