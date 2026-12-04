// Pin the credential-bearing endpoint to its authorized origin. No redirects or third-party hosts.
export function validateHeliusCanaryEndpoint(v: string): URL | null {
  try {
    const u = new URL(v);
    const key = u.searchParams.get("api-key");
    return u.origin === "https://mainnet.helius-rpc.com" && u.pathname === "/" && !u.username && !u.password && !u.hash &&
      [...u.searchParams].length === 1 && key && /^[a-zA-Z0-9_-]{16,128}$/.test(key) ? u : null;
  } catch { return null; }
}
