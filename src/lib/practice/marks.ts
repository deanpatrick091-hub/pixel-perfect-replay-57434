import { workerFetch } from "@/lib/feed/worker-access";
import { useEffect, useMemo, useState } from "react";
import { safeServiceUrl } from "@/lib/feed/wake";
import { parsePairQuote } from "./pair-quote";
import { QUOTE_MS, quoteIsFresh, type PracticePosition, type PracticeQuote } from "./ledger";

const BATCH_SIZE = 30;
export const MARK_REFRESH_MS = 5_000;
const WORKER_FALLBACK_MS = 30_000;
const MARK_RETRY_MS = 30_000;
let providerBackoffUntil = 0;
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

export function mergePracticeMark(existing: PracticeQuote | undefined, candidate: PracticeQuote | null, now = Date.now()) {
  if (!quoteIsFresh(candidate, now)) return quoteIsFresh(existing ?? null, now) ? existing : undefined;
  return !existing || candidate.at >= existing.at ? candidate : existing;
}

function asOf(res: Response, now = Date.now()) {
  const date = Date.parse(res.headers.get("date") ?? "");
  const age = Number(res.headers.get("age") ?? 0);
  return Math.min(Number.isFinite(date) ? date : now, now - (Number.isFinite(age) && age > 0 ? age * 1000 : 0));
}

/** Read-only valuation prices. This path never changes the chart or the order's fill price. */
export function usePracticeMarks(positions: PracticePosition[], workerUrl: string | null = null, preferredMint?: string) {
  const url = safeServiceUrl(workerUrl, { allowLocalHttp: !import.meta.env.PROD });
  const key = JSON.stringify(positions.filter(p => MARKET.test(p.marketId) && ADDRESS.test(p.mint))
    .map(({ marketId, mint, symbol }) => ({ marketId, mint, symbol })).sort((a, b) => a.mint.localeCompare(b.mint)));
  const identities = useMemo(() => JSON.parse(key) as PositionIdentity[], [key]);
  const [quotes, setQuotes] = useState(noMarks);

  useEffect(() => {
    if (!identities.length) return;
    let stopped = false, busy = false, lastRequest = -Infinity, lastFallback = -Infinity, cursor = 0, fallbackCursor = 0;
    let current: AbortController | null = null;
    const visible = () => document.visibilityState !== "hidden";
    const primary = identities.find(p => p.mint === preferredMint);
    const rest = identities.filter(p => p !== primary);
    const refresh = async () => {
      const now = Date.now();
      if (stopped || busy || !visible() || now - lastRequest < MARK_REFRESH_MS || now < providerBackoffUntil) return;
      lastRequest = now;
      const batch = primary ? [primary] : [];
      const count = Math.min(BATCH_SIZE - batch.length, rest.length);
      for (let i = 0; i < count; i++) batch.push(rest[cursor++ % rest.length]!);
      if (!batch.length) return;
      const ctrl = new AbortController(); current = ctrl; busy = true;
      const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
      try {
        const addresses = [...new Set(batch.map(p => MARKET.exec(p.marketId)![1]))];
        const request = { signal: ctrl.signal, redirect: "error", credentials: "omit", cache: "no-store" } as const;
        const res = await fetch(`https://api.dexscreener.com/latest/dex/pairs/solana/${addresses.join(",")}`, request);
        if (res.status === 429 || res.status === 503) {
          // Back off the public feed across the ticket and Portfolio in this tab.
          const delay = Number(res.headers.get("retry-after") ?? 0) * 1000;
          providerBackoffUntil = Date.now() + Math.max(MARK_RETRY_MS, Number.isFinite(delay) ? Math.min(delay, 300_000) : 0);
          return;
        }
        const at = asOf(res);
        const data: unknown = res.ok ? await res.json() : null;
        const valid = batch.flatMap(p => {
          const q = parsePairQuote(data, p, at);
          return quoteIsFresh(q) ? [q] : [];
        });
        const accepted = () => !stopped && !ctrl.signal.aborted && visible();
        const publish = (next: PracticeQuote[]) => {
          if (!accepted() || !next.length) return;
          setQuotes(old => {
            const live = Object.fromEntries(Object.entries(old).filter(([, v]) => quoteIsFresh(v)));
            for (const q of next) {
              const merged = mergePracticeMark(live[q.mint], q);
              if (merged) live[q.mint] = merged;
            }
            return live;
          });
        };
        publish(valid);
        // A small, slower read-only fallback for exact markets absent on the public index.
        const covered = new Set(valid.map(p => p.mint));
        const missing = batch.filter(p => !covered.has(p.mint));
        if (accepted() && url && missing.length && Date.now() - lastFallback >= WORKER_FALLBACK_MS) {
          lastFallback = Date.now();
          const p = missing[fallbackCursor++ % missing.length]!;
          const result = await workerFetch(`${url}/api/dex-stats?market=${encodeURIComponent(p.marketId)}`, request);
          const fallback = result.ok ? parsePracticeMark(await result.json(), p) : null;
          if (fallback) publish([fallback]);
        }
      } catch { /* Keep still-fresh marks, then revert to a clearly labeled last fill. */ }
      finally { clearTimeout(timer); current = null; busy = false; }
    };
    const onVisibility = () => {
      if (!visible()) current?.abort();
      else { lastRequest = -Infinity; void refresh(); }
    };
    void refresh();
    const timer = setInterval(refresh, MARK_REFRESH_MS);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stopped = true; current?.abort(); clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [identities, url, preferredMint]);

  useEffect(() => {
    const expiry = Math.min(...Object.values(quotes).map(q => q.at + QUOTE_MS));
    if (!Number.isFinite(expiry)) return;
    const timer = setTimeout(() => setQuotes(previous => previous === quotes
      ? Object.fromEntries(Object.entries(previous).filter(([, q]) => quoteIsFresh(q))) : previous
    ), Math.max(0, expiry - Date.now()) + 1);
    return () => clearTimeout(timer);
  }, [quotes]);

  return quotes;
}
