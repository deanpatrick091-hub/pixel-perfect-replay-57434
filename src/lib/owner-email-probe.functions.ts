import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/** Temporary private preview operation — no generic address, body, attachment or key accepted. */
export const ownerEmailProbe = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ action: z.enum(["check", "confirm-one-owner-test-email"]) }).strict().parse(d))
  .handler(async ({ context, data }) => {
    const verified = await context.supabase.auth.getUser();
    if (verified.error || !verified.data.user) return "unavailable" as const;
    const { runOwnerProbe } = await import("@/lib/email-templates/owner-probe.server");
    return runOwnerProbe(getRequest(), process.env, context.userId, verified.data.user, data.action,
      async (template, recipient, options) => (await import("@/lib/email-templates/send-email")).sendTemplateEmail(template, recipient, options));
  });


// Read-only diagnostics: never invokes the sender and never discloses secret values.
export const ownerEmailProbeDiagnostics = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const verified = await context.supabase.auth.getUser();
    if (verified.error || !verified.data.user) return null;
    const { diagnoseOwnerProbe } = await import("@/lib/email-templates/owner-probe.server");
    return diagnoseOwnerProbe(getRequest(), process.env, context.userId, verified.data.user);
  });
