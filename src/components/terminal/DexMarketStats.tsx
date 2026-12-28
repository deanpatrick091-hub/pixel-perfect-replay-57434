import { workerFetch } from "@/lib/feed/worker-access";
import { useEffect, useState, type ReactNode } from "react";
import type { PracticeQuote } from "@/lib/practice/ledger";
import type { MarketSummary } from "@/lib/feed/types";
import { fmtCompact, fmtPrice, fmtUsd } from "@/lib/format";
import { safeServiceUrl } from "@/lib/feed/wake";

const windows = { m5: "5m", h1: "1h", h6: "6h", h24: "24h" } as const;
type Window = keyof typeof windows;
type Identity = Pick<MarketSummary, "id" | "address" | "mint" | "quoteCcy">;
type Fields = { changePct: number | null; volumeUsd: number | null; buys: number | null; sells: number | null };
const nulls: Fields = { changePct: null, volumeUsd: null, buys: null, sells: null };
type Stats = {
  asOf: number; address: string; priceUsd: number | null; priceNative: number | null;
  marketCapUsd: number | null; fdvUsd: number | null; liquidityUsd: number | null;
  windows: Record<Window, Fields>;
};
const ok = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const n = (v: unknown) => ok(v) && v >= 0 ? v : null;
const ct = (v: unknown) => ok(v) && Number.isSafeInteger(v) && v >= 0 ? v : null;
const MAX_AGE = 90_000;
const FETCH_MS = 30_000;

export function parseDexMarketStats(body: unknown, m: Identity, now = Date.now()): Stats | null {
  if (!body || typeof body !== "object") return null;
  const d = body as Partial<Stats> & { source?: string; marketId?: string; mint?: string; quoteCcy?: string };
  if (d.source !== "DexScreener" || d.marketId !== m.id || d.address !== m.address || d.mint !== m.mint
      || d.quoteCcy !== "SOL" || m.quoteCcy !== "SOL" || !ok(d.asOf) || d.asOf <= 0 || d.asOf - now > 10_000 || now - d.asOf > MAX_AGE) return null;
  const values = Object.fromEntries((Object.keys(windows) as Window[]).map(w => {
    const x = d.windows?.[w];
    return [w, { changePct: ok(x?.changePct) ? x.changePct : null, volumeUsd: n(x?.volumeUsd), buys: ct(x?.buys), sells: ct(x?.sells) }];
  })) as Stats["windows"];
  return { asOf: d.asOf, address: m.address, priceUsd: n(d.priceUsd), priceNative: n(d.priceNative),
    marketCapUsd: n(d.marketCapUsd), fdvUsd: n(d.fdvUsd), liquidityUsd: n(d.liquidityUsd), windows: values };
}

function useStats(m: Identity, workerUrl: string | null, supported: boolean) {
  const { id, address, mint, quoteCcy } = m;
  const key = `${id}:${address}:${mint}:${quoteCcy}:${workerUrl}`;
  const [state, setState] = useState<{ key: string; value: Stats | null } | null>(null);
  useEffect(() => {
    const url = supported ? safeServiceUrl(workerUrl, { allowLocalHttp: !import.meta.env.PROD }) : null;
    if (!url) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let expiryTimer: ReturnType<typeof setTimeout> | undefined;
    const visible = () => document.visibilityState !== "hidden";
    let inflight: AbortController | null = null;
    let last = Number.NEGATIVE_INFINITY;
    let ended = false;
    const refresh = async () => {
      if (ended || !visible() || inflight) return;
      const elapsed = Date.now() - last;
      if (elapsed < FETCH_MS) {
        clearTimeout(timer);
        timer = setTimeout(refresh, FETCH_MS - elapsed);
        return;
      }
      last = Date.now();
      const ctrl = new AbortController();
      inflight = ctrl;
      const timeout = setTimeout(() => ctrl.abort(), 12_000);
      let value: Stats | null = null;
      try {
        const res = await workerFetch(`${url}/api/dex-stats?market=${encodeURIComponent(id)}`, { signal: ctrl.signal });
        if (res.ok) value = parseDexMarketStats(await res.json(), { id, address, mint, quoteCcy });
      } catch { /* No arbitrary fallback; mark the provider stats unavailable when the last good response expires. */ }
      finally {
        clearTimeout(timeout);
        inflight = null;
        if (!ended) {
          const now = Date.now();
          setState(previous => ({ key, value: value ?? (previous?.key === key && previous.value && now - previous.value.asOf <= MAX_AGE ? previous.value : null) }));
          if (value) {
            const knownAt = value.asOf;
            clearTimeout(expiryTimer);
            expiryTimer = setTimeout(() => setState(previous =>
              previous?.key === key && previous.value?.asOf === knownAt ? { key, value: null } : previous
            ), Math.max(0, knownAt + MAX_AGE - now));
          }
          if (visible()) {
            clearTimeout(timer);
            timer = setTimeout(refresh, Math.max(0, FETCH_MS - (now - last)));
          }
        }
      }
    };
    void refresh();
    document.addEventListener("visibilitychange", refresh);
    return () => {
      ended = true;
      clearTimeout(timer);
      clearTimeout(expiryTimer);
      inflight?.abort();
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [key, id, address, mint, quoteCcy, workerUrl, supported]);
  return supported && state?.key === key ? state : null;
}

const fmtNumber = (v: number | null) => v == null ? "—" : v.toLocaleString("en-US");
const fmtChange = (v: number | null) => v == null ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(2)}%`;
function Stat({label,children,title}: {label:string;children:ReactNode;title?:string|undefined}) {
  return <div className="flex flex-col"><span className="text-[10px] uppercase tracking-wide text-muted-foreground">{label}</span><span className="num text-xs" title={title}>{children}</span></div>;
}

export function DexMarketStats({ m, workerUrl, onPracticeQuote }: { m: MarketSummary; workerUrl: string | null; onPracticeQuote?: (q: PracticeQuote | null) => void }) {
  const supported = m.chain === "solana" && m.quoteCcy === "SOL" && (m.kind === "curve" ? m.venue === "pumpfun" : m.venue === "pumpswap");
  const state = useStats(m, workerUrl, supported);
  const [window, setWindow] = useState<Window>("h1");
  const d = state?.value ?? null;
  // Share the exact reference snapshot already requested for this market with the local demo.
  // The market data and interval inputs of both charts remain unchanged.
  useEffect(() => {
    onPracticeQuote?.(d?.priceUsd != null && d.priceUsd > 0
      ? { marketId: m.id, mint: m.mint, symbol: m.symbol, usd: d.priceUsd, sol: d.priceNative && d.priceNative > 0 ? d.priceNative : null, at: d.asOf }
      : null);
  }, [onPracticeQuote, d, m.id, m.mint, m.symbol]);
  const w = d?.windows[window] ?? nulls;
  return <>
    <div aria-label="Market pair price">
      <div className="num text-lg font-semibold" title={d?.priceUsd?.toString()}>{fmtPrice(d?.priceUsd)}</div>
      <div className="num text-[11px] text-muted-foreground" title={d?.priceNative?.toString()}>{fmtPrice(d?.priceNative, "")} {m.quoteCcy}</div>
    </div>
    <div className="flex flex-col gap-1" aria-label="Display-only market statistics">
      <div className="flex flex-wrap gap-x-4 gap-y-2">
        {(Object.keys(windows) as Window[]).map(period => <Stat key={period} label={windows[period]}>{fmtChange(d?.windows[period].changePct ?? null)}</Stat>)}
        <Stat label="Mkt cap" title={d?.marketCapUsd == null ? undefined : fmtUsd(d.marketCapUsd)}>{fmtCompact(d?.marketCapUsd)}</Stat>
        <Stat label="FDV" title={d?.fdvUsd == null ? undefined : fmtUsd(d.fdvUsd)}>{fmtCompact(d?.fdvUsd)}</Stat>
        <Stat label="Pool liquidity" title={d?.liquidityUsd == null ? undefined : fmtUsd(d.liquidityUsd)}>{fmtCompact(d?.liquidityUsd)}</Stat>
        <Stat label={`Vol ${windows[window]}`} title={w.volumeUsd == null ? undefined : fmtUsd(w.volumeUsd)}>{fmtCompact(w.volumeUsd)}</Stat>
        <Stat label={`B/S ${windows[window]}`}><span className="text-up">{fmtNumber(w.buys)}</span>/<span className="text-down">{fmtNumber(w.sells)}</span></Stat>
        {m.curveProgress != null && <Stat label="Curve">{(m.curveProgress * 100).toFixed(1)}%</Stat>}
      </div>
      <div className="flex flex-wrap items-center gap-x-2 text-[10px] text-muted-foreground">
        {d
          ? <><a href={`https://dexscreener.com/solana/${encodeURIComponent(d.address)}`} target="_blank" rel="noreferrer">View exact pair ↗</a><time dateTime={new Date(d.asOf).toISOString()} title="Market stats last checked">{new Date(d.asOf).toISOString().slice(11, 19)} UTC</time></>
          : <span>{supported && workerUrl && !state ? "Loading market stats…" : "Exact-pair stats unavailable"}</span>}
        <label>Activity period <select value={window} onChange={e => setWindow(e.target.value as Window)} aria-label="Stats activity period" className="rounded border border-border bg-surface px-1">
          {(Object.keys(windows) as Window[]).map(period => <option key={period} value={period}>{windows[period]}</option>)}
        </select></label>
      </div>
    </div>
  </>;
}
