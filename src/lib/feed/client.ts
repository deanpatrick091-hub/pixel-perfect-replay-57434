import { ACCESS_PROTOCOL, workerAccessToken, workerFetch } from "./worker-access";
import { useEffect, useSyncExternalStore } from "react";
import { supabase } from "@/integrations/supabase/client";
import { ServiceWaker, safeServiceUrl } from "./wake";
import type { FeedStatus, MarketSummary, Reference, Trade } from "./types";

// Browser connection to the market worker. Snapshot first, then apply batched updates.
// The worker announces its public URL via heartbeat (worker_status table), so the site needs no config.

/** Accept only recognised worker messages (hello/ref/batch with a numeric seq); anything else never counts as live data. */
export function parseWorkerMessage(data: unknown): { type: "hello" | "ref" | "batch"; seq: number; reference?: Reference; markets?: MarketSummary[]; trades?: unknown[]; charts?: unknown } | null {
  if (typeof data !== "string") return null;
  let m: any;
  try { m = JSON.parse(data); } catch { return null; }
  if (!m || typeof m !== "object" || typeof m.seq !== "number" || !Number.isFinite(m.seq)) return null;
  if (m.type === "hello" || m.type === "ref") return m;
  if (m.type === "batch" && Array.isArray(m.markets) && Array.isArray(m.trades)) return m;
  return null;
}

const HEARTBEAT_MAX_AGE_MS = 60_000;
const STALE_AFTER_MS = 20_000;
const MAX_TAPE_ROWS = 200;
const MAX_MARKETS = 3_000;
const MAX_TAPES = 40;

function tradeForMarket(row: unknown, id?: string): row is Trade {
  if (!row || typeof row !== "object" || "migration" in row) return false;
  const t = row as Partial<Trade>;
  return typeof t.marketId === "string" && (!id || t.marketId === id) &&
    typeof t.id === "string" && !!t.id && Number.isFinite(t.receivedAt);
}

function mergeTape(id: string, current: Trade[], incoming: unknown[]) {
  const byId = new Map<string, Trade>();
  // Preserve an already-observed row when an older snapshot repeats the same trade ID.
  for (const batch of [current, incoming]) for (const row of batch) {
    if (tradeForMarket(row, id) && !byId.has(row.id)) byId.set(row.id, row);
  }
  return [...byId.values()].sort((a, b) => b.receivedAt - a.receivedAt).slice(0, MAX_TAPE_ROWS);
}

export class FeedClient {
  status: FeedStatus = "checking";
  workerUrl: string | null = null;
  lastHeartbeatAt: number | null = null;
  coverage: Record<string, Record<string, string>> = {};
  markets = new Map<string, MarketSummary>();
  tapes = new Map<string, Trade[]>();
  reference: Reference | null = null;
  lastMessageAt = 0;
  seq = 0;
  gapNotice: string | null = null;
  setupReason = "Checking for the live market service…";
  /** Why the feed isn't live: never seen, heartbeat stopped, misconfigured, status unreadable, or socket unreachable. */
  setupKind: "never" | "offline" | "no_url" | "read_error" | "unreachable" | "waking" | null = null;
  lastCheckAt: number | null = null;
  private wsFailures = 0;
  version = 0;

  private ws: WebSocket | null = null;
  private topics = new Map<string, number>();
  private listeners = new Set<() => void>();
  private chartListeners = new Map<string, Set<() => void>>();
  private notifyTimer: ReturnType<typeof setTimeout> | null = null;
  private started = false;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private staleTimer: ReturnType<typeof setInterval> | null = null;
  private visibilityHandler: (() => void) | null = null;
  private backoff = 1000;
  private everConnected = false;
  private discoverGen = 0;
  private tapeGeneration = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  /** URL whose /health answered ok JSON recently: lets us connect before the next heartbeat lands. */
  private wokenUrl: string | null = null;
  private wokenAt = 0;
  private wakeFailedUrl: string | null = null;
  waker = new ServiceWaker(
    { fetch: (...a) => fetch(...a), isVisible: () => typeof document === "undefined" || document.visibilityState === "visible" },
    () => this.onWake(),
  );

  private setWorkerUrl(url: string) {
    if (this.workerUrl === url) return;
    this.tapeGeneration++;
    this.tapes.clear();
    this.workerUrl = url;
  }

  private rememberMarkets(rows: MarketSummary[]) {
    for (const m of rows) {
      if (!m || typeof m.id !== "string") continue;
      // Refresh insertion order so evictions remove least recently received markets first.
      this.markets.delete(m.id);
      this.markets.set(m.id,m);
    }
    for (const id of this.markets.keys()) {
      if (this.markets.size<=MAX_MARKETS) break;
      if (!this.topics.has(`market:${id}`) && !this.chartListeners.has(id)) this.markets.delete(id);
    }
  }

  private rememberTape(id:string, tape:Trade[]) {
    this.tapes.delete(id); this.tapes.set(id,tape);
    for (const old of this.tapes.keys()) {
      if (this.tapes.size<=MAX_TAPES) break;
      if (!this.topics.has(`market:${old}`) && old!==id) this.tapes.delete(old);
    }
  }

  private isVisible() { return typeof document === "undefined" || document.visibilityState === "visible"; }
  private safe(url: string | null | undefined) {
    return safeServiceUrl(url, { allowLocalHttp: !import.meta.env.PROD });
  }
  private reachable() {
    const hbAlive = this.lastHeartbeatAt != null && Date.now() - this.lastHeartbeatAt < HEARTBEAT_MAX_AGE_MS;
    return hbAlive || (this.wokenUrl != null && this.wokenUrl === this.workerUrl && Date.now() - this.wokenAt < HEARTBEAT_MAX_AGE_MS);
  }

  private onWake() {
    const w = this.waker;
    if (w.state === "waking") {
      this.setup("waking", `The free host may take about a minute to wake up.${w.attempts > 1 && w.lastError ? ` (attempt ${w.attempts} of ${w.maxAttempts}: ${w.lastError})` : ""}`);
    } else if (w.state === "ready" && w.url) {
      this.wokenUrl = w.url; this.wokenAt = Date.now(); this.wakeFailedUrl = null;
      this.setWorkerUrl(w.url);
      this.status = "connecting"; this.setupKind = null; this.setupReason = "Market service is up — connecting…";
      this.waker.cancel();
      this.backoff = 1000; this.wsFailures = 0;
      this.connect();
      void this.discover();
    } else if (w.state === "idle" && this.setupKind === "waking") {
      this.setup("offline", "Paused starting the market service while this page is hidden. It resumes when you come back.");
    } else if (w.state === "failed") {
      this.wakeFailedUrl = w.url;
      this.setup("offline", `Tried to start the market service but it did not respond (${w.lastError ?? "no response"}) after ${w.attempts} attempts. Last check-in ${this.lastHeartbeatAt ? new Date(this.lastHeartbeatAt).toLocaleString() : "unknown"}. Use Retry now to try again.`);
    }
    this.notify();
  }

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
  getVersion = () => this.version;

  private notify() {
    if (this.notifyTimer) return;
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = null;
      this.version++;
      this.listeners.forEach((l) => l());
    }, 120);
  }

  start() {
    if (this.started || typeof window === "undefined") return;
    this.started = true;
    void this.discover();
    this.heartbeatTimer = setInterval(() => void this.discover(), 15_000);
    // Waking only happens on a visible page; pause on hide, re-check on return.
    this.visibilityHandler = () => {
      if (this.isVisible()) void this.discover();
      else if (this.waker.state === "waking") { this.waker.cancel(); this.onWake(); }
    };
    document.addEventListener("visibilitychange", this.visibilityHandler);
    this.staleTimer = setInterval(() => {
      if (this.status === "connected" && Date.now() - this.lastMessageAt > STALE_AFTER_MS) {
        this.status = "stale";
        this.notify();
      }
    }, 2000);
  }

  /** Tear down member-only network activity after logout or membership revocation. */
  stop() {
    if (!this.started) return;
    this.started = false;
    this.discoverGen++;
    this.tapeGeneration++;
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.staleTimer) clearInterval(this.staleTimer);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.visibilityHandler) document.removeEventListener("visibilitychange", this.visibilityHandler);
    this.heartbeatTimer = this.staleTimer = this.reconnectTimer = null;
    this.visibilityHandler = null;
    this.waker.cancel();
    const ws = this.ws; this.ws = null; ws?.close();
    this.workerUrl = null;
    this.markets.clear(); this.tapes.clear(); this.reference = null;
    this.status = "checking"; this.everConnected = false;
    this.wokenUrl = null; this.wakeFailedUrl = null;
    this.notify();
  }

  refreshMemberAccess() {
    const token = this.workerUrl ? workerAccessToken(this.workerUrl) : null;
    if (token && this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ op:"auth", token }));
    else if (token && this.started && !this.ws && this.reachable()) this.connect();
  }

  /** User-triggered re-check: re-read the heartbeat and reconnect immediately. */
  retry = () => {
    this.status = "checking"; this.setupReason = "Checking for the live market service…"; this.notify();
    this.backoff = 1000; this.wsFailures = 0;
    this.wakeFailedUrl = null; this.waker.cancel();
    if (this.workerUrl && !this.ws && this.reachable()) this.connect();
    void this.discover();
  };

  private setup(kind: NonNullable<FeedClient["setupKind"]>, reason: string) {
    this.status = "setup"; this.setupKind = kind; this.setupReason = reason;
  }

  private async discover() {
    // Security-definer lookup: latest heartbeat time/status/URL only, so a long-dead worker reads as "offline since", not "never".
    const gen = ++this.discoverGen;
    const { data: rows, error } = await supabase.rpc("worker_service_status");
    if (gen !== this.discoverGen) return; // a newer discovery started: never let an older heartbeat restore an old URL
    this.lastCheckAt = Date.now();
    const data = rows?.[0] ?? null;
    if (error) {
      if (this.status !== "connected" && this.status !== "stale") this.setup("read_error", "Could not read the market service's status. Retrying every 15 seconds.");
      this.notify();
      return;
    }
    const hb = data?.last_heartbeat_at ? new Date(data.last_heartbeat_at).getTime() : null;
    this.lastHeartbeatAt = hb;
    const alive = hb != null && Date.now() - hb < HEARTBEAT_MAX_AGE_MS;
    if (!this.safe(data?.public_url) || hb == null) {
      // Current heartbeat has no usable URL: drop obsolete wake/reconnect work so a pending old result can't connect.
      this.waker.cancel(); this.wokenUrl = null;
      if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
    }
    if (!data || hb == null) this.setup("never", "The live market service has never checked in. It must be deployed and running before launches can stream.");
    else if (!data.public_url) this.setup("no_url", "The market service is checking in but has no PUBLIC_URL set, so the browser cannot stream from it.");
    else if (!this.safe(data.public_url)) this.setup("no_url", "The market service's PUBLIC_URL is not a safe public https address, so the browser will not contact it.");
    else if (!alive && !this.ws) {
      const url = this.safe(data.public_url)!;
      if (this.waker.url && this.waker.url !== url) this.waker.cancel(); // URL changed: drop obsolete retries
      if (this.wokenUrl === url && this.reachable()) { /* just woke: connection already under way */ }
      else if (this.wakeFailedUrl === url) { /* keep the failure message until Retry now */ }
      else if (this.isVisible()) this.waker.wake(url);
      else this.setup("offline", `The market service last checked in ${new Date(hb).toLocaleString()} and appears to be asleep. It will be started when this page is visible.`);
    }
    else if (this.status === "setup" && this.setupKind !== "unreachable" && this.setupKind !== "waking") { this.status = "checking"; this.setupKind = null; }
    const safeUrl = this.safe(data?.public_url);
    if (safeUrl && (alive || (this.wokenUrl === safeUrl && this.reachable()))) {
      if (this.waker.state !== "idle") this.waker.cancel();
      if (this.setupKind === "waking") { this.status = this.ws ? this.status : "checking"; this.setupKind = null; }
      const changed = safeUrl !== this.workerUrl;
      this.setWorkerUrl(safeUrl);
      if (changed || (!this.ws && this.setupKind !== "unreachable")) this.connect();
    }
    this.notify();
  }

  private connect() {
    if (!this.workerUrl) return;
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
    if (this.ws) { const old = this.ws; this.ws = null; old.close(); }
    if (this.status !== "setup") this.status = this.everConnected ? "reconnecting" : "connecting";
    const source = this.workerUrl;
    const token = workerAccessToken(source);
    // No pass for this exact service address: nothing is sent, and the page says so instead of "connecting".
    if (!token) { this.setup("offline", "Member access to the market service isn’t available right now, so live market data is paused."); this.notify(); return; }
    const ws = new WebSocket(source.replace(/^http/, "ws") + "/ws", [ACCESS_PROTOCOL, token]);
    this.ws = ws;
    const current = () => this.ws === ws && this.workerUrl === source;
    // Discover can display a fresh public snapshot before the WebSocket handshake.
    // Use the same result on open, rather than issuing two discovery fetches.
    const afterStart = new Set<string>();
    let socketData = false, snapshotDone = false;
    const refreshSnapshot=()=>this.loadSnapshot(current,{updated:afterStart,socketData:()=>socketData})
      .finally(()=>{snapshotDone=true;afterStart.clear();});
    const earlySnapshot = this.topics.has("discovery") && this.isVisible() ? refreshSnapshot() : null;
    ws.onopen = async () => {
      if (!current()) return;
      // Backoff/failure counters reset only on real data (onmessage): a socket the worker opens then rejects must not loop forever.
      const wasConnected = this.everConnected;
      // Socket open is not "Live": wait for the first real message from the worker.
      if (this.status === "setup") { this.status = "connecting"; }
      const topics = [...this.topics.keys()];
      if (topics.length) ws.send(JSON.stringify({ op: "sub", topics }));
      // Events missed while disconnected cannot be replayed: refresh the snapshot and say so.
      await (earlySnapshot ?? refreshSnapshot());
      for (const t of topics) if (t.startsWith("market:") && current()) await this.loadMarket(t.slice(7), current);
      if (!current()) return;
      if (wasConnected) this.gapNotice = `Reconnected at ${new Date().toLocaleTimeString()} — snapshot refreshed; swaps during the gap may be missing from the tape.`;
      this.notify();
    };
    ws.onmessage = (ev) => {
      if (!current()) return; // late message from a replaced socket
      const msg: any = parseWorkerMessage(ev.data);
      if (!msg) return; // malformed/unknown: never marks Live
      socketData = true;
      this.lastMessageAt = Date.now();
      if (this.status !== "connected") { this.status = "connected"; this.everConnected = true; this.backoff = 1000; this.wsFailures = 0; this.setupKind = null; this.waker.cancel(); }
      if (msg.reference) this.reference = msg.reference;
      if (typeof msg.seq === "number") this.seq = msg.seq;
      if (msg.type === "batch") {
        const marketRows=msg.markets as MarketSummary[];
        if(!snapshotDone) for(const m of marketRows) if(afterStart.size<MAX_MARKETS&&typeof m?.id==="string") afterStart.add(m.id);
        this.rememberMarkets(marketRows);
        const tapeBatch = new Map<string, Trade[]>();
        for (const t of msg.trades as unknown[]) {
          if (!tradeForMarket(t) || !this.tapes.has(t.marketId)) continue;
          const rows = tapeBatch.get(t.marketId) ?? [];
          rows.push(t);
          tapeBatch.set(t.marketId, rows);
        }
        for (const [id, rows] of tapeBatch) this.rememberTape(id, mergeTape(id, this.tapes.get(id) ?? [], rows));
        // Read-only chart nudge: new verified swaps for a viewed market; the chart refetches its timeframe.
        if (Array.isArray(msg.charts)) for (const id of msg.charts) this.chartListeners.get(id)?.forEach((f) => f());
      }
      this.notify();
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.wsFailures++;
      // Heartbeat says alive but the socket never opens: likely PUBLIC_URL/ALLOWED_ORIGINS, not a dead host.
      if (!this.everConnected && this.wsFailures >= 3) this.setup("unreachable", `The market service checks in, but this browser can't open its live connection (${this.workerUrl}). Check its PUBLIC_URL and that ALLOWED_ORIGINS includes ${location.origin}.`);
      else if (this.status !== "setup") this.status = "reconnecting";
      this.notify();
      const alive = this.reachable();
      if (!alive) { this.setup("offline", `The market service stopped responding${this.lastHeartbeatAt ? ` (last check-in ${new Date(this.lastHeartbeatAt).toLocaleString()})` : ""}.`); this.notify(); return; }
      const wait = Math.min(this.backoff, 20_000);
      this.backoff *= 2;
      this.reconnectTimer = setTimeout(() => { this.reconnectTimer = null; if (!this.ws) this.connect(); }, wait);
    };
  }

  async loadSnapshot(stillCurrent: () => boolean = () => true,
    guard?: { updated:ReadonlySet<string>; socketData:()=>boolean }) {
    const url = this.workerUrl;
    if (!url) return;
    try {
      const r = await workerFetch(`${url}/api/snapshot`);
      if(!r.ok)return;
      const j = await r.json();
      if (!stillCurrent() || this.workerUrl !== url || !Array.isArray(j?.markets) || !Number.isSafeInteger(j.seq)) return;
      if (!guard?.socketData()) { this.reference = j.reference; this.seq = j.seq; }
      // The websocket may already have newer entries (or a new worker instance).
      this.rememberMarkets(j.markets.slice(0,600).filter((m:MarketSummary)=>m && !guard?.updated.has(m.id)));
      this.notify();
    } catch { /* surfaced through status */ }
  }

  async loadMarket(id: string, stillCurrent: () => boolean = () => true) {
    const url = this.workerUrl;
    if (!url || !stillCurrent()) return null;
    const sourceGeneration = this.tapeGeneration;
    if (!this.tapes.has(id)) this.rememberTape(id, []);
    const r = await workerFetch(`${url}/api/markets/${encodeURIComponent(id)}`);
    if (!r.ok) return null;
    const j = await r.json();
    if (!stillCurrent() || this.workerUrl !== url || this.tapeGeneration !== sourceGeneration || j?.market?.id !== id) return null;
    this.reference = j.reference;
    this.rememberMarkets([j.market, ...(j.siblings ?? [])] as MarketSummary[]);
    this.rememberTape(id, mergeTape(id, this.tapes.get(id) ?? [], Array.isArray(j.tape) ? j.tape : []));
    this.notify();
    return j.market as MarketSummary;
  }

  async candles(id: string, tf: string) {
    const url = this.workerUrl;
    if (!url) return null;
    try {
      const r = await workerFetch(`${url}/api/candles?market=${encodeURIComponent(id)}&tf=${tf}`);
      if (!r.ok) return null;
      const j = (await r.json()) as { candles: import("./types").Candle[]; note: string; historyFrom: number | null; quoteCcy: string | null };
      return this.workerUrl === url ? j : null; // reply from a previous worker host: drop it
    } catch { return null; }
  }

  /** Subscribe to "new verified swaps" nudges for a market (sent over the existing worker socket). */
  onChart = (id: string, f: () => void) => {
    let set = this.chartListeners.get(id);
    if (!set) this.chartListeners.set(id, (set = new Set()));
    set.add(f);
    return () => { set!.delete(f); if (!set!.size) this.chartListeners.delete(id); };
  };

  /** Read-only on-chain history (chart only). Returns null on network failure/timeout so callers keep their last snapshot. */
  async history(id: string, tf: string, signal?: AbortSignal, opts: { retry?: boolean } = {}) {
    const url = this.workerUrl;
    if (!url || signal?.aborted) return null;
    // Own timeout (not AbortSignal.any/timeout, which older iOS Safari lacks) so a suspended request can't hang polling.
    const ctl = new AbortController();
    const onAbort = () => ctl.abort();
    signal?.addEventListener("abort", onAbort);
    const t = setTimeout(() => ctl.abort(), 15_000);
    try {
      const r = await workerFetch(`${url}/api/history?market=${encodeURIComponent(id)}&tf=${encodeURIComponent(tf)}${opts.retry ? "&retry=1" : ""}`, { signal: ctl.signal, cache: "no-store" });
      if (!r.ok) return null;
      const j = (await r.json()) as import("./types").ChartHistory;
      // The worker host changed while this was in flight: never let the old host's reply be merged or cached.
      return this.workerUrl === url && !signal?.aborted ? j : null;
    } catch { return null; } finally { clearTimeout(t); signal?.removeEventListener("abort", onAbort); }
  }

  watch(topic: string) {
    const n = this.topics.get(topic) ?? 0;
    this.topics.set(topic, n + 1);
    if (n === 0 && this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ op: "sub", topics: [topic] }));
    }
    return () => {
      const c = (this.topics.get(topic) ?? 1) - 1;
      if (c <= 0) {
        this.topics.delete(topic);
        if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ op: "unsub", topics: [topic] }));
      } else this.topics.set(topic, c);
    };
  }
}

export const feed = new FeedClient();

/** Re-renders (batched) whenever the feed changes. */
export function useFeed(topic?: string) {
  useEffect(() => { feed.start(); }, []);
  useEffect(() => (topic ? feed.watch(topic) : undefined), [topic]);
  useSyncExternalStore(feed.subscribe, feed.getVersion, () => 0);
  return feed;
}
