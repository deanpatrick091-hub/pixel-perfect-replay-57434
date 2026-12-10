import { act,cleanup,renderHook } from "@testing-library/react";
import { afterEach,describe,expect,it,vi } from "vitest";
import {testMarket} from "../../test/market-fixture";
import {isMoving,usePulseIndex} from "./pulse";

const mint="PrTbtF2f8hobyyCmCrdtY1qJEPGiycC37BrRX7qpump";
const alphabet="123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const markets=Array.from({length:120},(_,i)=>{
 const address="1".repeat(30)+alphabet[Math.floor(i/58)]+alphabet[i%58];
 return {...testMarket(),id:"solana:curve:"+address,address,mint,kind:"curve" as const,stage:"new" as const,
   venue:"pumpfun",launchedAt:120-i};
});
const wsol="So11111111111111111111111111111111111111112";
const pairs=(pairAddress:string)=>[{chainId:"solana",dexId:"pumpfun",pairAddress,
 baseToken:{address:mint},quoteToken:{address:wsol},txns:{m5:{buys:2,sells:2}}}];

afterEach(()=>{cleanup();vi.useRealTimers();vi.unstubAllGlobals();});
describe("Pulse Progressive timeline",()=>{
  it("records first usable activity and verified results under deterministic response delays",async()=>{
    vi.useFakeTimers();
    Object.defineProperty(document,"visibilityState",{configurable:true,value:"visible"});
    let asks=0;
    vi.stubGlobal("fetch", vi.fn(async(url:string)=>{
      const batch=asks++, address=url.split("/").at(-1)!.split(",")[0]!;
      await new Promise(r=>setTimeout(r,[250,650,950,1300][batch]??100));
      return new Response(JSON.stringify({pairs:pairs(address)}));
    }));
    const start=Date.now();
    const hook=renderHook(()=>usePulseIndex(markets,true));
    let firstAt:number|null=null, lastAt:number|null=null;
    for(let i=1;i<=34;i++){
      await act(async()=>{await vi.advanceTimersByTimeAsync(100);});
      if(firstAt===null&&isMoving(hook.result.current.index.get(markets[0]!.id)))firstAt=Date.now()-start;
      if(lastAt===null&&hook.result.current.checked)lastAt=Date.now()-start;
    }
    expect(asks).toBe(4);
    expect(hook.result.current.index.size).toBe(4);
    expect(firstAt).toBe(300);
    expect(hook.result.current.unavailable).toBe(false);
    expect(lastAt).toBe(3200);
    console.log("BENCH ",JSON.stringify({firstAt,lastAt,asks}));
  });
});

it("publishes valid work before a rate limit and makes incomplete coverage explicit",async()=>{
 vi.useFakeTimers();
 Object.defineProperty(document,"visibilityState",{configurable:true,value:"visible"});
 const f=vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({pairs:pairs(markets[0]!.address)})))
  .mockResolvedValueOnce(new Response("",{status:429}));
 vi.stubGlobal("fetch",f);
 const hook=renderHook(()=>usePulseIndex(markets,true));
 await act(async()=>{await vi.advanceTimersByTimeAsync(0);});
 expect(isMoving(hook.result.current.index.get(markets[0]!.id))).toBe(true);
 expect(hook.result.current.checked).toBe(false);
 expect(hook.result.current.unavailable).toBe(true);
 await act(async()=>{await vi.advanceTimersByTimeAsync(30_000);});
 expect(f).toHaveBeenCalledTimes(2);
});
