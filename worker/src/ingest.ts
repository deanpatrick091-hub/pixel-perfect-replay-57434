import { config } from "./config.ts";
import { log } from "./log.ts";
import { solUsd } from "./solusd.ts";
import { CHART_ONLY_MIGRATION, type Market, type Store } from "./store.ts";
import { parseRetryAfter } from "./retryAfter.ts";

// Pushes executable state to the website's ingest endpoint (which writes the paper-trading DB).
const freshStats = () => ({
  pushes: 0, failures: 0, lastOkAt: 0, lastError: null as string | null, rejected: 0,
  consecutiveFailures: 0, retryAt: 0, inFlight: false, bytesSent: 0,
});

const toRow = (m: Market) => ({
  id: m.id, chain: m.chain, kind: m.kind, address: m.address, mint: m.mint, venue: m.venue, quote_ccy: m.quoteCcy,
  name: m.name?.slice(0, 120) ?? null, symbol: m.symbol?.slice(0, 40) ?? null, image_uri: m.imageUri?.slice(0, 500) ?? null,
  launched_at: new Date(m.launchedAt).toISOString(), status: m.status, stage: m.stage, curve_progress: m.curveProgress,
  reserve_quote: m.reserveQuote, reserve_base: m.reserveBase, price_quote: m.priceQuote, total_supply: m.totalSupply,
  circulating_supply: m.circulatingSupply, liquidity_usd: m.liquidityUsd, trade_feed: m.tradeFeed, quote_model: m.quoteModel,
  state_source: m.stateSource, state_updated_at: m.stateUpdatedAt ? new Date(m.stateUpdatedAt).toISOString() : null,
  migrated_to: m.migratedTo, migrated_from: m.migratedFrom,
});

type Heartbeat = Record<string, unknown>;
type IngestDeps = {
  url: string | null;
  secret: string | null;
  now?: () => number;
  request?: typeof fetch;
  timeoutSignal?: () => AbortSignal;
  report?: typeof log;
};

/** One writer, bounded retries, and fresh rows on every attempt. No provider subscriptions change. */
export function createIngestPusher(deps: IngestDeps) {
  const stats = freshStats();
  const now = deps.now ?? Date.now;
  const request = deps.request ?? fetch;
  const timeoutSignal = deps.timeoutSignal ?? (() => AbortSignal.timeout(10_000));
  const report = deps.report ?? log;
  let pendingHeartbeat: Heartbeat | undefined;
  const retryable = (store: Store, id: string) => {
    const m = store.markets.get(id);
    return !!m && m.stateSource !== CHART_ONLY_MIGRATION;
  };

  async function push(store: Store, heartbeat?: Heartbeat) {
    if (!deps.url || !deps.secret) return;
    // Even when a previous request is running or cooling down, remember only the newest heartbeat.
    if (heartbeat) pendingHeartbeat = heartbeat;
    if (stats.inFlight || now() < stats.retryAt) return;
    const ids = [...store.dirty].slice(0, 500);
    ids.forEach((id) => store.dirty.delete(id));
    const markets = ids.filter((id) => retryable(store, id)).map((id) => toRow(store.markets.get(id)!));
    const reference_prices = solUsd.price ? [{ pair: "SOL/USD", price: solUsd.price, source: solUsd.source, updated_at: new Date(solUsd.updatedAt).toISOString() }] : [];
    const sendingHeartbeat = pendingHeartbeat;
    pendingHeartbeat = undefined;
    if (!markets.length && !sendingHeartbeat) return;
    stats.inFlight = true;
    let status: number | undefined;
    let retryAfter: number | null = null;
    try {
      const body = JSON.stringify({ markets, reference_prices, heartbeat: sendingHeartbeat });
      stats.bytesSent += Buffer.byteLength(body);
      const r = await request(deps.url, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${deps.secret}` },
        body,
        signal: timeoutSignal(),
        redirect: "error",
      });
      status = r.status;
      if (!r.ok) {
        retryAfter = parseRetryAfter(r.headers.get("retry-after"), now());
        // Do not log arbitrary response text: it can contain credentials or sensitive details.
        void r.body?.cancel().catch(() => {});
        throw new Error("HTTP " + status);
      }
      const j = await r.json() as { rejected?: { id: string; reason: string }[] };
      if (!j || typeof j !== "object") throw new Error("invalid response");
      if (j.rejected?.length) { stats.rejected += j.rejected.length; report("warn", "ingest rejected markets", { rejected: j.rejected.length }); }
      stats.pushes++;
      stats.lastOkAt = now();
      stats.lastError = null;
      stats.retryAt = 0;
      stats.consecutiveFailures = 0;
    } catch {
      stats.failures++;
      stats.consecutiveFailures++;
      stats.lastError = status && status >= 400 ? "HTTP " + status : "request or response failed";
      // Preserve newer dirty marks made during the request. Retry latest state, never the stale body.
      ids.forEach((id) => { if (retryable(store, id)) store.dirty.add(id); });
      if (!pendingHeartbeat) pendingHeartbeat = sendingHeartbeat;
      const base = status === 401 || status === 403 ? 60_000 : status === 429 ? 5_000 : 2_000;
      const cap = status === 401 || status === 403 ? 300_000 : 60_000;
      const delay = Math.min(cap, base * 2 ** Math.min(10, stats.consecutiveFailures - 1));
      const headerDelay = retryAfter === Infinity ? Number.MAX_SAFE_INTEGER - now() : (retryAfter ?? 0);
      stats.retryAt = Math.min(Number.MAX_SAFE_INTEGER, now() + Math.max(delay, headerDelay));
      report("error", "ingest push failed; retry deferred", { error: stats.lastError, retryAt: stats.retryAt });
    } finally {
      stats.inFlight = false;
    }
  }

  return { push, stats };
}

const production = createIngestPusher({ url: config.ingestUrl, secret: config.ingestSecret });
export const push = production.push;
export const ingestStats = production.stats;
