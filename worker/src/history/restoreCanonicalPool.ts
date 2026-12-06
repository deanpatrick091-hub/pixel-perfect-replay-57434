import { PublicKey } from "@solana/web3.js";
import { marketId, CHART_ONLY_MIGRATION, type Market } from "../store.ts";
import type { DexPair } from "../dexscreener.ts";
import { migrationAddresses } from "./verifyMigration.ts";
import { PUMPSWAP_PROGRAM, WSOL, verifyPoolAccount } from "./pumpSwapEvents.ts";

export const canonicalPoolId = /^solana:pool:([1-9A-HJ-NP-Za-km-z]{32,44})$/;
const GAP_MS = 15_000, DAY_MS = 86_400_000, MAX_PER_DAY = 96;
const MAX_CACHE = 128, MISS_MS = 25_000, HIT_MS = 30 * 60_000;
type Entry = { market: Market | null; until: number; definite: boolean };

export function createCanonicalChartLookup(o: {
  enabled: boolean;
  cooling: () => boolean;
  indexPair: (pool: string) => Promise<DexPair | null>;
  rpc: <T>(method: string, args: unknown[], priority: 1) => Promise<T>;
  now?: () => number;
}) {
  const now = o.now ?? Date.now;
  const entries = new Map<string, Entry>();
  const inFlight = new Map<string, Promise<Market | null>>();
  let nextAt = 0, day = -1, starts = 0;
  const stats = { probes: 0, verified: 0, notCanonical: 0, unavailable: 0 };
  function save(id: string, market: Market | null, definite = false) {
    entries.delete(id);
    entries.set(id, { market, until: now() + (market ? HIT_MS : MISS_MS), definite });
    if (entries.size > MAX_CACHE) entries.delete(entries.keys().next().value!);
    return market;
  }
  async function probe(id: string, address: string): Promise<Market | null> {
    try {
      // Establish identity directly from a finalized account. An external listing outage must not block the native chart.
      const r = await o.rpc<{ value?: { owner?: string; data?: unknown } }>("getAccountInfo",
        [address, { encoding: "base64", commitment: "finalized" }], 1);
      const account = r?.value;
      if (account == null) return save(id, null);
      let mint: string;
      try {
        if (account.owner !== PUMPSWAP_PROGRAM || !Array.isArray(account.data) ||
            account.data[1] !== "base64" || typeof account.data[0] !== "string" || account.data[0].length > 2048) throw new Error("account");
        const bytes = Buffer.from(account.data[0], "base64");
        mint = new PublicKey(bytes.subarray(43, 75)).toBase58();
        verifyPoolAccount(address, mint, account);
      } catch { stats.notCanonical++; return save(id, null, true); }
      const proof = migrationAddresses(mint);
      if (!proof || proof.pool !== address) { stats.notCanonical++; return save(id, null, true); }
      const m: Market = {
        id, chain: "solana", kind: "amm", address, mint, venue: "pumpswap", quoteCcy: "SOL",
        name: null, symbol: null, imageUri: null, launchedAt: 0,
        status: "active", stage: "migrated", curveProgress: null,
        reserveQuote: null, reserveBase: null, priceQuote: null, totalSupply: null, circulatingSupply: null,
        liquidityUsd: null, liquidityAt: null, tradeFeed: "unavailable", quoteModel: null,
        stateSource: CHART_ONLY_MIGRATION, stateUpdatedAt: null, migratedTo: null,
        migratedFrom: marketId("solana", "curve", proof.curve), lastTradeAt: null, launchSignature: null,
      };
      stats.verified++;
      // Never write to Store, the paper database or the market feed. Only read-only routes use this cache.
      save(id, m);
      // Optional labels use the same guarded free DEX client without delaying or authorizing the chart.
      // If the lookup fails or the index disagrees on identity, the chart remains available without labels.
      void Promise.resolve().then(() => o.indexPair(address)).then(pair => {
        if (entries.get(id)?.market !== m || !pair || pair.chainId !== "solana" || pair.dexId !== "pumpswap" ||
            pair.pairAddress !== address || pair.baseToken?.address !== mint || pair.quoteToken?.address !== WSOL) return;
        const label = (v: unknown, max: number) => typeof v === "string" ? v.slice(0, max) : null;
        const created = pair.pairCreatedAt;
        save(id, { ...m, name: label(pair.baseToken?.name, 120), symbol: label(pair.baseToken?.symbol, 40),
          launchedAt: typeof created === "number" && created > 0 && created < now() + 60_000 ? created : 0 });
      }).catch(() => {});
      return m;
    } catch { stats.unavailable++; return save(id, null); }
  }
  async function get(id: string): Promise<Market | null> {
    const address = canonicalPoolId.exec(id)?.[1];
    if (!o.enabled || !address) return null;
    const t = now(), cached = entries.get(id);
    if (cached && t < cached.until) return cached.market;
    const running = inFlight.get(id);
    if (running) return running;
    const today = Math.floor(t / DAY_MS);
    if (today !== day) { day = today; starts = 0; }
    if (inFlight.size || t < nextAt || starts >= MAX_PER_DAY || o.cooling()) return null;
    starts++;
    stats.probes++;
    nextAt = t + GAP_MS;
    const request = probe(id, address).finally(() => inFlight.delete(id));
    inFlight.set(id, request);
    return request;
  }
  function pending(id: string) {
    if (!o.enabled || !canonicalPoolId.test(id)) return false;
    const cached = entries.get(id);
    return !(cached?.definite && now() < cached.until);
  }
  return { get, pending, stats };
}
