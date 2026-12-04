import type { MarketSummary } from "@/lib/feed/types";

// Unit-test fixture only; never supplied to the application or live chart.
export const testMarket = (): MarketSummary => ({
  id: "solana:amm:test", chain: "solana", kind: "amm", address: "test-pool", mint: "test-mint",
  venue: "PumpSwap", quoteCcy: "SOL", name: "Test", symbol: "TEST", imageUri: null,
  launchedAt: 1, status: "active", stage: "migrated", curveProgress: null, priceQuote: 0.001,
  reserveQuote: 100, reserveBase: 100000, totalSupply: null, circulatingSupply: null,
  liquidityQuote: null, liquidityUsd: null, liquidityAt: null, tradeFeed: "live",
  quoteModel: "cpmm_reserves", stateUpdatedAt: Date.now(), migratedTo: null, migratedFrom: null,
  lastTradeAt: Date.now(), stats: null,
});