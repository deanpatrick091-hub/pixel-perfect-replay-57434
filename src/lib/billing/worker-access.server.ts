import type { BillingMode } from "./core";
import type { MembershipView } from "./stripe.server";

export const WORKER_AUDIENCE = "bondfire-market-worker";
/** Test passes carry their own audience and are signed with their own secret, so the live market service refuses them. */
export const WORKER_AUDIENCE_TEST = "bondfire-market-worker-test";
/**
 * The signing secret and audience for the trusted mode only. The live secret is used in live mode and
 * nowhere else; test mode needs its own, different secret. Anything else is not configured.
 */
export function workerSigning(mode: BillingMode | null, env: Record<string, string | undefined>): { secret: string; audience: string } | null {
  const live = env["MARKET_ACCESS_TOKEN_SECRET"], test = env["MARKET_ACCESS_TOKEN_SECRET_TEST"];
  const pick = mode === "live" ? live : mode === "test" ? test : undefined;
  if (!pick || pick.length < 32 || live === test) return null;
  return { secret: pick, audience: mode === "live" ? WORKER_AUDIENCE : WORKER_AUDIENCE_TEST };
}
/** Seconds a market-service pass lives. Kept under the service's 120-second limit; the app renews about every 45s. */
export const WORKER_ACCESS_TTL_S = 110;
export type WorkerAccess = { token: string; expiresAt: number; userId: string };
export type WorkerAccessResult = WorkerAccess | { error: "membership" | "not_configured" | "unavailable" };

const bytes64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");

/**
 * A short-lived signed pass for the separately hosted market service: base64url JSON
 * {sub, aud, iat, exp, nonce} + "." + base64url HMAC-SHA256 over that text with the dedicated secret.
 * It never outlives the paid period.
 */
export async function issueWorkerAccess(userId: string, membershipEnd: string, secret: string | undefined, now = Date.now(), audience: string = WORKER_AUDIENCE): Promise<WorkerAccess> {
  if (!secret || secret.length < 32 || !userId) throw new Error("Market service access unavailable.");
  const iat = Math.floor(now / 1000);
  const exp = Math.min(iat + WORKER_ACCESS_TTL_S, Math.floor(Date.parse(membershipEnd) / 1000));
  if (!Number.isFinite(exp) || exp <= iat) throw new Error("Membership expired.");
  const enc = new TextEncoder();
  const payload = bytes64(enc.encode(JSON.stringify({ sub: userId, aud: audience, iat, exp, nonce: crypto.randomUUID() })));
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = bytes64(new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(payload))));
  return { token: `${payload}.${signature}`, expiresAt: exp * 1000, userId };
}

/** `userId` is the verified session's own id and `view` a membership just re-read from Stripe for that id. */
export async function workerAccessFor(userId: string, view: Pick<MembershipView, "active" | "currentPeriodEnd">, secret: string | undefined, now = Date.now(), audience: string = WORKER_AUDIENCE): Promise<WorkerAccessResult> {
  if (!view.active || !view.currentPeriodEnd) return { error: "membership" };
  if (!secret || secret.length < 32) return { error: "not_configured" };
  try { return await issueWorkerAccess(userId, view.currentPeriodEnd, secret, now, audience); }
  catch { return { error: "membership" }; }
}
