import { config, runtime, tradeSubsEnabled, publicRpcOrigin } from "./config.ts";
import { log } from "./log.ts";
import { PumpPortalAdapter } from "./adapters/pumpportal.ts";
import { Store, CHART_ONLY_MIGRATION, marketId, type Market } from "./store.ts";
import { startServer } from "./server.ts";
import { startSolUsd, solUsd, solUsdFresh, solUsdStats } from "./solusd.ts";
import { pairsAt, tokenPairs, dexStats } from "./dexscreener.ts";
import { push, ingestStats } from "./ingest.ts";
import { createMigrationRecovery } from "./history/recoverMigration.ts";
import { rpc, rpcCoolingDown } from "./history/rpc.ts";
import { historyStats } from "./history/index.ts";
import { createHeliusCanary } from "./history/heliusCanary.ts";
import { restoreMarkets } from "./restore.ts";
import { pickDestination } from "./destination.ts";

const store = new Store();
const migrationRecovery = createMigrationRecovery({store,rpc,cooling:rpcCoolingDown,
  enabled:()=>process.env.ENABLE_VERIFIED_MIGRATION_RECOVERY==="true"&&!tradeSubsEnabled()});
const heliusCanary = createHeliusCanary({ endpoint: process.env.HELIUS_CANARY_RPC_URL });
const pump = new PumpPortalAdapter();
const subscribed: string[] = []; // mints, oldest first
let viewing = new Set<string>();
let upstreamConnected = false;
const startedAt = Date.now();

function subscribe(mint: string) {
  if (!tradeSubsEnabled() || subscribed.includes(mint)) return;
  while (subscribed.length >= config.maxTradeSubs) {
    // Drop the oldest subscription that nobody is viewing.
    const idx = subscribed.findIndex((x) => !(store.byMint.get(x) ?? []).some((id) => viewing.has(id)));
    if (idx < 0) break;
    const [gone] = subscribed.splice(idx, 1);
    pump.unsubscribeTrades([gone]);
    for (const id of store.byMint.get(gone) ?? []) {
      const m = store.markets.get(id);
      if (m && m.status === "active") { m.tradeFeed = "unavailable"; store.markDirty(id); }
    }
  }
  if (subscribed.length >= config.maxTradeSubs) return;
  subscribed.push(mint);
  pump.subscribeTrades([mint]);
}

function coverage() {
  const trades = runtime.tradesRejected ? `rejected by PumpPortal: ${runtime.tradesRejected}` : tradeSubsEnabled()
    ? `live for up to ${config.maxTradeSubs} subscribed mints (metered)`
    : "unavailable — requires PUMPPORTAL_API_KEY and explicit ENABLE_TRADE_SUBSCRIPTIONS=true (metered)";
  return {
    "solana/pumpfun/bonding-curve": { launches: upstreamConnected ? "live" : "reconnecting", migrations: upstreamConnected ? "live" : "reconnecting", trades, quoteModel: "pump_curve_v1 (constant product on virtual reserves)", chartHistory: "candles (all timeframes) from validated Pump TradeEvents via free Solana RPC for viewed curves: live logsSubscribe hints + polled catch-up, bounded backfill (up to 48 h / 2000 signatures); read-only, not used for execution", paperExecution: tradeSubsEnabled() ? "enabled on subscribed curves with fresh state" : "disabled (no live trade source)" },
    "solana/pumpswap/amm": { destinationPools: "resolved via DEX Screener after verified migration event", trades: tradeSubsEnabled() ? "unverified until first swap observed per pool" : "unavailable", quoteModel: "cpmm_reserves from DEX Screener liquidity (refreshed ~15s)" },
    "solana/raydium,meteora,other": { trades: "not covered yet", paperExecution: "disabled" },
  };
}

function status() {
  return {
    workerId: config.workerId, uptimeSec: Math.round((Date.now() - startedAt) / 1000), seq: store.seq,
    feed: { upstream: upstreamConnected ? "connected" : "reconnecting", ...pump.stats() },
    trackedMarkets: store.markets.size, duplicateSwaps: store.dupes, viewers: server.clientCount(),
    solUsd: { price: solUsd.price, source: solUsd.source, updatedAt: solUsd.updatedAt, fresh: solUsdFresh(), ...solUsdStats },
    dexscreener: dexStats, migrationRecovery: migrationRecovery.stats, chartHistory: { ...historyStats(), rpcUrl: publicRpcOrigin(config.solanaRpcUrl), heliusCanary: heliusCanary.status() }, ingest: { ...ingestStats, configured: !!(config.ingestUrl && config.ingestSecret) },
    coverage: coverage(),
  };
}

// Token metadata URIs point to JSON; resolve the image field (best effort, bounded).
let metaInFlight = 0;
async function resolveImage(m: Market) {
  const uri = m.imageUri;
  if (!uri || !/^https?:\/\//.test(uri) || metaInFlight > 8) { if (uri && !/^https?:/.test(uri)) m.imageUri = null; return; }
  metaInFlight++;
  try {
    const ctl = AbortSignal.timeout(4000);
    const r = await fetch(uri, { signal: ctl });
    const ct = r.headers.get("content-type") ?? "";
    if (ct.startsWith("image/")) return;
    const j: any = await r.json();
    m.imageUri = typeof j?.image === "string" && /^https?:\/\//.test(j.image) ? j.image : null;
  } catch { m.imageUri = null; } finally { metaInFlight--; store.markDirty(m.id); }
}

async function resolveDestination(curve: Market, attempt = 0) {
  const delays = [5_000, 20_000, 60_000, 180_000, 600_000];
  const pairs = await tokenPairs(curve.mint);
  const p = pickDestination(pairs, curve, (a) => !!store.byAddress(a));
  if (!p) {
    if (attempt < delays.length) setTimeout(() => resolveDestination(curve, attempt + 1), delays[attempt]);
    else log("warn", "destination pool not found", { mint: curve.mint });
    return;
  }
  const id = marketId("solana", "amm", p.pairAddress);
  const now = Date.now();
  const amm: Market = {
    id, chain: "solana", kind: "amm", address: p.pairAddress, mint: curve.mint, venue: p.dexId, quoteCcy: "SOL",
    name: curve.name ?? p.baseToken.name, symbol: curve.symbol ?? p.baseToken.symbol, imageUri: curve.imageUri ?? p.info?.imageUrl ?? null,
    launchedAt: p.pairCreatedAt ?? now, status: "active", stage: "migrated", curveProgress: null,
    reserveQuote: p.liquidity?.quote ?? null, reserveBase: p.liquidity?.base ?? null, priceQuote: Number(p.priceNative) || null,
    totalSupply: curve.totalSupply, circulatingSupply: curve.circulatingSupply, liquidityUsd: p.liquidity?.usd ?? null, liquidityAt: now,
    tradeFeed: pump.isSubscribed(curve.mint) ? "unverified" : "unavailable", quoteModel: "cpmm_reserves", stateSource: "dexscreener",
    stateUpdatedAt: now, migratedTo: null, migratedFrom: curve.id, lastTradeAt: null, launchSignature: null,
  };
  curve.migratedTo = id;
  store.markDirty(curve.id);
  store.addAmm(amm);
  log("info", "destination pool verified", { mint: curve.mint, pool: p.pairAddress, dex: p.dexId });
}

// Preserve existing chart links across worker restarts. Failure is bounded and must not prevent startup.
try {
  const restored = await restoreMarkets(store, { url: config.ingestUrl, secret: config.ingestSecret });
  log("info", "market restore completed", restored);
} catch (error) {
  log("warn", "market restore unavailable; continuing with new launches", { error: String(error) });
}

pump.start({
  onLaunch(l) {
    const m = store.upsertLaunch(l, tradeSubsEnabled() ? "live" : "unavailable");
    subscribe(m.mint);
    resolveImage(m);
    if (!pump.isSubscribed(m.mint) && m.tradeFeed === "live") { m.tradeFeed = "unavailable"; store.markDirty(m.id); }
  },
  onSwap(s) { store.addSwap(s); },
  onMigration(mg) {
    const curve = store.migrate(mg);
    if (curve) resolveDestination(curve);
    else { log("info", "migration for untracked mint", { mint: mg.mint }); migrationRecovery.enqueue(mg); }
  },
  onStatus(s) {
    upstreamConnected = s.connected;
    if (s.reason === "trades_rejected") {
      for (const m of store.markets.values()) if (m.status === "active" && m.tradeFeed !== "unavailable") { m.tradeFeed = "unavailable"; store.markDirty(m.id); }
    }
  },
});
startSolUsd();
const server = startServer(store, status, (v) => {
  viewing = v;
  for (const id of v) { const m = store.markets.get(id); if (m) subscribe(m.mint); }
});

// Subscribed curves: no swap while subscribed ⇒ curve state unchanged, so state stays fresh while upstream is connected.
setInterval(() => {
  if (!upstreamConnected) return;
  const now = Date.now();
  for (const mint of subscribed) for (const id of store.byMint.get(mint) ?? []) {
    const m = store.markets.get(id);
    if (m && m.kind === "curve" && m.status === "active" && m.tradeFeed === "live") { m.stateUpdatedAt = now; m.stateSource = "pumpportal:subscribed"; store.dirty.add(id); }
  }
}, 10_000).unref();

// AMM pools: refresh reserves/liquidity from DEX Screener (shared cache).
let ammRefreshing = false;
setInterval(async () => {
  if (ammRefreshing) return; // never overlap refresh rounds
  ammRefreshing = true;
  try {
  // Viewed pools first, then the least recently refreshed, so the 60-pool round rotates through all active pools.
  const amms = [...store.markets.values()].filter((m) => m.kind === "amm" && m.status === "active" && m.stateSource !== CHART_ONLY_MIGRATION)
    .sort((a, b) => Number(viewing.has(b.id)) - Number(viewing.has(a.id)) || (a.liquidityAt ?? 0) - (b.liquidityAt ?? 0)).slice(0, 60);
  const got = await pairsAt(amms.map((m) => m.address)); // ≤30 pools per request
  for (const m of amms) {
    const r = got.get(m.address);
    const p = r?.pair;
    if (!r || !p || p.baseToken?.address !== m.mint) continue;
    // A cached/stale DEX Screener body keeps its real fetch time; don't re-stamp it as fresh.
    if (m.stateSource === "dexscreener" && m.stateUpdatedAt != null && r.at <= m.stateUpdatedAt) continue;
    const now = r.at;
    m.reserveQuote = p.liquidity?.quote ?? m.reserveQuote;
    m.reserveBase = p.liquidity?.base ?? m.reserveBase;
    m.priceQuote = Number(p.priceNative) || m.priceQuote;
    m.liquidityUsd = p.liquidity?.usd ?? m.liquidityUsd;
    m.liquidityAt = now;
    m.stateUpdatedAt = now;
    m.stateSource = "dexscreener";
    store.markDirty(m.id);
  }
  } finally { ammRefreshing = false; }
}, 15_000).unref();

setInterval(() => push(store), 1000).unref();
setInterval(() => push(store, {
  id: config.workerId, public_url: config.publicUrl, status: upstreamConnected ? "live" : "reconnecting",
  coverage: coverage(), stats: status(),
}), 10_000).unref();

void heliusCanary.start();
log("info", "worker started", { tradeSubs: tradeSubsEnabled(), ingest: !!config.ingestUrl, publicUrl: config.publicUrl });
