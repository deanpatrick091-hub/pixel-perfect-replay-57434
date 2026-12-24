import { createHmac, timingSafeEqual } from "node:crypto";
export const ACCESS_PROTOCOL = "bondfire-member-v1";
const AUDIENCE = "bondfire-market-worker";
const MAX_TTL_SECONDS = 120;
type Claim = { sub: string; aud: string; iat: number; exp: number; nonce: string };

/** Verifies a short-lived server-issued membership capability. Never uses a Stripe or ingest secret. */
export function verifyMemberAccess(token: unknown, key: string | undefined, now = Math.floor(Date.now() / 1000)): Claim | null {
  if (!key || key.length < 32 || typeof token !== "string" || token.length > 1024) return null;
  const parts = token.split(".");
  if (parts.length !== 2 || !parts.every(p => /^[A-Za-z0-9_-]+$/.test(p))) return null;
  const [payload, signature] = parts;
  const expected = createHmac("sha256", key).update(payload).digest("base64url");
  if (signature.length !== expected.length || !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null;
  try {
    const c = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Claim;
    if (c.aud !== AUDIENCE || typeof c.sub !== "string" || !c.sub || c.sub.length > 128 ||
        typeof c.nonce !== "string" || !c.nonce || !Number.isInteger(c.iat) || !Number.isInteger(c.exp) ||
        c.iat > now + 10 || c.exp <= now || c.exp <= c.iat || c.exp - c.iat > MAX_TTL_SECONDS) return null;
    return c;
  } catch { return null; }
}
export function bearerToken(header: string | undefined): string | null {
  return typeof header === "string" && header.startsWith("Bearer ") ? header.slice(7) : null;
}
export function socketToken(header: string | undefined): string | null {
  const parts = header?.split(",").map(x => x.trim()) ?? [];
  return parts.length === 2 && parts[0] === ACCESS_PROTOCOL ? parts[1] : null;
}

/** Public compatibility is explicit, temporary and requires a configured signing key. Default is member-only. */
export function memberGateRequired(mode: string | undefined, key: string | undefined): boolean {
  return mode !== "staged-public" || !key || key.length < 32;
}
