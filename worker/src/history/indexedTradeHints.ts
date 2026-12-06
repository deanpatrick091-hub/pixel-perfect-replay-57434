import { parseRetryAfter } from "../retryAfter.ts";
import { marketId, type Market } from "../store.ts";
import { WSOL } from "./pumpSwapEvents.ts";

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
type Identity = Pick<Market,"id"|"chain"|"address"|"mint"|"quoteCcy"|"kind"|"venue">;
export interface TradeHint { signature: string; slot: number }
const API = "https://api.geckoterminal.com/api/v2/networks/solana/pools";
const MAX_HINTS = 12;
const MAX_RESPONSE = 800_000;
const FRESH_MS = 6 * 60_000;
const OPEN_LIMIT = 75;

function validMarket(m: Identity) {
  return m.chain === "solana" && m.quoteCcy === "SOL" &&
    (m.kind === "curve" ? m.venue === "pumpfun" : m.kind === "amm" && m.venue === "pumpswap") &&
    ADDRESS.test(m.address) && ADDRESS.test(m.mint) && m.mint !== WSOL &&
    m.id === marketId("solana",m.kind,m.address);
}
/** An untrusted index can suggest signatures only. Prices, timestamps and sides are never returned. */
export function decodeTradeHints(body: unknown, m: Identity, now: number): TradeHint[] | null {
  if (!validMarket(m)) return null;
  const data=(body as {data?:unknown})?.data;
  if (!Array.isArray(data) || data.length > 300) return null;
  const found = new Map<string, TradeHint>();
  const conflicted = new Set<string>();
  for(const row of data) {
    const a = row?.type === "trade" ? row.attributes : null;
    const sig = a?.tx_hash, slot = a?.block_number;
    if (typeof sig !== "string" || !SIGNATURE.test(sig) || !Number.isSafeInteger(slot) || slot <= 0) continue;
    const t = typeof a.block_timestamp === "string" ? Date.parse(a.block_timestamp) : NaN;
    if (!Number.isFinite(t) || t > now + 10_000 || now - t > 24*60*60_000) continue;
    const valid = a.kind === "buy" ? a.from_token_address === WSOL && a.to_token_address === m.mint
      : a.kind === "sell" && a.from_token_address === m.mint && a.to_token_address === WSOL;
    if (!valid) continue;
    if (conflicted.has(sig)) continue;
    const existing = found.get(sig);
    if (existing && existing.slot !== slot) { found.delete(sig); conflicted.add(sig); continue; }
    found.set(sig,{signature:sig,slot});
  }
  return [...found.values()].sort((a,b)=>b.slot-a.slot).slice(0,MAX_HINTS);
}

/** Free candidate source: single in-flight request across markets, shared delay, bounded reads and negative cache.
 * Unwired until production network trial. Consumers must verify exact on-chain pool/balances and not change coverage
 * based on these hints or use them for any quote, order, or public trade tape.
 */
export function createIndexedTradeHints({get=fetch,now=Date.now}={}) {
  let next=0;
  const cache = new Map<string,{until:number; rows:TradeHint[]}>();
  const inflight = new Map<string,Promise<TradeHint[]|null>>();
  const stats={attempts:0,cooldownUntil:0,cached:0};
  async function read(m:Identity,k:string): Promise<TradeHint[]|null> {
    try{
      stats.attempts++;
      const r=await get(API+"/"+m.address+"/trades",{headers:{accept:"application/json"},redirect:"error",signal:AbortSignal.timeout(5000)});
      if(r.status===429 || r.status===403){
        next=Math.max(next, now()+Math.max(r.status===403?600_000:60_000,parseRetryAfter(r.headers.get("retry-after"),now())??0));
        stats.cooldownUntil=next;
        return null;
      }
      let rows: TradeHint[] | null;
      if(r.status===404) rows=[];
      else if(!r.ok) return null;
      else {
        if(!r.body) return null;
        const reader=r.body.getReader(), bytes=new Uint8Array(MAX_RESPONSE);
        let n=0;
        try {
          for(;;) {
            const p=await reader.read();
            if(p.done) break;
            if(n+p.value.byteLength > bytes.byteLength) return null;
            bytes.set(p.value,n);n+=p.value.byteLength;
          }
        } finally { void reader.cancel().catch(()=>{}); }
        rows=decodeTradeHints(JSON.parse(new TextDecoder().decode(bytes.subarray(0,n))),m,now());
      }
      if(rows) { cache.set(k,{until:now()+FRESH_MS,rows});if(cache.size>OPEN_LIMIT)cache.delete(cache.keys().next().value!); }
      return rows;
    }catch{return null;}
  }
  function hints(m:Identity): Promise<TradeHint[]|null> {
    if(!validMarket(m)) return Promise.resolve(null);
    const k=m.id+"|"+m.mint;
    const found=cache.get(k);
    if(found && found.until>now()){stats.cached++;return Promise.resolve(found.rows);}
    const already=inflight.get(k);
    if(already) return already;
    if(inflight.size || now()<next)return Promise.resolve(null);
    next=now()+10_000;
    const work=read(m,k).finally(()=>inflight.delete(k));
    inflight.set(k,work);return work;
  }
  return {hints,stats};
}
