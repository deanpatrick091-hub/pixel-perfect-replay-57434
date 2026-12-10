import { useEffect, useRef, useState } from "react";
import type { MarketSummary } from "./types";

export type PulseActivity = { buys: number; sells: number; changePct: number | null; asOf: number; priceUsd?: number; symbol?: string; name?: string };
const WSOL = "So11111111111111111111111111111111111111112";
const MARKET = /^solana:(pool|curve):([1-9A-HJ-NP-Za-km-z]{32,44})$/;
const POLL_MS = 25_000;
const INDEX_MAX_AGE_MS = 150_000;
const WORKER_TRADE_MAX_AGE_MS = 150_000;
const MAX_BATCH = 30;
const MAX_BATCHES = 4;
const sanitizeCount = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n <= 10_000_000;

function identity(m: MarketSummary) {
  const id = MARKET.exec(m.id);
  if (!id || m.status !== "active" || m.chain !== "solana" || m.quoteCcy !== "SOL" || id[2] !== m.address) return null;
  const venue = id[1] === "curve" && m.kind === "curve" ? "pumpfun" : id[1] === "pool" && m.kind === "amm" ? "pumpswap" : null;
  return venue && m.venue.toLowerCase() === venue ? { venue, address: m.address, mint: m.mint } : null;
}

export function parsePulseResponse(body: unknown, requests: readonly MarketSummary[], now: number) {
  const out = new Map<string, PulseActivity>();
  if (!body || typeof body !== "object" || !("pairs" in body) || !Array.isArray(body.pairs)) return out;
  const requested = new Map(requests.flatMap(m => { const x = identity(m); return x ? [[x.address, { ...x, id: m.id }] as const] : []; }));
  for (const p of body.pairs) {
    const m = requested.get(p?.pairAddress);
    const t = p?.txns?.m5;
    if (!m || p?.chainId !== "solana" || p.dexId !== m.venue || p.baseToken?.address !== m.mint
      || p.quoteToken?.address !== WSOL || !sanitizeCount(t?.buys) || !sanitizeCount(t?.sells)) continue;
    const change = p.priceChange?.m5;
    const usd = typeof p.priceUsd === "string" && /^(?:\d+(?:\.\d+)?)(?:e[+-]?\d+)?$/i.test(p.priceUsd) ? Number(p.priceUsd) : 0;
    const label = (value: unknown, max: number) => typeof value === "string" && value.trim() ? value.trim().slice(0,max) : undefined;
    const symbol = label(p.baseToken?.symbol,24), name = label(p.baseToken?.name,70);
    out.set(m.id, { ...(Number.isFinite(usd) && usd > 0 ? {priceUsd:usd} : {}), ...(symbol ? {symbol} : {}), ...(name ? {name} : {}), buys: t.buys, sells: t.sells, changePct: typeof change === "number" && Number.isFinite(change) ? change : null, asOf: now });
  }
  return out;
}

export function isMoving(activity: PulseActivity | undefined) {
  return !!activity && activity.buys + activity.sells >= 4 &&
    ((activity.buys > 0 && activity.sells > 0) || Math.abs(activity.changePct ?? 0) >= 0.25);
}

export function pulseActivity(m: MarketSummary, index: PulseActivity | undefined, now: number): PulseActivity | undefined {
  if (!identity(m)) return undefined;
  const chain = m.stats?.["5m"];
  const last = m.lastTradeAt;
  // The creation swap alone or a stale worker cache cannot make a pair "active".
  const worker = m.tradeFeed === "live" && last && last <= now + 5000 && now - last <= WORKER_TRADE_MAX_AGE_MS
    && sanitizeCount(chain?.buys) && sanitizeCount(chain?.sells)
    ? { buys: chain.buys, sells: chain.sells, changePct: chain.changePct, asOf: last } : undefined;
  const indexed = index && index.asOf <= now + 5000 && now - index.asOf <= INDEX_MAX_AGE_MS ? index : undefined;
  // The worker's free feed can see just a subset of the same swaps. Do not add the two counts together.
  if (!indexed) return worker;
  return worker && isMoving(worker) && (!isMoving(indexed) || worker.buys + worker.sells > indexed.buys + indexed.sells) ? worker : indexed;
}

export function pulsePriority(v: PulseActivity | undefined) {
  if (!isMoving(v) || !v) return -1;
  // Rank two-sided action above one-sided action before sorting by actual counts.
  return (v.buys > 0 && v.sells > 0 ? 30_000_000 : 0) + v.buys + v.sells;
}

export function selectPulseCandidates(markets: readonly MarketSummary[], previous: ReadonlyMap<string, PulseActivity>, lastChecked: ReadonlyMap<string, number>, now: number) {
  const valid = markets.filter(m => identity(m));
  const top = (list: MarketSummary[], max: number) => list.sort((a,b)=>b.launchedAt-a.launchedAt).slice(0,max);
  const urgent = [
    ...top(valid.filter(m=>m.stage==="new"), 30),
    ...top(valid.filter(m=>m.stage==="final_stretch"), 18),
    ...top(valid.filter(m=>m.stage==="migrated"), 22),
  ];
  const already = new Set(urgent.map(m=>m.id));
  const backlog = valid.filter(m=>!already.has(m.id)).sort((a,b)=>{
    const atA = lastChecked.get(a.id) ?? -1, atB = lastChecked.get(b.id) ?? -1;
    const due = (m:MarketSummary, at:number) => isMoving(previous.get(m.id)) && now-at>=45_000 ? -2 : at;
    return due(a,atA)-due(b,atB) || b.launchedAt-a.launchedAt;
  });
  return [...urgent,...backlog].slice(0,MAX_BATCH*MAX_BATCHES);
}

const empty = new Map<string,PulseActivity>();

export function usePulseIndex(markets: readonly MarketSummary[], enabled: boolean) {
  const current = useRef(markets); current.current = markets;
  const known = useRef(empty);
  const lastChecked = useRef(new Map<string,number>());
  const [index,setIndex] = useState(empty);
  const [checked,setChecked] = useState(false);
  const [unavailable,setUnavailable] = useState(false);
  useEffect(()=>{
    if (!enabled) return;
    let disposed=false, working=false, nextAllowed=0;
    let inflight:AbortController|null=null;
    const refresh=async()=>{
      if (disposed || working || document.visibilityState==="hidden" || Date.now()<nextAllowed || !current.current.length) return;
      const now=Date.now();
      nextAllowed = now+POLL_MS;
      const picks=selectPulseCandidates(current.current,known.current,lastChecked.current,now);
      if (!picks.length) { setChecked(true); return; }
      working=true;
      let checkedBatches=0;
      const updates = new Map(known.current);
      const allIds = new Set(current.current.map(m=>m.id));
      for (const [id,q] of updates) if (!allIds.has(id) || now-q.asOf>INDEX_MAX_AGE_MS) updates.delete(id);
      for (const id of lastChecked.current.keys()) if (!allIds.has(id)) lastChecked.current.delete(id);
      try {
        for (let i=0;i<picks.length && !disposed && document.visibilityState==="visible";i+=MAX_BATCH) {
          const batch=picks.slice(i,i+MAX_BATCH);
          const ctl=new AbortController(); inflight=ctl;
          const timeout=setTimeout(()=>ctl.abort(),4500);
          try {
            const res=await fetch(`https://api.dexscreener.com/latest/dex/pairs/solana/${batch.map(m=>m.address).join(",")}`,{
              signal:ctl.signal,cache:"no-store",credentials:"omit",redirect:"error"
            });
            if (res.status===429 || res.status===503) { nextAllowed=Date.now()+60_000; break; }
            if (!res.ok) break;
            const observed=Date.now();
            const age=Number(res.headers.get("age")??0);
            const remote=Date.parse(res.headers.get("date")??"");
            const asOf=Math.min(observed-(Number.isFinite(age)&&age>0?age*1000:0),Number.isFinite(remote)?remote:observed);
            const rows=parsePulseResponse(await res.json(),batch,asOf);
            if(disposed||ctl.signal.aborted||document.hidden) break;
            checkedBatches++;
            const eligible = new Map(current.current.map(m=>[m.id,identity(m)]));
            for(const m of batch) {
              const actual = eligible.get(m.id), requested = identity(m);
              if (!actual || !requested || actual.mint!==requested.mint || actual.venue!==requested.venue || actual.address!==requested.address) continue;
              lastChecked.current.set(m.id,observed);
              const q=rows.get(m.id);
              if(q && (!updates.has(m.id)||q.asOf>=updates.get(m.id)!.asOf)) updates.set(m.id,q);
            }
            // Publish each exact, validated batch while later requests are still running.
            // Clone so in-flight mutation cannot change a rendered snapshot.
            known.current=new Map(updates); setIndex(known.current);
          } catch { break; }
          finally { clearTimeout(timeout); inflight=null; }
        }
        if(!disposed&&!document.hidden){
          known.current=updates; setIndex(updates);
          const complete=checkedBatches===Math.ceil(picks.length/MAX_BATCH);
          setChecked(complete); setUnavailable(!complete);
        }
      } finally { working=false; }
    };
    const onVisibility=()=>{ if(document.visibilityState==="hidden") inflight?.abort(); else void refresh(); };
    void refresh();
    const timer=setInterval(refresh,1000);
    document.addEventListener("visibilitychange",onVisibility);
    return ()=>{ disposed=true; inflight?.abort(); clearInterval(timer); document.removeEventListener("visibilitychange",onVisibility); };
  },[enabled]);
  return {index,checked,unavailable};
}
