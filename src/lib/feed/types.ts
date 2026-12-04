export interface WindowStats { volumeQuote: number; buys: number; sells: number; changePct: number | null }

export interface MarketSummary {
  id: string; chain: string; kind: "curve" | "amm"; address: string; mint: string; venue: string; quoteCcy: string;
  name: string | null; symbol: string | null; imageUri: string | null; launchedAt: number;
  status: "active" | "migrated" | "retired"; stage: "new" | "final_stretch" | "migrated";
  curveProgress: number | null; priceQuote: number | null; reserveQuote: number | null; reserveBase: number | null;
  totalSupply: number | null; circulatingSupply: number | null; liquidityQuote: number | null;
  liquidityUsd: number | null; liquidityAt: number | null; tradeFeed: "live" | "unavailable" | "unverified";
  quoteModel: string | null; stateUpdatedAt: number | null; migratedTo: string | null; migratedFrom: string | null;
  lastTradeAt: number | null; stats: Record<"5m" | "1h" | "6h" | "24h", WindowStats> | null;
}

export interface Trade {
  id: string; marketId: string; signature: string; side: "buy" | "sell"; baseQty: number; quoteQty: number;
  quoteCcy: string; priceQuote: number; sourceTs: number | null; receivedAt: number; trader: string | null;
}

export interface Candle { t: number; o: number; h: number; l: number; c: number; v: number; buys: number; sells: number; buyVolume?: number; sellVolume?: number }

export interface Reference { "SOL/USD": { price: number | null; updatedAt: number | null; source: string; fresh: boolean } }

export type FeedStatus = "checking" | "setup" | "connecting" | "connected" | "reconnecting" | "stale";

/** USD per quote unit; null when stale/unavailable. */
export function quoteUsd(ref: Reference | null, ccy: string): number | null {
  if (ccy !== "SOL" || !ref) return null;
  const r = ref["SOL/USD"];
  return r?.fresh && r.price ? r.price : null;
}

export function marketUsd(m: MarketSummary, ref: Reference | null) {
  const q = quoteUsd(ref, m.quoteCcy);
  const price = m.priceQuote != null && q ? m.priceQuote * q : null;
  return {
    priceUsd: price,
    mcapUsd: price != null && m.circulatingSupply ? price * m.circulatingSupply : null,
    fdvUsd: price != null && m.totalSupply ? price * m.totalSupply : null,
    liquidityUsd: m.liquidityUsd ?? (m.liquidityQuote != null && q ? m.liquidityQuote * q : null),
    volUsd: (w: keyof NonNullable<MarketSummary["stats"]>) => (m.stats && q ? m.stats[w].volumeQuote * q : null),
  };
}

export type HistoryState = "ok" | "partial" | "empty" | "loading" | "rate_limited" | "unavailable" | "unsupported" | "unknown_market";
/** One coherent snapshot of polled, read-only on-chain history (never used for quotes or orders). */
export interface ChartHistory {
  market: string; tf: string; source: string; marketKind?: "curve" | "amm"; poolVerified?: boolean; support?: { status: string; detail: string | null }; delivery?: "polled" | "live+polled"; state: HistoryState; refreshing?: boolean; candles: Candle[]; swaps: number;
  /** Swaps decoded from the live notification's PumpSwap logs, awaiting their transaction check. */
  provisionalSwaps?: number;
  /** Recovered finalized swaps from separately verified bounded ranges (chart only; never quotes or execution). */
  archive?: { state: string; swaps?: number; ranges?: { startTs: number; endTs: number; swaps: number }[] };
  /** Worker process id: same instance + newer version = authoritative revision, not a restart. */
  instance?: string;
  version?: number; lastRateLimitAt?: number | null;
  backfill?: { state: "waiting" | "in_progress" | "done_start" | "done_limit" | "done_age"; listedSignatures: number; oldestListedTs: number | null; maxSignatures: number; maxAgeSec: number };
  /** Free Solana logsSubscribe hints for this viewed curve; swaps are still fetched and validated before charting. */
  live?: { state: "streaming" | "subscribing" | "reconnecting" | "unavailable" | "off"; hints: number; swaps: number; lastHintAt: number | null;
    hintToChartMs: number | null; chainToChartMs: number | null; hintToChartMedianMs?: number | null; chainToChartMedianMs?: number | null;
    logSwaps?: number; logConfirmed?: number; logMismatch?: number; logFallback?: number; logExpired?: number; reconnects: number; failedExcluded: number; error: string | null };
  lastSuccessAt: number | null; completedAt: number | null; error: string | null; failureAt?: number | null;
  /** lastSuccessAt = last successful RPC contact; lastDataAt = last time new swaps were added to the candles. */
  lastDataAt?: number | null; retryAt?: number | null; coverage?: "in_progress" | "complete" | "incomplete";
  scannedTransactions?: number; pendingTransactions?: number; missingTransactions?: number; rejectedEvents?: number;
  transportFailedTransactions?: number; droppedTransactions?: number; scanGaps?: number; trimmedSwaps?: number; trimmedBeforeTs?: number | null;
  oldestTs?: number | null; newestTs?: number | null; curveStatus?: "active" | "migrated" | "retired"; windowSignatures?: number; ttlSec?: number;
}
