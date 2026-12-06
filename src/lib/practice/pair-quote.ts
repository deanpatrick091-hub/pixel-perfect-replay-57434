import { useEffect, useState } from "react";
import type { MarketSummary, Reference } from "@/lib/feed/types";
import { quoteIsFresh, type PracticeQuote } from "./ledger";

type Identity = { marketId: string; mint: string; symbol: string | null };
const marketPattern = /^solana:(curve|pool):([1-9A-HJ-NP-Za-km-z]{32,44})$/;
const wsol = "So11111111111111111111111111111111111111112";
const refreshMs = 30_000;

const toPositive = (value: unknown): number | null => {
  if (typeof value !== "string" || !/^(?:\d+(?:\.\d+)?)(?:e[+-]?\d+)?$/i.test(value)) return null;
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : null;
};

export function parsePairQuote(value: unknown, expected: Identity, at = Date.now()): PracticeQuote | null {
  const match = marketPattern.exec(expected.marketId);
  if (!match || !value || typeof value !== "object" || !("pairs" in value) || !Array.isArray(value.pairs)) return null;
  const dex = match[1] === "curve" ? "pumpfun" : "pumpswap";
  const pairs = value.pairs.filter(p => p && p.chainId === "solana" && p.dexId === dex
    && p.pairAddress === match[2] && p.baseToken?.address === expected.mint && p.quoteToken?.address === wsol);
  if (pairs.length !== 1) return null;
  const usd = toPositive(pairs[0].priceUsd);
  const sol = toPositive(pairs[0].priceNative);
  return usd && sol ? { ...expected, usd, sol, at } : null;
}

export async function fetchPairQuote(expected: Identity, signal: AbortSignal) {
  const match = marketPattern.exec(expected.marketId);
  if (!match) return null;
  const response = await fetch(`https://api.dexscreener.com/latest/dex/pairs/solana/${match[2]}`,
    { signal, redirect: "error", cache: "no-store", credentials: "omit" });
  if (!response.ok) return null;
  const observedAt = Date.now();
  const upstreamDate = Date.parse(response.headers.get("date") ?? "");
  const cacheAgeMs = Number(response.headers.get("age") ?? 0) * 1000;
  const at = Math.min(observedAt - (Number.isFinite(cacheAgeMs) && cacheAgeMs > 0 ? cacheAgeMs : 0),
    Number.isFinite(upstreamDate) ? upstreamDate : observedAt);
  const q = parsePairQuote(await response.json(), expected, at);
  return quoteIsFresh(q) ? q : null;
}

/** Practice pricing only; never supply this price to a candle, a real order, or the market statistics. */
export function marketPracticeQuote(m: MarketSummary | undefined, reference: Reference | null, now = Date.now()) {
  const ref = reference?.["SOL/USD"];
  if (!m || m.chain !== "solana" || m.quoteCcy !== "SOL" || m.status !== "active" || !m.quoteModel
    || !m.priceQuote || !m.stateUpdatedAt || !ref?.fresh || !ref.price || !ref.updatedAt) return null;
  const q = { marketId: m.id, mint: m.mint, symbol: m.symbol, usd: m.priceQuote * ref.price, sol: m.priceQuote,
    at: Math.min(m.stateUpdatedAt, ref.updatedAt) };
  return quoteIsFresh(q, now) ? q : null;
}

export function usePairQuote(m: MarketSummary | undefined, main: PracticeQuote | null) {
  const id = m?.id, address = m?.address, mint = m?.mint, symbol = m?.symbol ?? null;
  const direct = Boolean(m && m.chain === "solana" && m.quoteCcy === "SOL" && m.status === "active" && marketPattern.exec(m.id)?.[2] === address);
  const hasPrimary = main?.marketId === id && main?.mint === mint && quoteIsFresh(main);
  const [quote, setQuote] = useState<PracticeQuote | null>(null);
  useEffect(() => {
    if (!direct || !id || !mint || hasPrimary) return;
    let disposed = false, last = -Infinity, current: AbortController | null = null;
    const refresh = async () => {
      if (disposed || current || document.visibilityState === "hidden" || Date.now() - last < refreshMs) return;
      last = Date.now();
      const c = new AbortController(); current = c;
      const timeout = setTimeout(() => c.abort(), 4500);
      try {
        const next = await fetchPairQuote({ marketId: id, mint, symbol }, c.signal);
        if (next && !disposed && !c.signal.aborted) setQuote(next);
      } catch { /* The ticket stays unavailable if no current exact pair can be verified. */ }
      finally { clearTimeout(timeout); current = null; }
    };
    void refresh();
    const timer = setInterval(refresh, refreshMs);
    document.addEventListener("visibilitychange", refresh);
    return () => { disposed = true; current?.abort(); clearInterval(timer); document.removeEventListener("visibilitychange", refresh); };
  }, [direct, id, mint, symbol, hasPrimary]);
  return hasPrimary ? main : direct && quote?.marketId === id && quote?.mint === mint && quoteIsFresh(quote) ? quote : null;
}
