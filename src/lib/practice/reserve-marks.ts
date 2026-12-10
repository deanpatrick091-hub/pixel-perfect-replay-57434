import { useEffect, useMemo, useRef, useState } from "react";
import { QUOTE_MS, quoteIsFresh, type PracticePosition, type PracticeQuote } from "./ledger";

const RPC = "https://solana-rpc.publicnode.com";
const PUMP = "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P";
const AMM = "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA";
const SOL = "So11111111111111111111111111111111111111112";
const TOKEN = new Set(["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA","TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"]);
const CURVE_TAG = [23,183,248,55,96,216,172,96];
const POOL_TAG = [241,154,109,4,17,177,109,188];
const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const MARKET = /^solana:(curve|pool):([1-9A-HJ-NP-Za-km-z]{32,44})$/;
const MAX_POSITIONS = 12;
export const RESERVE_REFRESH_MS = 1_500;
const RESERVE_FRESH_MS = 6_000;
let cooldown = 0;
type Id = Pick<PracticePosition,"marketId"|"mint"|"symbol">;
export type ReserveAccount = {owner?:string;executable?:boolean;data?:unknown};
type Target = Id & {address:string;kind:"curve"|"pool"};
type Verified = Target & { accounts:string[]; decimals?:number };
type Snapshot = {slot:number;values:(ReserveAccount|null)[]};
type Marks = Record<string, PracticeQuote>;
type ReserveMarks = Record<string, PracticeQuote & { fxAt?: number }>;

function keyBytes(s: string) {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s)) return null;
  let n=0n;
  for(const char of s) n=n*58n+BigInt(ALPHABET.indexOf(char));
  const b=new Uint8Array(32);
  for(let i=31;i>=0;i--){b[i]=Number(n&255n);n>>=8n;}
  return n===0n && toKey(b)===s ? b : null;
}
function toKey(bytes: Uint8Array) {
  let n=0n, out="", z=0;
  for(const b of bytes) n=(n<<8n)|BigInt(b);
  for(;z<bytes.length&&bytes[z]===0;z++);
  while(n){out=ALPHABET[Number(n%58n)]+out;n/=58n;}
  return "1".repeat(z)+out;
}
function bytes(a: ReserveAccount|null|undefined) {
  if(!a || a.executable || !Array.isArray(a.data) || typeof a.data[0]!=="string" || a.data[1]!=="base64") return null;
  try { return Uint8Array.from(atob(a.data[0]),c=>c.charCodeAt(0)); } catch { return null; }
}
const tag = (b:Uint8Array, expected:number[]) => expected.every((v,i)=>b[i]===v);
const part = (b:Uint8Array, at:number) => toKey(b.subarray(at,at+32));
const raw = (b:Uint8Array, at:number) => Number(new DataView(b.buffer,b.byteOffset,b.byteLength).getBigUint64(at,true));

async function matchesPda(address: string, program: string, prefix:Uint8Array, seeds:Uint8Array[], onlyBump?:number) {
  const pk=keyBytes(program), target=keyBytes(address);
  if(!pk||!target||!crypto.subtle)return false;
  const suffix=new TextEncoder().encode("ProgramDerivedAddress");
  const pieces=[prefix,...seeds,Uint8Array.of(255),pk,suffix];
  const joined=new Uint8Array(pieces.reduce((n,v)=>n+v.length,0));
  let o=0;
  for(const p of pieces){joined.set(p,o);o+=p.length;}
  const offset=prefix.length+seeds.reduce((n,v)=>n+v.length,0);
  // The expected account is also checked for program ownership and its Anchor discriminator.
  for(let bump=onlyBump??255;bump>=(onlyBump??0);bump--){
    joined[offset]=bump;
    const hash=new Uint8Array(await crypto.subtle.digest("SHA-256",joined));
    if(hash.every((v,i)=>v===target[i]))return true;
  }
  return false;
}

export function reserveTarget(p: Id):Target|null{
  const m=MARKET.exec(p.marketId);
  return m&&keyBytes(m[2]!)&&keyBytes(p.mint)?{...p,address:m[2]!,kind:m[1] as Target["kind"]}:null;
}

export async function verifyReserveTarget(p:Target, account:ReserveAccount|null|undefined, mintAccount?:ReserveAccount|null):Promise<Verified|null>{
  const b=bytes(account);
  if(!b)return null;
  if(p.kind==="pool"){
    if(account?.owner!==AMM||b.length<211||!tag(b,POOL_TAG)||part(b,43)!==p.mint||part(b,75)!==SOL)return null;
    if(!await matchesPda(p.address,AMM,new TextEncoder().encode("pool"),[b.slice(9,11),b.slice(11,43),b.slice(43,75),b.slice(75,107)],b[8]))return null;
    const base=part(b,139), quote=part(b,171);
    return base!==quote?{...p,accounts:[base,quote]}:null;
  }
  const mint=keyBytes(p.mint), mintData=bytes(mintAccount);
  if(account?.owner!==PUMP||b.length<49||!tag(b,CURVE_TAG)||!mint||!mintData||mintData.length<82
    ||!TOKEN.has(mintAccount?.owner??"")||mintData[45]!==1||mintData[44]!==6)return null;
  if(!await matchesPda(p.address,PUMP,new TextEncoder().encode("bonding-curve"),[mint]))return null;
  return {...p,accounts:[p.address],decimals:6};
}

/** Finalized account proof for a valuation-only handoff. Discovery IDs are not proof. */
export async function verifyReserveMigration(origin: Id, destination: string,
    curveAccount: ReserveAccount|null|undefined, poolAccount: ReserveAccount|null|undefined) {
  const curve = reserveTarget(origin), pool = reserveTarget({...origin, marketId: destination});
  const c = bytes(curveAccount), p = bytes(poolAccount), mint = keyBytes(origin.mint);
  if (curve?.kind !== "curve" || pool?.kind !== "pool" || !mint || !c || !p ||
      curveAccount?.owner !== PUMP || c.length < 49 || !tag(c,CURVE_TAG) || c[48] !== 1 ||
      (c.length > 83 && c.length < 115) ||
      (c.length >= 115 && !["11111111111111111111111111111111", SOL].includes(part(c,83))) ||
      p.length < 211 || p[9] !== 0 || p[10] !== 0) return false;
  if (!await verifyReserveTarget(pool,poolAccount)) return false;
  const encoder = new TextEncoder();
  return await matchesPda(curve.address,PUMP,encoder.encode("bonding-curve"),[mint]) &&
    await matchesPda(part(p,11),PUMP,encoder.encode("pool-authority"),[mint]);
}

export function readReserveSol(p:Verified, accounts:(ReserveAccount|null|undefined)[]):number|null{
  const a=accounts[0], b=bytes(a);
  if(!b)return null;
  let sol:number;
  if(p.kind==="curve"){
    // 83+ bytes include the quote-mint extension. Legacy accounts quote SOL.
    if(a?.owner!==PUMP||b.length<49||!tag(b,CURVE_TAG)||b[48]!==0||p.decimals!==6)return null;
    if(b.length>83 && b.length<115)return null;
    if(b.length>=115 && !["11111111111111111111111111111111",SOL].includes(part(b,83)))return null;
    sol=(raw(b,16)/1e9)/(raw(b,8)/1e6);
  }else{
    const other=accounts[1], q=bytes(other);
    if(!q||b.length<165||q.length<165||!TOKEN.has(a?.owner??"")||!TOKEN.has(other?.owner??"")
      ||part(b,0)!==p.mint||part(q,0)!==SOL||part(b,32)!==p.address||part(q,32)!==p.address||b[108]!==1||q[108]!==1)return null;
    // Use mint's actual decimals (verified with pool metadata initialization).
    if(p.decimals!==6)return null;
    sol=(raw(q,64)/1e9)/(raw(b,64)/1e6);
  }
  return Number.isFinite(sol)&&sol>0?sol:null;
}

export async function readAccounts(addresses:string[],signal:AbortSignal,commitment:"confirmed"|"finalized"="confirmed",minContextSlot?:number):Promise<Snapshot|null>{
  if(!addresses.length || Date.now()<cooldown)return null;
  const r=await fetch(RPC,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({
    jsonrpc:"2.0",id:1,method:"getMultipleAccounts",params:[addresses,{encoding:"base64",commitment,...(minContextSlot===undefined?{}:{minContextSlot})}]
  }),credentials:"omit",cache:"no-store",redirect:"error",signal});
  if(r.status===429||r.status===503||r.status===403){cooldown=Date.now()+60_000;return null;}
  if(!r.ok)return null;
  const j=await r.json();
  if(j?.error?.code===429||j?.error?.code===403){cooldown=Date.now()+60_000;return null;}
  const slot=j?.result?.context?.slot, values=j?.result?.value;
  return Number.isSafeInteger(slot)&&slot>0&&(minContextSlot===undefined||slot>=minContextSlot)&&Array.isArray(values)&&values.length===addresses.length?{slot,values}:null;
}

export function preferReserveMarks(indexed:Marks,fast:ReserveMarks,now=Date.now()):Marks{
  const result={...indexed};
  for(const q of Object.values(fast)){
    const base=indexed[q.mint];
    if(quoteIsFresh(base??null,now)&&base?.marketId===q.marketId&&base.mint===q.mint
      &&quoteIsFresh(q,now)&&now-q.at<RESERVE_FRESH_MS&&quoteIsFresh({...q,at:q.fxAt??base.at},now)) result[q.mint]=q;
  }
  return result;
}

function valuationRate(p:Target,indexed:Marks,now:number) {
  const q=indexed[p.mint];
  if(!quoteIsFresh(q??null,now)||!q?.sol||q.marketId!==p.marketId||q.mint!==p.mint)return null;
  const value=q.usd/q.sol;
  return Number.isFinite(value)&&value>0?{value,at:q.at}:null;
}

/** Confirmed on-chain reserve prices for paper valuation only; no chart, balances, or fills are changed. */
export function useReserveMarks(positions:PracticePosition[],indexed:Marks,preferredMint?:string){
  const key=JSON.stringify(positions.map(({marketId,mint,symbol})=>({marketId,mint,symbol})).sort((a,b)=>a.mint.localeCompare(b.mint)));
  const targets=useMemo(()=> (JSON.parse(key) as Id[]).flatMap(p=>{const t=reserveTarget(p);return t?[t]:[];}),[key]);
  const quotes=useRef(indexed);quotes.current=indexed;
  const wake=useRef<(()=>void)|null>(null);
  const [marks,setMarks]=useState<ReserveMarks>({});
  // A usable conversion can arrive after mounting. Wake once for a change in eligible
  // exact markets, not for each price tick, and retain the existing shared poll cadence.
  const readyKey=JSON.stringify(targets.filter(p=>valuationRate(p,indexed,Date.now())).map(p=>p.marketId));
  useEffect(()=>{
    if(!targets.length)return;
    let stopped=false, running=false, cursor=0,lastStart=-Infinity;
    let request:AbortController|null=null;
    let timer:ReturnType<typeof setTimeout>|undefined;
    const metadata=new Map<string,Verified>();
    const rejected=new Map<string,number>();
    const lastMarksSlots=new Map<string,number>();
    const preferred=targets.find(p=>p.mint===preferredMint);
    const others=targets.filter(p=>p!==preferred);
    const hidden=()=>document.visibilityState==="hidden";
    const guarded=()=>!stopped&&!hidden();
    const read=async(addresses:string[],floor?:number)=>{
      if(!guarded()||!addresses.length||Date.now()<cooldown)return null;
      const ctrl=new AbortController();request=ctrl;
      lastStart=Date.now();
      const timeout=setTimeout(()=>ctrl.abort(),2_800);
      try{
        const result=await readAccounts(addresses,ctrl.signal,"confirmed",floor);
        return result&&!ctrl.signal.aborted&&guarded()?result:null;
      }finally{clearTimeout(timeout);request=null;}
    };
    const fields=(addresses:string[],result:Snapshot)=>new Map(addresses.map((a,i)=>[a,result.values[i]]));
    const publish=(batch:Target[],byAddress:ReturnType<typeof fields>,slot:number)=>{
      const at=Date.now();
      const next=batch.flatMap(p=>{
        const v=metadata.get(p.marketId);
        const rate=valuationRate(p,quotes.current,at);
        if(!v||!rate||slot<=(lastMarksSlots.get(p.marketId)??0)||!v.accounts.every(a=>byAddress.has(a)))return [];
        const sol=readReserveSol(v,v.accounts.map(a=>byAddress.get(a)));
        if(!sol)return [];
        const q={marketId:p.marketId,mint:p.mint,symbol:p.symbol,sol,usd:sol*rate.value,at,fxAt:rate.at};
        if(!quoteIsFresh(q,at))return [];
        lastMarksSlots.set(p.marketId,slot);
        return [[q.mint,q] as const];
      });
      if(next.length&&guarded())setMarks(previous=>({...previous,...Object.fromEntries(next)}));
    };
    const refresh=async()=>{
      if(!guarded()||running||Date.now()<cooldown||Date.now()-lastStart<RESERVE_REFRESH_MS)return;
      const candidates=others.filter(p=>valuationRate(p,quotes.current,Date.now()));
      const batch=preferred&&valuationRate(preferred,quotes.current,Date.now())?[preferred]:[];
      const count=Math.min(MAX_POSITIONS-batch.length,candidates.length);
      for(let i=0;i<count;i++)batch.push(candidates[cursor++%candidates.length]!);
      if(!batch.length)return;
      running=true;
      const now=Date.now();
      try{
        const pending=batch.filter(p=>!metadata.has(p.marketId)&&(rejected.get(p.marketId)??0)<=now);
        const verified=batch.flatMap(p=>metadata.get(p.marketId)??[]);
        const addresses=[...new Set([...pending.flatMap(p=>[p.address,p.mint]),...verified.flatMap(p=>p.accounts)])];
        const result=await read(addresses);
        if(!result)return;
        const byAddress=fields(addresses,result);
        const needVaults:Target[]=[];
        await Promise.all(pending.map(async p=>{
          const mintAccount=byAddress.get(p.mint), mint=bytes(mintAccount);
          const v=await verifyReserveTarget(p,byAddress.get(p.address),mintAccount);
          if(!guarded())return;
          if(v&&mint&&mint.length>=82&&mint[44]===6&&mint[45]===1&&TOKEN.has(mintAccount?.owner??"")){
            metadata.set(p.marketId,{...v,decimals:6});
            if(!v.accounts.every(a=>byAddress.has(a))) needVaults.push(p);
          }else rejected.set(p.marketId,Date.now()+60_000);
        }));
        if(!guarded())return;
        publish(batch,byAddress,result.slot);
        // Never guess vault addresses. Fetch them in one shared batch once the pool PDA
        // and mint are proven; pull forward the next iteration only when the rest of
        // this loop has no warmed reserve reads to preserve its rate and fairness.
        if(needVaults.length&&!verified.length){
          const nextAddresses=[...new Set(needVaults.flatMap(p=>metadata.get(p.marketId)!.accounts))];
          const vaultSnapshot=await read(nextAddresses,result.slot);
          if(vaultSnapshot)publish(needVaults,fields(nextAddresses,vaultSnapshot),vaultSnapshot.slot);
        }
      }catch{/* Stay on the indexed mark when the on-chain source is unavailable. */}
      finally{running=false;}
    };
    const trigger=()=>{
      clearTimeout(timer);
      if(!guarded()||running)return;
      void refresh().finally(()=>{
        if(!guarded())return;
        clearTimeout(timer);
        const remaining=RESERVE_REFRESH_MS-(Date.now()-lastStart);
        timer=setTimeout(trigger,remaining>0?remaining:RESERVE_REFRESH_MS);
      });
    };
    wake.current=trigger;
    const visibility=()=>{if(hidden()){clearTimeout(timer);request?.abort();}else trigger();};
    trigger();
    document.addEventListener("visibilitychange",visibility);
    return()=>{stopped=true;wake.current=null;request?.abort();clearTimeout(timer);document.removeEventListener("visibilitychange",visibility);};
  },[targets,preferredMint]);
  useEffect(()=>{wake.current?.();},[readyKey]);
  useEffect(()=>{
    const expiry=(q:ReserveMarks[string])=>Math.min(q.at+RESERVE_FRESH_MS,(q.fxAt??q.at)+QUOTE_MS);
    const oldest=Math.min(...Object.values(marks).map(expiry));
    if(!Number.isFinite(oldest))return;
    const timer=setTimeout(()=>setMarks(previous=>Object.fromEntries(Object.entries(previous).filter(([,q])=>Date.now()<expiry(q)))),Math.max(0,oldest-Date.now())+1);
    return()=>clearTimeout(timer);
  },[marks]);
  return preferReserveMarks(indexed,marks);
}
