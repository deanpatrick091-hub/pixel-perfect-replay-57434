import { createHash, timingSafeEqual } from "node:crypto";
import type { SendTemplateEmailOptions, SendTemplateEmailResult } from "./send-email";

export const PREVIEW = "https://id-preview--05c8e19c-2db3-4f33-896c-0f9126c1b9fe.lovable.app";
export const PROBE_KEY = "bondfire-owner-delivery-probe-20261230-v1";
export const CONFIRMATION = "confirm-one-owner-test-email";
export const ATTACHMENT = "BONDFIRE TEST — email delivery attachment. No subscription, payment, charge, or billing document.\n";

type Identity = { id: string; email?: string; email_confirmed_at?: string; };
type Sender = (template: string, recipient: string, options: SendTemplateEmailOptions) => Promise<SendTemplateEmailResult>;
type Environment = Record<string, string | undefined>;
type Result = "unavailable" | "ready" | "accepted" | "not_sent" | "attempted";

/**
 * Read-only check, returning booleans only. Requires the exact browser Origin,
 * authenticated confirmed owner and hash pin. Unlike the send gate this may
 * diagnose a rewritten request URL, but it never makes that request sendable.
 * No actual address, URL, UUID, hash, key or provider response leaves the server.
 */
export function diagnoseOwnerProbe(request: Request, env: Environment, userId: string, user: Identity | null) {
  if (request.method !== "POST" || request.headers.get("origin") !== PREVIEW) return null;
  if (!user || user.id !== userId || !user.email_confirmed_at || !user.email) return null;
  const hash = env["BONDFIRE_OWNER_EMAIL_TEST_UUID_SHA256"];
  if (!hash || !/^[a-f0-9]{64}$/.test(hash)) return null;
  if (!timingSafeEqual(Buffer.from(hash, "hex"), createHash("sha256").update(user.id).digest())) return null;
  const recipient = env["BONDFIRE_OWNER_EMAIL_TEST_RECIPIENT"];
  return {
    exactRequestOrigin: new URL(request.url).origin === PREVIEW,
    enabled: env["BONDFIRE_OWNER_EMAIL_TEST_ENABLED"] === "once-20261230-v1",
    recipientConfigured: !!recipient && /^[^\s,@;<>]+@[^\s,@;<>]+\.[^\s,@;<>]+$/.test(recipient),
    emailServiceConfigured: !!env["LOVABLE_API_KEY"],
  };
}

export function probeRecipient(request: Request, env: Environment, userId: string, user: Identity | null): string | null {
  // Both the server's actual request origin and the browser's Origin must match, never a returnTo hint.
  if (request.method !== "POST" || new URL(request.url).origin !== PREVIEW || request.headers.get("origin") !== PREVIEW) return null;
  if (env["BONDFIRE_OWNER_EMAIL_TEST_ENABLED"] !== "once-20261230-v1") return null;
  if (!user || user.id !== userId || !user.email_confirmed_at || !user.email) return null;
  const hash = env["BONDFIRE_OWNER_EMAIL_TEST_UUID_SHA256"];
  if (!hash || !/^[a-f0-9]{64}$/.test(hash)) return null;
  if (!timingSafeEqual(Buffer.from(hash, "hex"), createHash("sha256").update(user.id).digest())) return null;
  const recipient = env["BONDFIRE_OWNER_EMAIL_TEST_RECIPIENT"];
  // Explicitly approved single recipient is fixed in server configuration; never accept a browser address.
  if (!recipient || !/^[^\s,@;<>]+@[^\s,@;<>]+\.[^\s,@;<>]+$/.test(recipient)) return null;
  return recipient;
}

// One attempt per runtime; additionally the provider deduplicates across instances and restarts using
// the same fixed key. Keep this temporary action unavailable immediately after the one approved attempt.
export function createProbe() {
  let attempted = false;
  return async (request: Request, env: Environment, userId: string, user: Identity | null, action: "check" | typeof CONFIRMATION, send: Sender): Promise<Result> => {
    const recipient = probeRecipient(request, env, userId, user);
    if (!recipient) return "unavailable";
    if (attempted) return "attempted";
    if (action !== CONFIRMATION) return action === "check" ? "ready" : "unavailable";
    attempted = true;
    try {
      const result = await send("owner-delivery-probe", recipient, {
        idempotencyKey: PROBE_KEY,
        attachments: [{ filename: "bondfire-delivery-test.txt", content_type: "text/plain", content: new TextEncoder().encode(ATTACHMENT) }],
      });
      return result.sent ? "accepted" : "not_sent";
    } catch {
      // Never expose provider errors or permit an uncontrolled retry after an ambiguous outcome.
      return "not_sent";
    }
  };
}
export const runOwnerProbe = createProbe();
