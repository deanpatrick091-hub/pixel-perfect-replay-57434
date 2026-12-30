import { useRef, useState, type FormEvent } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { lovable } from "@/integrations/lovable/index";
import { ArrowRight } from "lucide-react";
import { OnboardingBrand, OnboardingFrame, OnboardingPassField, OnboardingPolicies } from "@/components/onboarding/OnboardingFrame";

import { utilityHead } from "@/lib/seo";

export const Route = createFileRoute("/auth")({
  validateSearch: (search: Record<string, unknown>): { mode?: "signup" } => search["mode"] === "signup" ? { mode: "signup" } : {},
  head: () => utilityHead("/auth"),
  component: AuthPage,
});

function AuthPage() {
  const nav = useNavigate();
  const { mode: initialMode } = Route.useSearch();
  const [mode, setMode] = useState<"in" | "up">(initialMode === "signup" ? "up" : "in");
  const [email, setEmail] = useState("");
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  const [show, setShow] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const emailField = useRef<HTMLInputElement>(null);

  async function submit(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (busy) return;
    setNotice(null);
    setBusy(true);
    try {
      if (mode === "up") {
        const { data, error } = await supabase.auth.signUp({ email, password: pw, options: { emailRedirectTo: window.location.origin } });
        if (error) { toast.error(error.message); return; }
        if (!data.session) {
          setNotice("Check your email to confirm your account. Then sign in to continue.");
          toast.success("Check your email to confirm your account.");
          return;
        }
      } else {
        const { error } = await supabase.auth.signInWithPassword({ email, password: pw });
        if (error) { toast.error(error.message); return; }
      }
      nav({ to: "/" });
    } catch { toast.error("Couldn’t connect to Bondfire. Please try again."); }
    finally { setBusy(false); }
  }

  // The emailed link returns to the reset page on the same address this page is open on.
  async function forgot(): Promise<void> {
    if (busy) return;
    if (!email || !emailField.current?.checkValidity()) { emailField.current?.reportValidity(); return; }
    setNotice(null);
    setBusy(true);
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: window.location.origin + "/reset-password" });
      if (error) { toast.error(error.message); return; }
      setNotice("If that email has an account, a reset link is on its way.");
      toast.success("If that email has an account, a reset link is on its way.");
    } catch { toast.error("Couldn’t request a reset link. Please try again."); }
    finally { setBusy(false); }
  }

  async function google(): Promise<void> {
    if (busy) return;
    setNotice(null);
    setBusy(true);
    try {
      const r = await lovable.auth.signInWithOAuth("google", { redirect_uri: window.location.origin });
      if (r.error) { toast.error(String(r.error.message ?? r.error)); return; }
      if (r.redirected) return;
      nav({ to: "/" });
    } catch { toast.error("Couldn’t connect to Google. Please try again."); }
    finally { setBusy(false); }
  }

  return (
    <OnboardingFrame>
      <div className="bf-onboarding-intro">
        <OnboardingBrand />
        <p className="bf-onboarding-title">{mode === "in" ? <>Welcome <span>back.</span></> : <>Start with <span>practice.</span></>}</p>
        <p className="bf-onboarding-description">Real market data. Virtual trades. Build confidence without putting trading capital on the line.</p>
        <p className="bf-onboarding-note">New accounts start with $10,000 in virtual cash. An active subscription is required for the trading terminal.</p>
      </div>
      <section className="bf-onboarding-panel" aria-labelledby="bf-auth-title">
        <div className="bf-onboarding-panel-top">
          <h1 id="bf-auth-title">{mode === "in" ? "Sign in" : "Create account"}</h1>
          <p>{mode === "in" ? "Access your practice account." : "Create your account before subscribing."}</p>
        </div>
        <button type="button" disabled={busy} onClick={() => void google()} className="bf-onboarding-action bf-onboarding-action--wide">
          <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24"><path fill="#4285F4" d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"/><path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"/><path fill="#FBBC05" d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"/><path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"/></svg>
          Continue with Google
        </button>
        <div className="bf-onboarding-divider"><span>or use email</span></div>
        {notice && <p role="status" className="bf-onboarding-status bf-onboarding-status--top">{notice}</p>}
        <form onSubmit={submit} className="bf-onboarding-form">
          <div className="bf-onboarding-field">
            <label htmlFor="bondfire-email">Email address</label>
            <input id="bondfire-email" ref={emailField} type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" disabled={busy} />
          </div>
          <OnboardingPassField id="bondfire-password" label="Password" value={pw} onChange={setPw} show={show} setShow={setShow} autoComplete={mode === "in" ? "current-password" : "new-password"} disabled={busy} />
          <button type="submit" className="bf-onboarding-action" disabled={busy}>{busy ? "Please wait…" : mode === "in" ? "Sign in" : "Create account"} <ArrowRight size={17} aria-hidden="true" /></button>
        </form>
        {mode === "in" && <button type="button" disabled={busy} className="bf-onboarding-link" onClick={() => void forgot()}>Forgot password?</button>}
        <div className="bf-onboarding-switch">
          <span>{mode === "in" ? "New to Bondfire?" : "Already have an account?"}</span>
          <button type="button" className="bf-onboarding-link" disabled={busy} onClick={() => { setMode(mode === "in" ? "up" : "in"); setNotice(null); setShow(false); }}>
            {mode === "in" ? "Create account" : "Sign in"}
          </button>
        </div>
        <OnboardingPolicies registration={mode === "up"} />
      </section>
    </OnboardingFrame>
  );
}
