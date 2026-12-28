import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { issueWorkerAccess, workerAccessFor, WORKER_ACCESS_TTL_S } from "@/lib/billing/worker-access.server";
import { FIXTURE_KEY, verifyWorkerToken } from "@/test/worker-token";
import { hasWorkerAccess, isWorkerOrigin, setWorkerAccess, workerAccessToken, workerFetch } from "./worker-access";

const WORKER = "https://bondfire-market-worker.hostless.app";
afterEach(() => { setWorkerAccess(null); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("market-service pass: issuing", () => {
  const now = 1_800_000_000_000, end = new Date(now + 20 * 86_400_000).toISOString();
  it("names the account and the service, lasts under two minutes and verifies with the dedicated key only", async () => {
    const a = await issueWorkerAccess("user-a", end, FIXTURE_KEY, now);
    expect(a.token).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    const c = await verifyWorkerToken(a.token, FIXTURE_KEY, now);
    expect(c).toMatchObject({ sub: "user-a", aud: "bondfire-market-worker", iat: now / 1000, exp: now / 1000 + WORKER_ACCESS_TTL_S });
    expect(WORKER_ACCESS_TTL_S).toBeLessThan(120);
    expect(a).toMatchObject({ userId: "user-a", expiresAt: now + WORKER_ACCESS_TTL_S * 1000 });
    expect(await verifyWorkerToken(a.token, "another-key-that-is-long-enough-000001", now)).toBeNull();
    expect(await verifyWorkerToken(a.token, FIXTURE_KEY, a.expiresAt)).toBeNull();
    const b = await issueWorkerAccess("user-a", end, FIXTURE_KEY, now);
    expect(b.token).not.toBe(a.token); // fresh nonce every time
  });
  it("cannot be re-pointed at another account or extended", async () => {
    const a = await issueWorkerAccess("user-a", end, FIXTURE_KEY, now);
    const [payload, signature] = a.token.split(".") as [string, string];
    const forged = btoa(JSON.stringify({ sub: "user-b", aud: "bondfire-market-worker", iat: now / 1000, exp: now / 1000 + 100, nonce: "n" })).replace(/=/g, "");
    expect(await verifyWorkerToken(`${forged}.${signature}`, FIXTURE_KEY, now)).toBeNull();
    expect(await verifyWorkerToken(`${payload}.${signature.slice(0, -2)}AA`, FIXTURE_KEY, now)).toBeNull();
    expect(await verifyWorkerToken(payload, FIXTURE_KEY, now)).toBeNull();
  });
  it("never outlives the paid period and is refused once it has ended", async () => {
    const soon = await issueWorkerAccess("user-a", new Date(now + 30_000).toISOString(), FIXTURE_KEY, now);
    expect(soon.expiresAt).toBe(now + 30_000);
    await expect(issueWorkerAccess("user-a", new Date(now - 1000).toISOString(), FIXTURE_KEY, now)).rejects.toThrow("expired");
    await expect(issueWorkerAccess("user-a", "not a date", FIXTURE_KEY, now)).rejects.toThrow("expired");
  });
  it("needs a dedicated key of at least 32 characters and an active, current membership", async () => {
    await expect(issueWorkerAccess("user-a", end, undefined, now)).rejects.toThrow("unavailable");
    await expect(issueWorkerAccess("user-a", end, "short-key", now)).rejects.toThrow("unavailable");
    await expect(issueWorkerAccess("", end, FIXTURE_KEY, now)).rejects.toThrow("unavailable");
    expect(await workerAccessFor("user-a", { active: false, currentPeriodEnd: end }, FIXTURE_KEY, now)).toEqual({ error: "membership" });
    expect(await workerAccessFor("user-a", { active: true, currentPeriodEnd: null }, FIXTURE_KEY, now)).toEqual({ error: "membership" });
    expect(await workerAccessFor("user-a", { active: true, currentPeriodEnd: new Date(now - 1).toISOString() }, FIXTURE_KEY, now)).toEqual({ error: "membership" });
    // A non-member learns nothing about configuration; a member without a configured key gets no pass.
    expect(await workerAccessFor("user-a", { active: false, currentPeriodEnd: end }, undefined, now)).toEqual({ error: "membership" });
    expect(await workerAccessFor("user-a", { active: true, currentPeriodEnd: end }, "short", now)).toEqual({ error: "not_configured" });
    expect(await workerAccessFor("user-a", { active: true, currentPeriodEnd: end }, FIXTURE_KEY, now)).toMatchObject({ userId: "user-a" });
  });
});

describe("market-service pass: where it may be sent", () => {
  it("fails closed without a pass and never sends one to a different origin", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response("ok"));
    vi.stubGlobal("fetch", fetchMock);
    const worker = `${WORKER}/api/snapshot`;
    expect((await workerFetch(worker)).status).toBe(401);
    setWorkerAccess({ token: "token-fixture", expiresAt: Date.now() + 5000, userId: "user" });
    expect(workerAccessToken(worker)).toBe("token-fixture");
    const urlWithSyntheticUserinfo = new URL(worker);
    urlWithSyntheticUserinfo.username = "fixture-user";
    urlWithSyntheticUserinfo.password = "fixture-only";
    for (const other of ["https://untrusted.example/api/snapshot", "https://api.dexscreener.com/latest/dex/pairs/solana/x", "https://dexscreener.com/solana/x",
      "https://api.mainnet-beta.solana.com", `${WORKER}.evil.example/api/snapshot`, "http://bondfire-market-worker.hostless.app/api/snapshot",
      "https://pixel-perfect-market-worker.onrender.com/api/snapshot", "https://bondfire-market-worker.hostless.app.evil.example/api/snapshot",
      "https://evil-bondfire-market-worker.hostless.app/api/snapshot", "https://example.com/bondfire-market-worker.hostless.app/api/snapshot", "https://bondfire-market-worker.hostless.app:444/api/snapshot",
      urlWithSyntheticUserinfo.href, "https://other-worker.onrender.com/api/snapshot", "not a url"]) {
      expect(isWorkerOrigin(other)).toBe(false);
      expect(workerAccessToken(other)).toBeNull();
      expect((await workerFetch(other)).status).toBe(401);
    }
    expect(fetchMock).not.toHaveBeenCalled();
    await workerFetch(worker);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer token-fixture");
    expect(init).toMatchObject({ redirect: "error", credentials: "omit", cache: "no-store" });
    expect(String(url)).not.toContain("token-fixture");
    setWorkerAccess({ token: "expired", expiresAt: Date.now() - 100, userId: "user" });
    expect((await workerFetch(worker)).status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("is held for one account only and is gone when cleared", () => {
    setWorkerAccess({ token: "t", expiresAt: Date.now() + 5000, userId: "user-a" });
    expect(hasWorkerAccess("user-a")).toBe(true);
    expect(hasWorkerAccess("user-b")).toBe(false);
    setWorkerAccess(null);
    expect(hasWorkerAccess("user-a")).toBe(false);
    expect(workerAccessToken(`${WORKER}/api/snapshot`)).toBeNull();
    expect(JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }) + document.cookie).not.toContain("token");
  });
});

describe("market-service pass: against a local stand-in service", () => {
  it("is accepted in the Authorization header, refused when missing, expired or revoked, and never appears in a URL", async () => {
    const seen: { url: string; auth: string | undefined }[] = [];
    const revoked = new Set<string>();
    const server = http.createServer(async (req, res) => {
      seen.push({ url: req.url ?? "", auth: req.headers.authorization });
      if (req.url === "/health") { res.writeHead(200, { "content-type": "application/json" }); res.end('{"ok":true}'); return; }
      const claims = await verifyWorkerToken(req.headers.authorization?.replace(/^Bearer /, ""));
      if (!claims || revoked.has(claims.sub)) { res.writeHead(401); res.end(); return; }
      res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ sub: claims.sub }));
    });
    await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      expect((await workerFetch(`${base}/api/snapshot`)).status).toBe(401);
      expect(seen).toHaveLength(0); // nothing left the browser without a pass
      const end = new Date(Date.now() + 86_400_000).toISOString();
      const a = await issueWorkerAccess("user-a", end, FIXTURE_KEY);
      setWorkerAccess(a);
      const ok = await workerFetch(`${base}/api/history?market=solana%3Apool%3Ax&tf=1s`);
      expect(ok.status).toBe(200);
      expect(await ok.json()).toEqual({ sub: "user-a" });
      expect((await fetch(`${base}/health`)).status).toBe(200); // the health check stays public and carries no pass
      expect(seen.at(-1)?.auth).toBeUndefined();
      // A pass signed with any other key is refused by the service.
      setWorkerAccess(await issueWorkerAccess("user-a", end, "some-other-key-that-is-long-enough-01"));
      expect((await workerFetch(`${base}/api/snapshot`)).status).toBe(401);
      // Revoked on the service side: refused even though the pass is still unexpired.
      setWorkerAccess(a); revoked.add("user-a");
      expect((await workerFetch(`${base}/api/snapshot`)).status).toBe(401);
      // Expired: the browser stops sending it at all.
      const before = seen.length;
      setWorkerAccess({ ...a, expiresAt: Date.now() - 1 });
      expect((await workerFetch(`${base}/api/snapshot`)).status).toBe(401);
      expect(seen).toHaveLength(before);
      expect(seen.every(s => !s.url.includes(a.token) && !s.url.includes("token"))).toBe(true);
    } finally { await new Promise<void>(r => server.close(() => r())); }
  });
});
