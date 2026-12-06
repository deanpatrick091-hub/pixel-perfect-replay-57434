import { extractSwaps, type VerifiedSwap } from "./pumpEvents.ts";
import { extractPumpSwapSwaps, type VerifiedPool } from "./pumpSwapEvents.ts";

export type CanonicalSwap = VerifiedSwap & { txIndex: number };
type Target = { address: string; mint: string; kind: "curve" | "amm"; pool: VerifiedPool | null };
const SIG = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
/** Decode one finalized full block in ledger order. The external index selects a slot
 * only; it supplies no price, direction, time or trade coverage. */
export function decodeFinalizedSeedBlock(
  target: Target, slot: number, block: unknown, hints: ReadonlySet<string>,
): CanonicalSwap[] {
  const b = block as { blockTime?: number; transactions?: any[] } | null;
  if (!b || !Number.isSafeInteger(b.blockTime) || b.blockTime! <= 0 ||
    !Number.isSafeInteger(slot) || slot <= 0 || !Array.isArray(b.transactions) || !b.transactions.length ||
    b.transactions.length > 6000 || !hints.size || hints.size > 12) return [];
  const {address,mint,kind,pool}=target;
  if (kind==="amm" && (!pool || pool.address!==address || pool.mint!==mint)) return [];
  const seen=new Set<string>();
  const out:CanonicalSwap[]=[];
  let anchor=false;
  for(const [txIndex,t] of b.transactions.entries()){
    const sig=t?.transaction?.signatures?.[0];
    const msg=t?.transaction?.message;
    const meta=t?.meta;
    // A malformed full block cannot be used to replace a native slot.
    if(typeof sig!=="string" || !SIG.test(sig) || !Array.isArray(msg?.accountKeys) || !meta || !("err" in meta) || seen.has(sig)) return [];
    seen.add(sig);
    if(meta.err!==null)continue;
    if(msg.addressTableLookups?.length &&
       (!Array.isArray(meta.loadedAddresses?.writable)||!Array.isArray(meta.loadedAddresses?.readonly)))return [];
    const keys=[...msg.accountKeys,...(meta.loadedAddresses?.writable??[]),...(meta.loadedAddresses?.readonly??[])];
    if(!keys.includes(address))continue;
    if(!Array.isArray(meta.innerInstructions))return [];
    const tx={...t,slot,blockTime:b.blockTime};
    const r=pool?extractPumpSwapSwaps(tx,sig,pool):extractSwaps(tx,sig,address,mint);
    if(r.rejectedEvents)return [];
    if(r.swaps.length && hints.has(sig))anchor=true;
    for(const w of r.swaps)out.push({...w,txIndex});
    if(out.length>300)return [];
  }
  return anchor?out:[];
}
