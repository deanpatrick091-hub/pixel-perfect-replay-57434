import http from "node:http";
import { gzip } from "node:zlib";
import { WebSocketServer, WebSocket } from "ws";
import { INTERVALS } from "../../src/lib/market/candles.ts";
import { config } from "./config.ts";
import { readDexMarketStats } from "./dexMarketStats.ts";
import { solUsd, solUsdFresh } from "./solusd.ts";
import type { Market, Store } from "./store.ts";
import { history, onHistoryChange } from "./history/index.ts";
import { createIndexedMinutes } from "./history/indexedMinutes.ts";
import { createOnDemandChartMarkets } from "./restore.ts";
import { createCanonicalChartLookup } from "./history/restoreCanonicalPool.ts";
import { rpc, rpcCoolingDown } from "./history/rpc.ts";
import { pair } from "./dexscreener.ts";

const PUMP_INITIAL_VIRTUAL_SOL = 30;
const indexed = createIndexedMinutes();

export function summary(store: Store, m: Market) {
  const st = store.stats(m.id);
  return {
    id: m.id, chain: m.chain, kind: m.kind, address: m.address, mint: m.mint, venue: m.venue, quoteCcy: m.quoteCcy,
    name: m.name, symbol: m.symbol, imageUri: m.imageUri, launchedAt: m.launchedAt, status: m.status, stage: m.stage,
    curveProgress: m.curveProgress, priceQuote: m.priceQuote, reserveQuote: m.reserveQuote, reserveBase: m.reserveBase,
    totalSupply: m.totalSupply, circulatingSupply: m.circulatingSupply,
    liquidityQuote: m.kind === "curve" && m.reserveQuote != null ? Math.max(0, m.reserveQuote - PUMP_INITIAL_VIRTUAL_SOL) : null,
    liquidityUsd: m.liquidityUsd, liquidityAt: m.liquidityAt, tradeFeed: m.tradeFeed, quoteModel: m.quoteModel,
    stateUpdatedAt: m.stateUpdatedAt, migratedTo: m.migratedTo, migratedFrom: m.migratedFrom, lastTradeAt: m.lastTradeAt,
    stats: st,
  };
}

export function reference() {
  return { "SOL/USD": { price: solUsd.price, updatedAt: solUsd.updatedAt || null, source: solUsd.source, fresh: solUsdFresh() } };
}

type Client = { ws: WebSocket; topics: Set<string>; pending: Map<string, unknown>; trades: unknown[]; charts: Set<string> };

export function startServer(store: Store, statusFn: () => Record<string, unknown>, onViewing: (ids: Set<string>) => void) {
  const cors = (req: http.IncomingMessage, res: http.ServerResponse) => {
    const origin = req.headers.origin;
    if (origin && (config.allowedOrigins.includes(origin) || config.allowedOrigins.includes("*"))) {
      res.setHeader("access-control-allow-origin", origin);
      res.setHeader("vary", "origin");
    }
  };
  const json = (req: http.IncomingMessage, res: http.ServerResponse, code: number, body: unknown) => {
    cors(req, res);
    res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  };

  const archivedMarkets = createOnDemandChartMarkets({ configuration: process.env.PUBLIC_MARKET_CATALOG });
  const canonicalCharts = createCanonicalChartLookup({
    enabled: process.env.ENABLE_CANONICAL_CHART_LOOKUP === "true",
    cooling: rpcCoolingDown, indexPair: pair, rpc,
  });
  const chartMarket = async (id: string) => {
    const knownMarket = store.markets.get(id) ?? await archivedMarkets.get(id);
    const resolved = store.markets.get(id) ?? knownMarket ?? await canonicalCharts.get(id);
    return store.markets.get(id) ?? resolved;
  };
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    const p = u.pathname;
    if (p === "/health") return json(req, res, 200, { ok: true, t: Date.now() });
    if (p === "/status") return json(req, res, 200, { ...statusFn(), indexedMinutes: indexed.stats, canonicalChartLookup: canonicalCharts.stats });
    if (p === "/api/snapshot") {
      const list = [...store.markets.values()].sort((a, b) => b.launchedAt - a.launchedAt).slice(0, 600).map((m) => summary(store, m));
      return json(req, res, 200, { seq: store.seq, reference: reference(), markets: list });
    }
    if (p === "/api/search") {
      const q = (u.searchParams.get("q") ?? "").trim().toLowerCase();
      const list = [...store.markets.values()].filter((m) => !q || m.mint.toLowerCase() === q || m.address.toLowerCase() === q ||
        (m.symbol ?? "").toLowerCase().includes(q) || (m.name ?? "").toLowerCase().includes(q)).slice(0, 200).map((m) => summary(store, m));
      return json(req, res, 200, { seq: store.seq, reference: reference(), markets: list });
    }
    const mm = p.match(/^\/api\/markets\/(.+)$/);
    if (mm) {
      let id: string;
      try { id = decodeURIComponent(mm[1]); } catch { return json(req, res, 400, { error: "invalid market id" }); }
      const m = await chartMarket(id);
      if (!m) {
        const transient = canonicalCharts.pending(id) || (archivedMarkets.enabled && /^solana:(curve|pool):[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(id) && !archivedMarkets.definitelyMissing(id));
        return json(req, res, transient ? 503 : 404, { error: transient ? "Older market lookup temporarily unavailable; retry shortly" : "market not available from this worker" });
      }
      const siblings = (store.byMint.get(m.mint) ?? []).map((i) => store.markets.get(i)).filter(Boolean).map((x) => summary(store, x!));
      return json(req, res, 200, { seq: store.seq, reference: reference(), market: summary(store, m), siblings, tape: store.tapes.get(m.id) ?? [] });
    }
    if (p === "/api/candles") {
      const id = u.searchParams.get("market") ?? "";
      const tf = u.searchParams.get("tf") ?? "1m";
      const sec = INTERVALS[tf];
      if (!Object.hasOwn(INTERVALS, tf)) return json(req, res, 400, { error: "unsupported timeframe" });
      const cb = store.candles.get(id);
      const m = store.markets.get(id);
      return json(req, res, 200, {
        market: id, tf, quoteCcy: m?.quoteCcy ?? null, candles: cb ? cb.candles(sec) : [],
        historyFrom: m ? Math.floor(m.launchedAt / 1000) : null,
        note: "Built only from swaps observed live by this worker since it started tracking the market. Earlier history is not shown.",
      });
    }
    if (p === "/api/dex-stats" && req.method === "GET") {
      const id = u.searchParams.get("market") ?? "";
      if (!/^solana:(?:curve|pool):[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(id)) return json(req, res, 400, { error: "invalid market id" });
      const m = store.markets.get(id) ?? await archivedMarkets.get(id);
      if (!m || m.id !== id) return json(req, res, 404, { error: "market not available" });
      const value = await readDexMarketStats(m);
      if (!res.destroyed) return json(req, res, 200, value);
      return;
    }
    if (p === "/api/indexed-minutes" && req.method === "GET") {
      const id = u.searchParams.get("market") ?? "";
      const tf = u.searchParams.get("tf") ?? "";
      if (tf !== "1m" && tf !== "5m") return json(req, res, 400, { error: "indexed candles are available only at minute resolution" });
      let m = store.markets.get(id) ?? await archivedMarkets.get(id);
      m = store.markets.get(id) ?? m;
      void indexed.minutes(m ?? undefined, id, tf).then((value) => {
        if (!res.destroyed) json(req, res, 200, value);
      });
      return;
    }
    if (p === "/api/history") {
      // Read-only chart history from public Solana RPC; never used for quotes or paper execution.
      const id = u.searchParams.get("market") ?? "";
      const tf = u.searchParams.get("tf") ?? "1m";
      const sec = INTERVALS[tf];
      if (!Object.hasOwn(INTERVALS, tf)) return json(req, res, 400, { error: "unsupported timeframe" });
      const cachedMarket = await chartMarket(id);
      const h = history(store.markets.get(id) ?? cachedMarket ?? undefined, id, sec, { retry: u.searchParams.get("retry") === "1" });
      const delivery = (h as { live?: { state: string } }).live?.state === "streaming" ? "live+polled" : "polled";
      const checkingCanonical = !cachedMarket && h.state === "unknown_market" && canonicalCharts.pending(id);
      const pendingDetail = "Checking the exact pool via a bounded finalized Solana lookup. Native history is not yet available.";
      const body = { market: id, tf, quoteCcy: "SOL", delivery, ...h, ...(checkingCanonical
        ? { state: "unavailable", support: { status: "pool_verification_pending", detail: pendingDetail }, error: pendingDetail }
        : {}) };
      const archive = (h as { archive?: { swaps?: number } }).archive;
      // Archive candles enlarge repeated live history responses. Compress only that path for browsers.
      const gzipAccepted = (req.headers["accept-encoding"] ?? "").split(",").some((encoding) =>
        /^gzip(?:\s*;\s*q=(?:1(?:\.0+)?|0\.\d*[1-9]\d*))?$/i.test(encoding.trim()));
      if (archive?.swaps && gzipAccepted) {
        gzip(JSON.stringify(body), { level: 3 }, (err, data) => {
          if (res.destroyed) return;
          if (err) { json(req, res, 200, body); return; }
          cors(req, res);
          res.setHeader("vary", res.hasHeader("vary") ? "Origin, Accept-Encoding" : "Accept-Encoding");
          res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store", "content-encoding": "gzip" });
          res.end(data);
        });
        return;
      }
      return json(req, res, 200, body);
    }
    json(req, res, 404, { error: "not found" });
  });

  const wss = new WebSocketServer({ server, path: "/ws" });
  const clients = new Set<Client>();
  const viewing = () => {
    const s = new Set<string>();
    for (const c of clients) for (const t of c.topics) if (t.startsWith("market:")) s.add(t.slice(7));
    onViewing(s);
  };

  wss.on("connection", (ws, req) => {
    const origin = req.headers.origin;
    if (origin && config.allowedOrigins.length && !config.allowedOrigins.includes(origin) && !config.allowedOrigins.includes("*")) {
      ws.close(1008, "origin not allowed");
      return;
    }
    const c: Client = { ws, topics: new Set(), pending: new Map(), trades: [], charts: new Set() };
    clients.add(c);
    ws.send(JSON.stringify({ type: "hello", seq: store.seq, reference: reference() }));
    ws.on("message", (raw) => {
      let msg: any;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      const topics: string[] = Array.isArray(msg.topics) ? msg.topics.filter((t: unknown) => typeof t === "string").slice(0, 20) : [];
      if (msg.op === "sub") topics.forEach((t) => c.topics.add(t));
      if (msg.op === "unsub") topics.forEach((t) => c.topics.delete(t));
      viewing();
    });
    ws.on("close", () => { clients.delete(c); viewing(); });
  });

  store.on("event", (e: { seq: number; type: string; marketId: string; data: any }) => {
    const m = store.markets.get(e.marketId);
    if (!m) return;
    for (const c of clients) {
      if (c.topics.has("discovery")) c.pending.set(m.id, summary(store, m));
      if (c.topics.has(`market:${m.id}`)) {
        c.pending.set(m.id, summary(store, m));
        if (e.type === "trade") c.trades.push(e.data);
        if (e.type === "migration") c.trades.push({ migration: e.data });
      }
    }
  });

  // Read-only chart nudge: viewers refetch history for their timeframe (never touches quotes/execution).
  onHistoryChange((id) => { for (const c of clients) if (c.topics.has(`market:${id}`)) c.charts.add(id); });

  // Batched fan-out keeps busy feeds cheap for browsers.
  setInterval(() => {
    for (const c of clients) {
      if (c.ws.readyState !== WebSocket.OPEN || (!c.pending.size && !c.trades.length && !c.charts.size)) continue;
      c.ws.send(JSON.stringify({ type: "batch", seq: store.seq, markets: [...c.pending.values()], trades: c.trades, charts: [...c.charts] }));
      c.pending.clear();
      c.trades = [];
      c.charts.clear();
    }
  }, 300).unref();
  setInterval(() => {
    for (const c of clients) if (c.ws.readyState === WebSocket.OPEN) c.ws.send(JSON.stringify({ type: "ref", seq: store.seq, reference: reference(), status: statusFn().feed }));
  }, 5000).unref();

  server.listen(config.port, () => console.log(`worker listening on :${config.port}`));
  return { clientCount: () => clients.size };
}
