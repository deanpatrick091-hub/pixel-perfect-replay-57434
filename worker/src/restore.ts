import { parseRetryAfter } from "./retryAfter.ts";
import { marketId, type Market, type Store } from "./store.ts";

type Row = Record<string, unknown>;
const address = (v: unknown): v is string => typeof v === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v);
const number = (v: unknown) => typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() && Number.isFinite(Number(v)) ? Number(v) : null;
const text = (v: unknown) => typeof v === "string" ? v : null;
const date = (v: unknown) => typeof v === "string" && Number.isFinite(Date.parse(v)) ? Date.parse(v) : null;

/** Restore identity/metadata only. A DB snapshot is never evidence of a currently live executable feed. */
export function restoredMarket(value: unknown): Market | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const r = value as Row;
  if (r.chain !== "solana" || (r.kind !== "curve" && r.kind !== "amm") || !address(r.address) || !address(r.mint)) return null;
  if (r.id !== marketId(r.chain, r.kind, r.address) || typeof r.venue !== "string" || typeof r.quote_ccy !== "string") return null;
  if (r.status !== "active" && r.status !== "migrated" && r.status !== "retired") return null;
  if (r.stage !== "new" && r.stage !== "final_stretch" && r.stage !== "migrated") return null;
  return {
    id: r.id as string, chain: r.chain, kind: r.kind, address: r.address, mint: r.mint, venue: r.venue, quoteCcy: r.quote_ccy,
    name: text(r.name), symbol: text(r.symbol), imageUri: text(r.image_uri), launchedAt: date(r.launched_at) ?? date(r.updated_at) ?? 0,
    status: r.status, stage: r.stage, curveProgress: number(r.curve_progress), reserveQuote: number(r.reserve_quote), reserveBase: number(r.reserve_base), priceQuote: number(r.price_quote),
    totalSupply: number(r.total_supply), circulatingSupply: number(r.circulating_supply), liquidityUsd: number(r.liquidity_usd), liquidityAt: null,
    tradeFeed: "unavailable", quoteModel: text(r.quote_model), stateSource: text(r.state_source), stateUpdatedAt: date(r.state_updated_at),
    migratedTo: text(r.migrated_to), migratedFrom: text(r.migrated_from), lastTradeAt: null, launchSignature: null,
  };
}

/** Best-effort boot snapshot, using the same authenticated endpoint/secret as normal ingest. */
export async function restoreMarkets(store: Store, o: { url: string | null; secret: string | null; fetch?: typeof fetch; timeoutMs?: number }) {
  if (!o.url || !o.secret) return { restored: 0, skipped: 0 };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), o.timeoutMs ?? 5_000);
  try {
    const response = await (o.fetch ?? fetch)(o.url, { method: "GET", headers: { authorization: `Bearer ${o.secret}` }, signal: controller.signal, cache: "no-store" });
    if (!response.ok) throw new Error(`market restore HTTP ${response.status}`);
    const body = await response.json() as { markets?: unknown };
    if (!Array.isArray(body?.markets)) throw new Error("market restore returned an invalid snapshot");
    let restored = 0, skipped = 0;
    for (const row of body.markets.slice(0, 3_000)) {
      const m = restoredMarket(row);
      if (m && store.restoreMarket(m)) restored++; else skipped++;
    }
    return { restored, skipped };
  } finally { clearTimeout(timer); }
}

const chartId = /^solana:(curve|pool):[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const LOOKUP_TTL = 600_000, MISSING_TTL = 60_000, LOOKUP_CACHE = 400;
const columns = "id,chain,kind,address,mint,venue,quote_ccy,name,symbol,image_uri,launched_at,status,stage,total_supply,circulating_supply,migrated_to,migrated_from";

export function parsePublicMarketCatalog(raw: string | undefined): { url: URL; publicKey: string } | null {
  if (!raw) return null;
  try {
    const { url, publicKey } = JSON.parse(raw);
    const parsed = new URL(url);
    return parsed.protocol === "https:" && /^[a-z0-9]{20}\.supabase\.co$/.test(parsed.hostname) &&
      !parsed.port && parsed.pathname === "/" && !parsed.username && !parsed.password && !parsed.search && !parsed.hash &&
      typeof publicKey === "string" && /^sb_publishable_[A-Za-z0-9_-]{20,128}$/.test(publicKey)
      ? { url: parsed, publicKey } : null;
  } catch { return null; }
}

/** Old chart identities come from the existing public, RLS-protected Solana market catalogue.
 * This path cannot use admin credentials and does not hydrate executable prices or reserves. */
export function createOnDemandChartMarkets(o: { configuration: string | undefined; privateCatalog?: { url: string | null; secret: string | null }; fetch?: typeof fetch; now?: () => number }) {
  const config = parsePublicMarketCatalog(o.configuration);
  // No service-role credential on the worker. The already-authorized ingest endpoint can return one
  // exact chart identity after database public catalogue access is removed. Never send a secret to
  // another host or follow redirects; the endpoint is a static server-side setting.
  const privatePath = (() => {
    const c = o.privateCatalog;
    if (!c?.url || !c.secret || c.secret.length < 24) return null;
    try {
      const url = new URL(c.url);
      if (url.protocol !== "https:" || url.pathname !== "/api/public/worker-ingest" || url.username || url.password || url.search || url.hash) return null;
      return { url, secret: c.secret };
    } catch { return null; }
  })();
  const enabled = o.privateCatalog ? !!privatePath : !!config;
  const transport = o.fetch ?? fetch, now = o.now ?? Date.now;
  const cache = new Map<string, { value: Market | null; until: number }>();
  const inflight = new Map<string, Promise<Market | null>>();
  let nextStart = 0;
  function save(id: string, value: Market | null) {
    cache.delete(id);
    cache.set(id, { value, until: now() + (value ? LOOKUP_TTL : MISSING_TTL) });
    if (cache.size > LOOKUP_CACHE) cache.delete(cache.keys().next().value!);
    return value;
  }
  async function fetchOne(id: string) {
    if (!enabled) return null;
    try {
      const url = privatePath ? new URL(privatePath.url) : new URL("/rest/v1/markets", config!.url);
      url.search = new URLSearchParams(privatePath ? { market: id } : { id: `eq.${id}`, chain: "eq.solana", select: columns, limit: "1" }).toString();
      const headers: Record<string, string> = privatePath ? { authorization: `Bearer ${privatePath.secret}`, accept: "application/json" } : { apikey: config!.publicKey, accept: "application/json" };
      const resp = await transport(url, { method: "GET", cache: "no-store", redirect: "error",
        headers, signal: AbortSignal.timeout(4_000) });
      if (resp.status === 429 || resp.status === 403) {
        nextStart = Math.max(nextStart, now() + Math.max(60_000, parseRetryAfter(resp.headers.get("retry-after"), now()) ?? 0));
        return null;
      }
      if (!resp.ok) return null;
      const raw: unknown = await resp.json();
      const body = privatePath && raw && typeof raw === "object" && "markets" in raw ? raw.markets : raw;
      if (!Array.isArray(body) || body.length > 1) return null;
      if (!body.length) return save(id, null);
      const m = restoredMarket(body[0]);
      if (!m || m.id !== id || m.quoteCcy !== "SOL" || (m.kind === "curve" ? m.venue !== "pumpfun" : m.venue !== "pumpswap")) return null;
      return save(id, { ...m, curveProgress: null, reserveQuote: null, reserveBase: null, priceQuote: null,
        liquidityAt: null, liquidityUsd: null, stateSource: null, stateUpdatedAt: null });
    } catch { return null; }
  }
  async function get(id: string): Promise<Market | null> {
    if (!enabled || !chartId.test(id)) return null;
    const existing = cache.get(id);
    if (existing && now() < existing.until) return existing.value;
    const same = inflight.get(id);
    if (same) return same;
    if (inflight.size >= 2 || now() < nextStart) return null;
    nextStart = now() + 750;
    const p = fetchOne(id).finally(() => inflight.delete(id));
    inflight.set(id, p);
    return p;
  }
  const definitelyMissing = (id: string) => {
    const c = cache.get(id);
    return c?.value === null && now() < c.until;
  };
  return { get, enabled, definitelyMissing };
}
