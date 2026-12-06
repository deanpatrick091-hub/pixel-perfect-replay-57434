import type { Candle, ChartHistory } from "../feed/types";

const KEY = "bondfire.chart.revisit.v1";
const MAX_AGE = 24 * 60 * 60 * 1000;
const MAX_MARKETS = 12;
const MAX_BARS = 240;
const MAX_TEXT = 520_000;
const ID = /^solana:(curve|pool):[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export interface SavedChart {
  market: string;
  at: number;
  kind: "curve" | "amm";
  candles: Candle[];
}
type StorageReadWrite = Pick<Storage, "getItem" | "setItem">;
const area = (): StorageReadWrite | null => {
  try { return typeof window === "undefined" ? null : window.localStorage; } catch { return null; }
};
const count = (n: number) => Number.isSafeInteger(n) && n >= 0;
const pos = (n: number) => Number.isFinite(n) && n > 0;

function row(c: Candle | null, i: number, list: (Candle | null)[]) {
  return !!c && Number.isSafeInteger(c.t) && c.t > 0 && (i === 0 || c.t > (list[i - 1]?.t ?? Infinity)) &&
    pos(c.l) && pos(c.v) && Number.isFinite(c.h) && Number.isFinite(c.o) && Number.isFinite(c.c) &&
    c.l <= Math.min(c.o, c.c) && Math.max(c.o, c.c) <= c.h &&
    count(c.buys) && count(c.sells) && c.buys + c.sells > 0 &&
    [c.buyVolume, c.sellVolume].every(n => n == null || (Number.isFinite(n) && n >= 0));
}
function valid(x: SavedChart | null, now: number) {
  return !!x && typeof x.market === "string" && ID.test(x.market) && Number.isSafeInteger(x.at) &&
    x.at <= now && now - x.at <= MAX_AGE && x.kind === (x.market.startsWith("solana:pool:") ? "amm" : "curve") &&
    Array.isArray(x.candles) && x.candles.length > 0 && x.candles.length <= MAX_BARS &&
    x.candles.every(row) && x.candles.at(-1)!.t <= Math.floor(x.at / 1000) + 2;
}
function list(storage: StorageReadWrite | null, now: number): SavedChart[] {
  try {
    const raw = storage?.getItem(KEY);
    if (!raw || raw.length > MAX_TEXT) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length <= MAX_MARKETS ? parsed.filter(x => valid(x, now)) : [];
  } catch { return []; }
}
export function readSavedChart(market: string, now = Date.now(), storage = area()) {
  if (!ID.test(market)) return null;
  return list(storage, now).find(x => x.market === market) ?? null;
}
export function updateSavedChart(d: ChartHistory, now = Date.now(), storage = area()) {
  if (!storage || !ID.test(d.market) || d.tf !== "1s") return;
  const expected = d.market.startsWith("solana:pool:") ? "amm" : "curve";
  if (d.marketKind !== expected || d.provisionalSwaps !== 0 ||
      (expected === "amm" ? d.poolVerified !== true || d.support?.status !== "pool_verified" ||
          d.source !== "solana-rpc:pumpswap-buy-sell-event" : d.support?.status !== "supported" ||
          d.source !== "solana-rpc:pump-trade-event")) return;
  const all = list(storage, now);
  const prior = all.find(x => x.market === d.market);
  try {
    if (!d.candles.length && d.state === "empty" && d.coverage === "complete") {
      if (prior) storage.setItem(KEY, JSON.stringify(all.filter(x => x.market !== d.market)));
      return;
    }
    if ((d.state !== "ok" && d.state !== "partial") || !d.candles.length) return;
    // Save whole bars, never synthesize anything, never copy feed/quotes/account data, never combine windows.
    const candles = d.candles.slice(-MAX_BARS).map(({t,o,h,l,c,v,buys,sells,buyVolume,sellVolume}) =>
      ({t,o,h,l,c,v,buys,sells,...(buyVolume != null ? {buyVolume} : {}), ...(sellVolume != null ? {sellVolume} : {})}));
    const next: SavedChart = { market: d.market, kind: expected, at: now, candles };
    if (!valid(next, now)) return;
    if (prior && prior.candles.at(-1)!.t > candles.at(-1)!.t && d.coverage !== "complete") return;
    if (prior && JSON.stringify(prior.candles) === JSON.stringify(candles) && now-prior.at < 60_000) return;
    storage.setItem(KEY, JSON.stringify([next, ...all.filter(x => x.market !== d.market)].slice(0,MAX_MARKETS)));
  } catch { /* Private mode, blocked or full localStorage must not prevent a worker response. */ }
}
