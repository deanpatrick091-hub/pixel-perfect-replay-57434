import WebSocket from "ws";
import { createRpc, RpcForbidden, RpcLimited } from "./rpc.ts";
import { extractSwaps } from "./pumpEvents.ts";
import { extractPumpSwapSwaps, verifyPoolAccount } from "./pumpSwapEvents.ts";

const HOST = "mainnet.helius-rpc.com";
// Chain-confirmed ground truth chosen before querying Helius: no user input, no wallet operations.
const cases = [
  { chart: "BITDOWN", address: "AQnCSZ4XfGuuuE9xTB56B6NFpx9zpYjovTQnmGCv9x5f", mint: "63Zo2sSYcDh8RT4pWKtdjq1WJDC5W5ZVW4rf8ju4pump", sig: "2Hk5PCJxPvrmTDM9nVWtwoehTzyHkbLWv6UtokaRCd4NyEbVZC5JC3cBuTH4YUwJ86tGC3umf2Wq7UPviszkfygD", time: 1796403105, amm: false },
  { chart: "GOAT", address: "2Z4mXpczUr9vmvGoNXBY4h6BdgsrMeZf1vpRS6JmoEG2", mint: "5DWneVX4nvMG1fLEfaXrdkbBZi4iRW8zi4onTpM9pump", sig: "5XqHxA7QKeJeAq2EdAZH4NQcsruXyUU6oMyDu8zoGdY7gpkwE7zRMXZKmX4MsvrYmH7euaVPz7WBzwWj4L8fbiJQ", time: 1796403005, amm: true },
  { chart: "CAPYBARA", address: "3u7JGUqfjkTd5cexWjyHdESHJSPaprAQzKtFouRnPoB1", mint: "Dsa4YR4jQL8FNvyVDig5FSEVQTGWDReLsB9DuEiUpump", sig: "5SebEQEnReNGxUtaxVVhgpwPxFqRe7T6hVU7ggM4FxxMANK1ov5Voht4kCUD5CtDxogMJaA18uTAwUFdz75HAa7U", time: 1796403079, amm: false },
] as const;

export function validateHeliusCanaryEndpoint(v: string): URL | null {
  try {
    const u = new URL(v);
    const key = u.searchParams.get("api-key");
    return u.origin === `https://${HOST}` && u.pathname === "/" && !u.username && !u.password && !u.hash &&
      [...u.searchParams].length === 1 && key && /^[a-zA-Z0-9_-]{16,128}$/.test(key) ? u : null;
  } catch { return null; }
}

function probeSocket(endpoint: URL, address: string): Promise<boolean> {
  const wsUrl = new URL(endpoint);
  wsUrl.protocol = "wss:";
  return new Promise<boolean>((resolve) => {
    let s: WebSocket;
    try { s = new WebSocket(wsUrl, { followRedirects: false, handshakeTimeout: 6_000 }); } catch { resolve(false); return; }
    let done = false;
    const close = (ok: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(t);
      try { s.terminate(); } catch { /* swallow all raw provider errors */ }
      resolve(ok);
    };
    const t = setTimeout(() => close(false), 8_000);
    s.on("error", () => close(false));
    s.on("close", () => close(false));
    s.on("open", () => {
      try { s.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "logsSubscribe", params: [{ mentions: [address] }, { commitment: "confirmed" }] })); }
      catch { close(false); }
    });
    s.on("message", (data) => {
      try { const x = JSON.parse(String(data)); if (x?.id === 1) close(Number.isSafeInteger(x.result)); } catch { close(false); }
    });
  });
}

type Phase = "off" | "testing" | "failed" | "verified";
type Result = { chart: string; swaps: number; seconds: number | null };
type CanStatus = {
  state: Phase; detail: string | null; startedAt: number | null; completedAt: number | null;
  requests: number; results: Result[]; ws: boolean | null;
};

export function createHeliusCanary(deps: {
  endpoint?: string; fetch?: typeof fetch; probe?: (endpoint: URL, address: string) => Promise<boolean>; now?: () => number;
} = {}) {
  const transport = deps.fetch ?? fetch, now = deps.now ?? Date.now;
  let once: Promise<void> | null = null;
  const status: CanStatus = { state: "off", detail: null, startedAt: null, completedAt: null, requests: 0, results: [], ws: null };

  async function run() {
    if (!deps.endpoint) return;
    const u = validateHeliusCanaryEndpoint(deps.endpoint);
    if (!u) { status.state = "failed"; status.detail = "unsupported endpoint configuration"; return; }
    status.state = "testing"; status.startedAt = now();
    const rpc = createRpc({ url: u.href, maxRps: 1, maxConcurrent: 1, maxQueue: 1, timeoutMs: 7_000, transportRetries: 0,
      fetch: (input, init) => transport(input, { ...init, redirect: "error" }) });
    try {
      const txOptions = { maxSupportedTransactionVersion: 1, commitment: "finalized", encoding: "json" };
      for (const c of cases) {
        const pool = c.amm ? verifyPoolAccount(c.address, c.mint, (await rpc.rpc<{ value: unknown }>("getAccountInfo", [c.address, { commitment: "finalized", encoding: "base64" }])).value) : null;
        const tx = await rpc.rpc<any>("getTransaction", [c.sig, txOptions]);
        const r = !tx || tx.blockTime !== c.time || tx.transaction?.signatures?.[0] !== c.sig ? null :
          pool ? extractPumpSwapSwaps(tx, c.sig, pool) : extractSwaps(tx, c.sig, c.address, c.mint);
        status.results.push({ chart: c.chart, swaps: r?.swaps.length ?? 0, seconds: r?.swaps.length ? c.time : null });
      }
      status.ws = await (deps.probe ?? probeSocket)(u, cases[1].address);
      status.state = status.results.every((r) => r.swaps > 0) && status.ws ? "verified" : "failed";
      status.detail = status.state === "failed" ? "expected swap or streaming acknowledgement missing" : null;
    } catch (e) {
      status.state = "failed";
      status.detail = e instanceof RpcLimited ? "provider quota or rate limit" :
        e instanceof RpcForbidden ? "provider access refused" : "transaction or connection check failed";
    } finally {
      status.requests = rpc.stats.requests;
      status.completedAt = now();
    }
  }

  return { start: () => once ??= run(), status: () => ({ ...status, results: status.results.map((r) => ({ ...r })) }) };
}
