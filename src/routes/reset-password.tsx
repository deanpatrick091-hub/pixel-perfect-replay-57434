import { useEffect, useState, type FormEvent } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";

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

  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "PASSWORD_RECOVERY" || session) setReady(true);
    });
    void supabase.auth.getSession().then(({ data: s }) => setReady(prev => prev ?? !!s.session));
    return () => data.subscription.unsubscribe();
  }, []);

  async function submit(e: FormEvent): Promise<void> {
    e.preventDefault();
    setBusy(true);
    const { error } = await supabase.auth.updateUser({ password: pw });
    setBusy(false);
    if (error) { toast.error(error.message); return; }
    toast.success("Password updated.");
    nav({ to: "/" });
  }

  return (
    <div className="grid h-full place-items-center p-4">
      <div className="panel w-full max-w-sm p-5">
        <h1 className="mb-4 font-semibold">Choose a new password</h1>
        {ready === null ? <p role="status" className="text-xs text-muted-foreground">Checking your reset link…</p>
          : !ready ? <p className="text-xs text-muted-foreground">This page opens from the reset link in your email. <Link to="/auth" className="underline">Back to sign in</Link></p>
          : <form onSubmit={submit} className="flex flex-col gap-2">
            <input className="rounded border border-input bg-background px-2 py-2 text-sm" type="password" required minLength={6} aria-label="New password" placeholder="New password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" />
            <Button type="submit" disabled={busy}>Save password</Button>
          </form>}
      </div>
    </div>
  );
}
