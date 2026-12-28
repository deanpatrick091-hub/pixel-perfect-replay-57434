/** Test-only stand-in for the market service's pass check. The key below is a public fixture, never a real secret. */
export const FIXTURE_KEY = "fixture-market-access-key-for-tests-only-0001";
const unb64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
export type Claims = { sub: string; aud: string; iat: number; exp: number; nonce: string };
export async function verifyWorkerToken(token: string | null | undefined, secret = FIXTURE_KEY, nowMs = Date.now()): Promise<Claims | null> {
  const [payload, signature, extra] = (token ?? "").split(".");
  if (!payload || !signature || extra !== undefined) return null;
  try {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    if (!(await crypto.subtle.verify("HMAC", key, unb64(signature), new TextEncoder().encode(payload)))) return null;
    const c = JSON.parse(new TextDecoder().decode(unb64(payload))) as Claims;
    const now = nowMs / 1000;
    return typeof c.sub === "string" && c.sub && c.aud === "bondfire-market-worker" && typeof c.nonce === "string" &&
      Number.isInteger(c.iat) && Number.isInteger(c.exp) && c.exp > now && c.exp <= c.iat + 120 && c.iat <= now + 5 ? c : null;
  } catch { return null; }
}
