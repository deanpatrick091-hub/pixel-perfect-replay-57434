import { useEffect, useState, type FormEvent } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { ArrowRight } from "lucide-react";
import { OnboardingBrand, OnboardingFrame, OnboardingPassField, OnboardingPolicies } from "@/components/onboarding/OnboardingFrame";

const TITLE = "Choose a New Password | Bondfire";
const DESCRIPTION = "Set a new password for your Bondfire account after opening the reset link from your email.";

export const Route = createFileRoute("/reset-password")({
  head: () => ({
    meta: [
      { title: TITLE }, { name: "description", content: DESCRIPTION }, { name: "robots", content: "noindex" },
      { property: "og:title", content: TITLE }, { property: "og:description", content: DESCRIPTION },
      { property: "og:type", content: "website" }, { name: "twitter:card", content: "summary" },
    ],
  }),
  component: ResetPassword,
});

function ResetPassword() {
  const nav = useNavigate();
  // Only the emailed link signs this page in; without it there is nothing to change.
  const [ready, setReady] = useState<boolean | null>(null);
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  const [show, setShow] = useState(false);

  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "PASSWORD_RECOVERY" || session) setReady(true);
    });
    void supabase.auth.getSession().then(({ data: s }) => setReady(prev => prev ?? !!s.session)).catch(() => setReady(prev => prev ?? false));
    return () => data.subscription.unsubscribe();
  }, []);

  async function submit(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (busy || !ready) return;
    setBusy(true);
    try {
      const { error } = await supabase.auth.updateUser({ password: pw });
      if (error) { toast.error(error.message); return; }
      toast.success("Password updated.");
      nav({ to: "/" });
    } catch { toast.error("Couldn’t update your password. Please try again."); }
    finally { setBusy(false); }
  }

  return (
    <OnboardingFrame>
      <div className="bf-onboarding-intro">
        <OnboardingBrand />
        <p className="bf-onboarding-title">Back in <span>control.</span></p>
        <p className="bf-onboarding-description">Choose a new password to regain access to your Bondfire account.</p>
      </div>
      <section className="bf-onboarding-panel" aria-labelledby="bf-reset-title">
        <div className="bf-onboarding-panel-top">
          <h1 id="bf-reset-title">Choose a new password</h1>
          <p>Use a unique password for this account.</p>
        </div>
        {ready === null ? <p role="status" className="bf-onboarding-loader">Checking your reset link…</p>
          : !ready ? <>
            <p className="bf-onboarding-status">Open the reset link from your email to continue. If the link has expired, return to sign in and request a new one.</p>
            <div className="bf-onboarding-cta"><Link to="/auth" className="bf-onboarding-action">Back to sign in <ArrowRight size={17} aria-hidden="true" /></Link></div>
          </>
          : <form onSubmit={submit} className="bf-onboarding-form">
            <OnboardingPassField id="bondfire-new-password" label="New password" value={pw} onChange={setPw} show={show} setShow={setShow} autoComplete="new-password" disabled={busy} />
            <button type="submit" className="bf-onboarding-action" disabled={busy}>{busy ? "Saving password…" : "Save password"}</button>
          </form>}
        <OnboardingPolicies />
      </section>
    </OnboardingFrame>
  );
}
