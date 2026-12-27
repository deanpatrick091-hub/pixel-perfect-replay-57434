import { webcrypto } from "node:crypto";
import { setTimeout as realDelay } from "node:timers/promises";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import cies from "@/test/fixtures/cies-finalized-migration.json";
import { verifyReserveMigration, preferReserveMarks, readReserveSol, reserveTarget, useReserveMarks, verifyReserveTarget } from "./reserve-marks";
import type { PracticeQuote } from "./ledger";

const vaultFixture = [{"owner":"TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb","data":["AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAJSA4GP9rAwAGAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAARIAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAMac7q1agU9tRlNp8/Cj0g79YG/z+48SArScLtqn2+0/EwCcAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAxpzurVqBT21GU2nz8KPSDv1gb/P7jxICtJwu2qfb7T8IAAAARG9vbUNvaW4EAAAARE9PTUAAAABodHRwczovL21ldGEudXhlbnRvLmlvL2RhdGEvYmNmZjc4OTctNzMwMS00NmRjLWEwOTUtMTg1MmNkZjBjYzJjAAAAAA==","base64"],"executable":false},{"owner":"TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb","data":["xpzurVqBT21GU2nz8KPSDv1gb/P7jxICtJwu2qfb7T/P5KBlLSZBanG8Hk0o8NMs7ZnvioCMr4GvOdsCbpwDbHgratHm7QAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgcAAAA=","base64"],"executable":false},{"owner":"TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA","data":["BpuIV/6rgYT7aH9jRhjANdrEOdwa6ztVmKDwAAAAAAHP5KBlLSZBanG8Hk0o8NMs7ZnvioCMr4GvOdsCbpwDbJwVY5kMAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQEAAAA4thYAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","base64"],"executable":false}];
const poolFixture = {"owner":"pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA","data":["8ZptBBGxbbz/AABgsJ/J/68R5PI8kcpibdytXsjYEa4AdBshPGdVzh7298ac7q1agU9tRlNp8/Cj0g79YG/z+48SArScLtqn2+0/BpuIV/6rgYT7aH9jRhjANdrEOdwa6ztVmKDwAAAAAAGPrMXVH4rMfVqURtCNdPOgKU8vRLgWvitV8IaWMBTMurPYBhegh5EE46uoeS3s1IXt7aG4hSs6gBqTFj8CD8ZFH31aV9fHO68Z10jWwW23PmQrzJ7qcT5CrATigsr4yoi2mmtZ0AMAAJgtSgyTpYsTa27Skem0TQ5ZwPhKBKKqfiJU0wJuUEWwAADV95AUBAAAAAAAAAAAAAAAAAAAAAAAAAAAAea0KAIAAAAAypVkAQAAAAAAAAAAAAAAAAAAAAAAAA==","base64"],"executable":false};
const mint = "ENJWvWhje5rgKTpuQQZQq1zQG8QKVmr7mWbZSH6npump";
const marketId = "solana:pool:EzXbLBvjVd94zeM9GzG1J9MD4JhbciMirhqwjFBsWGJF";
const pos = {marketId,mint,symbol:"DOOM",qty:100,costUsd:100,lastFillUsd:.01};
const target = reserveTarget(pos)!;
const spot = (at=Date.now()):PracticeQuote=>({marketId,mint,symbol:"DOOM",usd:.01,sol:.0002,at});
function balance(a:typeof vaultFixture[number],amount:bigint){
 const b=Uint8Array.from(atob(a.data[0]!),c=>c.charCodeAt(0));
 new DataView(b.buffer).setBigUint64(64,amount,true);
 return {...a,data:[btoa(String.fromCharCode(...b)),"base64"]};
}
afterEach(()=>{cleanup();vi.useRealTimers();vi.unstubAllGlobals();});

describe("fast valuation from confirmed reserves",()=>{
 it("verifies the exact pool PDA, token mint, quote and both vaults",async()=>{
   vi.stubGlobal("crypto",webcrypto);
   const v = await verifyReserveTarget(target,poolFixture,vaultFixture[0]);
   expect(v?.accounts).toEqual(["D732mQUJ9ycjf8gpyd2SRY6gn3HJcGeLBzvf3FeKxJM2","37vW5cxfb6xP29FzppPRj4eQQr395HzJNtfLC225ob9Z"]);
   expect(await verifyReserveTarget({...target,address:mint},poolFixture,vaultFixture[0])).toBeNull();
   expect(await verifyReserveTarget({...target,mint:target.address},poolFixture,vaultFixture[0])).toBeNull();
   expect(readReserveSol({...v!,decimals:6},vaultFixture.slice(1))).toBeGreaterThan(0);
   expect(readReserveSol({...v!,decimals:6},[vaultFixture[2],vaultFixture[1]])).toBeNull();
 });
 it("requires a completed SOL curve and exact canonical SOL pool", async () => {
   vi.stubGlobal("crypto",webcrypto);
   const origin = {marketId:"solana:curve:5sFM5A96Uc9xZaULnXX4zCpfWXyxgLtQt2UcdVHS2khq",
     mint:"PrTbtF2f8hobyyCmCrdtY1qJEPGiycC37BrRX7qpump",symbol:"CIES"};
   const destination = "solana:pool:FDU3HNWLC5eLUCBrUQx8XyJAS7rx8TkKL7MxAxWccEuD";
   const modify = (a:typeof cies.curve, offset:number, value:number) => {
     const bytes = Uint8Array.from(atob(a.data[0]!), c=>c.charCodeAt(0));
     bytes[offset]=value;
     return {...a,data:[btoa(String.fromCharCode(...bytes)),"base64"]};
   };
   expect(await verifyReserveMigration(origin,destination,cies.curve,cies.pool)).toBe(true);
   expect(await verifyReserveMigration(origin,destination,modify(cies.curve,48,0),cies.pool)).toBe(false);
   expect(await verifyReserveMigration(origin,destination,modify(cies.curve,83,1),cies.pool)).toBe(false);
   expect(await verifyReserveMigration(origin,destination,cies.curve,modify(cies.pool,9,1))).toBe(false);
   expect(await verifyReserveMigration(origin,destination,cies.curve,modify(cies.pool,75,1))).toBe(false);
   expect(await verifyReserveMigration(origin,destination,cies.curve,{...cies.pool,owner:cies.curve.owner})).toBe(false);
   expect(await verifyReserveMigration(origin,marketId,cies.curve,cies.pool)).toBe(false);
 });
 it("falls back to the indexed mark when stale or for a different exact market",()=>{
   const old=spot(9000), faster={...old,usd:.02};
   expect(preferReserveMarks({[mint]:old},{[mint]:faster},10000)[mint]).toBe(faster);
   expect(preferReserveMarks({[mint]:old},{[mint]:faster},15100)[mint]).toBe(old);
   expect(preferReserveMarks({[mint]:old},{[mint]:{...faster,marketId:"another"}},10000)[mint]).toBe(old);
 });
 it("revalues the open position on consecutive 1.5-second snapshots",async()=>{
   vi.useFakeTimers({toFake:["Date","setInterval","clearInterval","setTimeout","clearTimeout"]});
   vi.stubGlobal("crypto",webcrypto);
   let calls=0, amount=1_000_000_000n;
   const f=vi.fn(async(_url:string,request:RequestInit)=>{
     const size=(JSON.parse(String(request.body)).params[0] as string[]).length;
     calls++;
     const values=size===2&&calls===1?[poolFixture,vaultFixture[0]]:[balance(vaultFixture[1]!,100_000_000n),balance(vaultFixture[2]!,amount)];
     return new Response(JSON.stringify({result:{context:{slot:100+calls},value:values}}));
   });
   vi.stubGlobal("fetch",f);
   const index={[mint]:spot()};
   const hook=renderHook(()=>useReserveMarks([pos],index));
   // WebCrypto uses real worker threads even while the application clock is fake.
   // Wait (bounded) for both cold proof/vault requests before advancing that clock.
   // Two setImmediate callbacks do not guarantee that proof verification has completed.
   await act(async()=>{
     const deadline=performance.now()+1_500;
     while(f.mock.calls.length<2&&performance.now()<deadline) await realDelay(5);
   });
   expect(f).toHaveBeenCalledTimes(2);
   expect(hook.result.current[mint]?.usd).toBeCloseTo(.5);
   await act(async()=>{await vi.advanceTimersByTimeAsync(1500);});
   expect(hook.result.current[mint]?.usd).toBeCloseTo(.5);
   amount=2_000_000_000n;
   await act(async()=>{await vi.advanceTimersByTimeAsync(1500);});
   expect(hook.result.current[mint]?.usd).toBeCloseTo(1);
   expect(f).toHaveBeenCalledTimes(4); // Two cold proof reads, then the same 1.5-second warm cadence.
 });
});

it("starts with the first usable exact conversion and immediately batches proven vaults",async()=>{
 vi.useFakeTimers({toFake:["Date","setInterval","clearInterval","setTimeout","clearTimeout"]});
 vi.stubGlobal("crypto",webcrypto);
 let slot=500;
 const requests:{at:number;addresses:string[];min?:number}[]=[];
 vi.stubGlobal("fetch",vi.fn(async(_url:string,request:RequestInit)=>{
   const [addresses,opts]=JSON.parse(String(request.body)).params;
   requests.push({at:Date.now(),addresses,min:opts.minContextSlot});
   const value=addresses.includes(target.address)
     ? [poolFixture,vaultFixture[0]]
     : [balance(vaultFixture[1]!,100_000_000n),balance(vaultFixture[2]!,1_000_000_000n)];
   return new Response(JSON.stringify({result:{context:{slot:++slot},value}}));
 }));
 const hook=renderHook(({index}:{index:Record<string,PracticeQuote>})=>useReserveMarks([pos],index),{initialProps:{index:{}}});
 await act(async()=>{await vi.advanceTimersByTimeAsync(300);});
 expect(requests).toHaveLength(0);
 const then=Date.now();
 hook.rerender({index:{[mint]:spot()}});
 // WebCrypto uses real worker threads even while the application clock is fake.
 await act(async()=>{
   const deadline=performance.now()+1_500;
   while(requests.length<2&&performance.now()<deadline) await realDelay(5);
 });
 expect(requests).toHaveLength(2);
 expect(requests[0]).toMatchObject({at:then,addresses:[target.address,mint]});
 expect(requests[1]).toMatchObject({at:then,min:501});
 expect(hook.result.current[mint]?.usd).toBeCloseTo(.5);
 await act(async()=>{await vi.advanceTimersByTimeAsync(1499);});
 expect(requests).toHaveLength(2);
 await act(async()=>{await vi.advanceTimersByTimeAsync(1);});
 expect(requests).toHaveLength(3);
});

it("does not pass through fresh reserves backed by expired conversion data",()=>{
 const now=100_000;
 const expired=spot(now-45_001), current=spot(now-2_000);
 const fast={...spot(now-1_000),usd:.02,fxAt:expired.at};
 expect(preferReserveMarks({[mint]:expired},{[mint]:fast},now)[mint]).toBe(expired);
 expect(preferReserveMarks({[mint]:current},{[mint]:fast},now)[mint]).toBe(current);
});
