import { pairAt } from "./dexscreener.ts";
import type { Market } from "./store.ts";

const WSOL = "So11111111111111111111111111111111111111112";
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const WINDOWS = ["m5", "h1", "h6", "h24"] as const;
type Window = typeof WINDOWS[number];
type Identity = Pick<Market, "id" | "address" | "mint" | "chain" | "venue" | "quoteCcy" | "kind">;
const finite = (v: unknown) => typeof v === "number" && Number.isFinite(v) ? v : null;
const nonnegative = (v: unknown) => { const n = finite(v); return n != null && n >= 0 ? n : null; };
const count = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;
const decimal = (v: unknown) => {
  if (typeof v !== "string" || v.length > 80 || !/^(?:\d+)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(v)) return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};

export function supportsDexMarket(m: Identity) {
  const exactVenue = m.kind === "curve" ? m.venue === "pumpfun" : m.kind === "amm" && m.venue === "pumpswap";
  return m.chain === "solana" && m.quoteCcy === "SOL" && exactVenue
    && ADDRESS.test(m.address) && ADDRESS.test(m.mint) && m.mint !== WSOL
    && m.id === `solana:${m.kind === "curve" ? "curve" : "pool"}:${m.address}`;
}

/** Display only: exact market, base, quote and venue or no data. Do not estimate missing fields. */
export function dexMarketStats(m: Identity, pair: unknown, asOf: number) {
  if (!supportsDexMarket(m) || !Number.isSafeInteger(asOf) || asOf <= 0) return null;
  if (!pair || typeof pair !== "object") return null;
  const p = pair as {
    chainId?: string; pairAddress?: string; dexId?: string; baseToken?: { address?: string }; quoteToken?: { address?: string };
    priceUsd?: string; priceNative?: string; marketCap?: number; fdv?: number; liquidity?: { usd?: number };
    volume?: Partial<Record<Window, number>>; priceChange?: Partial<Record<Window, number>>;
    txns?: Partial<Record<Window, { buys?: number; sells?: number }>>;
  };
  if (p.chainId !== m.chain || p.dexId !== m.venue || p.pairAddress !== m.address
      || p.baseToken?.address !== m.mint || p.quoteToken?.address !== WSOL) return null;
  const windows = Object.fromEntries(WINDOWS.map(w => [w, {
    changePct: finite(p.priceChange?.[w]), volumeUsd: nonnegative(p.volume?.[w]),
    buys: count(p.txns?.[w]?.buys), sells: count(p.txns?.[w]?.sells),
  }])) as Record<Window, { changePct: number | null; volumeUsd: number | null; buys: number | null; sells: number | null }>;
  return { source: "DexScreener" as const, asOf, marketId: m.id, address: m.address, mint: m.mint, quoteCcy: "SOL" as const,
    priceUsd: decimal(p.priceUsd), priceNative: decimal(p.priceNative),
    marketCapUsd: nonnegative(p.marketCap), fdvUsd: nonnegative(p.fdv), liquidityUsd: nonnegative(p.liquidity?.usd), windows };
}

export async function readDexMarketStats(m: Identity) {
  if (!supportsDexMarket(m)) return null;
  const hit = await pairAt(m.address);
  if (!hit || Date.now() - hit.at > 90_000) return null;
  return dexMarketStats(m, hit.pair, hit.at);
}
