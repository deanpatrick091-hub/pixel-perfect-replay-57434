import { parseRetryAfter } from "../retryAfter.ts";
import { marketId, type Market } from "../store.ts";
import type { Candle } from "../../../src/lib/market/candles.ts";

const WSOL = "So11111111111111111111111111111111111111112";
const API = "https://api.geckoterminal.com/api/v2/networks/solana/pools";
const CACHE_MAX = 150, SERIES_MAX = 120;
const FRESH_MS = 90_000, EMPTY_MS = 180_000, STALE_MS = 900_000, MIN_GAP_MS = 3_000;
const address = (v: string) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v);
type IndexMarket = Pick<Market, "id" | "kind" | "chain" | "address" | "mint" | "quoteCcy">;
type IndexedCandle = Omit<Candle, "buyVolume" | "sellVolume">;
type Snapshot = { market: string; tf: "1m" | "5m"; source: "GeckoTerminal"; quoteCcy: "SOL"; candles: IndexedCandle[]; fetchedAt: number };
type Entry = { snapshot: Snapshot; freshUntil: number };

export function indexedMarket(m: IndexMarket | undefined, id: string): m is IndexMarket {
  return !!m && m.chain === "solana" && m.quoteCcy === "SOL" &&
    (m.kind === "curve" || m.kind === "amm") && address(m.address) && address(m.mint) && m.mint !== WSOL &&
    m.id === id && id === marketId("solana", m.kind, m.address);
}

/** Exact base and SOL quote only. OHLC prices only: provider volume/counts never masquerade as verified SOL swap data. */
export function decodeIndexedMinutes(body: unknown, baseMint: string, interval: number, nowMs: number): IndexedCandle[] | null {
  if (interval !== 60 && interval !== 300) return null;
  const b = body as { meta?: { base?: { address?: string }; quote?: { address?: string } }; data?: { attributes?: { ohlcv_list?: unknown } } };
  if (b?.meta?.base?.address !== baseMint || b?.meta?.quote?.address !== WSOL) return null;
  const rows = b.data?.attributes?.ohlcv_list;
  if (!Array.isArray(rows) || rows.length > SERIES_MAX) return null;
  const seen = new Set<number>();
  const out: IndexedCandle[] = [];
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== 6 || !row.every((n) => typeof n === "number" && Number.isFinite(n))) return null;
    const [t, o, h, l, c, vol] = row;
    if (!Number.isSafeInteger(t) || t <= 0 || t % interval !== 0 || seen.has(t) || l <= 0 || l > Math.min(o, c) || h < Math.max(o, c) || vol < 0) return null;
    seen.add(t);
    // Only closed, traded buckets. Never fill quiet gaps, project prices forwards, or resample to seconds.
    if (vol > 0 && (t + interval) * 1000 <= nowMs) out.push({ t, o, h, l, c, v: 0, buys: 0, sells: 0 });
  }
  return out.sort((a, b) => a.t - b.t);
}

export function createIndexedMinutes(opts: { fetch?: typeof fetch; now?: () => number; minGapMs?: number } = {}) {
  const get = opts.fetch ?? fetch;
  const now = opts.now ?? Date.now;
  const cache = new Map<string, Entry>();
  const inflight = new Map<string, Promise<Snapshot | null>>();
  let nextStart = 0, coolingUntil = 0;
  const stats = { requests: 0, served: 0, limited: 0, refused: 0, rejected: 0, cooldownUntil: 0 };
  function hold(until: number) { stats.cooldownUntil = coolingUntil = Math.max(coolingUntil, until); }
  async function read(m: IndexMarket, tf: "1m" | "5m", key: string, old: Snapshot | null) {
    const interval = tf === "5m" ? 300 : 60;
    const u = new URL(`${API}/${m.address}/ohlcv/minute`);
    u.search = new URLSearchParams({ currency: "token", token: m.mint, aggregate: String(interval / 60),
      limit: String(SERIES_MAX), include_empty_intervals: "false" }).toString();
    stats.requests++;
    try {
      const r = await get(u, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(6_000), redirect: "error" });
      if (r.status === 429 || r.status === 403) {
        if (r.status === 429) stats.limited++; else stats.refused++;
        hold(now() + Math.max(r.status === 403 ? 180_000 : 60_000, parseRetryAfter(r.headers.get("retry-after"), now()) ?? 0));
        return old;
      }
      if (!r.ok) {
        if (r.status === 404) {
          const snapshot: Snapshot = { market: m.id, tf, source: "GeckoTerminal", quoteCcy: "SOL", candles: [], fetchedAt: now() };
          remember(key, snapshot, EMPTY_MS);
          return old ?? snapshot;
        }
        hold(now() + 15_000);
        return old;
      }
      const candles = decodeIndexedMinutes(await r.json(), m.mint, interval, now());
      if (!candles) { stats.rejected++; return old; }
      const snapshot: Snapshot = { market: m.id, tf, source: "GeckoTerminal", quoteCcy: "SOL", candles, fetchedAt: now() };
      remember(key, snapshot, candles.length ? FRESH_MS : EMPTY_MS);
      return snapshot;
    } catch { hold(now() + 15_000); return old; }
  }
  function remember(key: string, snapshot: Snapshot, ttl: number) {
    cache.delete(key);
    cache.set(key, { snapshot, freshUntil: now() + ttl });
    if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
  }
  async function minutes(m: IndexMarket | undefined, id: string, tf: string) {
    if ((tf !== "1m" && tf !== "5m") || !indexedMarket(m, id)) return null;
    const key = `${id}|${m.mint}|${tf}`;
    const at = now();
    const hit = cache.get(key);
    if (hit && at < hit.freshUntil) { stats.served++; return hit.snapshot; }
    const inProgress = inflight.get(key);
    if (inProgress) return inProgress;
    const old = hit?.snapshot && at - hit.snapshot.fetchedAt < STALE_MS ? hit.snapshot : null;
    if (at < coolingUntil || at < nextStart || inflight.size) return old;
    nextStart = at + (opts.minGapMs ?? MIN_GAP_MS);
    const p = read(m, tf, key, old).finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
  }
  return { minutes, stats };
}
