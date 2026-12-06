import { useEffect, useMemo, useState } from "react";
import { safeServiceUrl } from "@/lib/feed/wake";
import { fetchPairQuote } from "./pair-quote";
import { QUOTE_MS, quoteIsFresh, type PracticePosition, type PracticeQuote } from "./ledger";

const BATCH_SIZE = 6;
const REFRESH_MS = 30_000;
const TIMEOUT_MS = 4_000;
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const MARKET = /^solana:(?:curve|pool):([1-9A-HJ-NP-Za-km-z]{32,44})$/;
const noMarks: Record<string, PracticeQuote> = {};
type PositionIdentity = Pick<PracticePosition, "marketId" | "mint" | "symbol">;

export function parsePracticeMark(value: unknown, position: PositionIdentity, now = Date.now()): PracticeQuote | null {
  const address = MARKET.exec(position.marketId)?.[1];
  if (!address || !ADDRESS.test(position.mint) || !value || typeof value !== "object") return null;
  const d = value as Record<string, unknown>;
  if (d["source"] !== "DexScreener" || d["marketId"] !== position.marketId || d["address"] !== address ||
      d["mint"] !== position.mint || d["quoteCcy"] !== "SOL" || typeof d["priceUsd"] !== "number" || typeof d["asOf"] !== "number") return null;
  const q = {
    marketId: position.marketId, mint: position.mint, symbol: position.symbol, usd: d["priceUsd"],
    sol: typeof d["priceNative"] === "number" && Number.isFinite(d["priceNative"]) && d["priceNative"] > 0 ? d["priceNative"] : null,
    at: d["asOf"],
  };
  return q.at > 0 && quoteIsFresh(q, now) ? q : null;
}

/** Bounded, read-only position marks. Never use this polling path for execution or chart data. */
export function usePracticeMarks(positions: PracticePosition[], workerUrl: string | null) {
  const url = safeServiceUrl(workerUrl, { allowLocalHttp: !import.meta.env.PROD });
  const key = JSON.stringify(positions.filter(p => MARKET.test(p.marketId) && ADDRESS.test(p.mint))
    .map(({ marketId, mint, symbol }) => ({ marketId, mint, symbol })).sort((a, b) => a.mint.localeCompare(b.mint)));
  const identities = useMemo(() => JSON.parse(key) as PositionIdentity[], [key]);
  const [state, setState] = useState<{ url: string; quotes: Record<string, PracticeQuote> } | null>(null);

  useEffect(() => {
    if (!url || !identities.length) return;
    let disposed = false, busy = false, lastCycle = -Infinity, cursor = 0;
    let current: AbortController | null = null;
    const visible = () => document.visibilityState !== "hidden";
    const refresh = async () => {
      if (disposed || busy || !visible() || Date.now() - lastCycle < REFRESH_MS) return;
      lastCycle = Date.now();
      busy = true;
      try {
        for (let i = 0; i < Math.min(BATCH_SIZE, identities.length) && !disposed && visible(); i++) {
          const position = identities[cursor++ % identities.length]!;
          const ctrl = new AbortController();
          current = ctrl;
          const timeout = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
          try {
            const res = await fetch(`${url}/api/dex-stats?market=${encodeURIComponent(position.marketId)}`, {
              signal: ctrl.signal, redirect: "error", credentials: "omit",
            });
            // Honor the service's backpressure by skipping the rest of this round.
            if (res.status === 429 || res.status === 503) break;
            const q = (res.ok ? parsePracticeMark(await res.json(), position) : null) ?? await fetchPairQuote(position, ctrl.signal);
            if (!disposed && !ctrl.signal.aborted && visible() && q) {
              setState(previous => {
                const quotes = previous?.url === url ? previous.quotes : noMarks;
                if ((quotes[q.mint]?.at ?? 0) > q.at) return previous;
                const fresh = Object.fromEntries(Object.entries(quotes).filter(([, v]) => quoteIsFresh(v)));
                return { url, quotes: { ...fresh, [q.mint]: q } };
              });
            }
          } catch { /* A missing or stale mark uses the last fill, never a different pair. */ }
          finally { clearTimeout(timeout); current = null; }
        }
      } finally { busy = false; }
    };
    const onVisibility = () => { if (visible()) void refresh(); else current?.abort(); };
    void refresh();
    const timer = setInterval(refresh, REFRESH_MS);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      disposed = true;
      current?.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [identities, url]);

  useEffect(() => {
    if (!state) return;
    const expiry = Math.min(...Object.values(state.quotes).map(q => q.at + QUOTE_MS));
    if (!Number.isFinite(expiry)) return;
    const timer = setTimeout(() => setState(previous => previous === state ? {
      url: state.url, quotes: Object.fromEntries(Object.entries(state.quotes).filter(([, q]) => quoteIsFresh(q))),
    } : previous), Math.max(0, expiry - Date.now()) + 1);
    return () => clearTimeout(timer);
  }, [state]);

  return state?.url === url ? state.quotes : noMarks;
}
