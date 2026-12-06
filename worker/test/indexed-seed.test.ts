import {test} from "node:test";
import assert from "node:assert/strict";
import {createHistoryService} from "../src/history/service.ts";
import {decodeFinalizedSeedBlock} from "../src/history/indexedSeed.ts";
import {market, tx, eventData, curve, mint} from "./helpers.ts";
const slot=477977842;
const sec=1796516614;
const m=market();
const sign=(id:string,n:number,wrong=false)=>{
 const r=tx(slot,sec,wrong?[]:[eventData({tok:1_000_000n,sol:BigInt(n)*1_000_000_000n,buy:true})],{parentCurve:!wrong});
 return {...r,transaction:{...r.transaction,signatures:[id]}};
};
const a="A".repeat(87),b="B".repeat(87),s="C".repeat(87);
const block={blockTime:sec,transactions:[sign(b,2),sign(s,3,true),sign(a,1)]};
const target={address:curve,mint,kind:"curve" as const,pool:null};
test("finalized seed requires an actual exact address swap as anchor and derives order solely from full block",()=>{
 const rows=decodeFinalizedSeedBlock(target,slot,block,new Set([a]));
 assert.deepEqual(rows.map(x=>[x.signature,x.txIndex,x.price]),[[b,0,2],[a,2,1]]);
 assert.deepEqual(decodeFinalizedSeedBlock(target,slot,block,new Set([s])),[]);
 assert.deepEqual(decodeFinalizedSeedBlock(target,slot,{...block,transactions:[...block.transactions,block.transactions[0]]},new Set([a])),[]);
 assert.deepEqual(decodeFinalizedSeedBlock({...target,kind:"amm"},slot,block,new Set([a])),[]);
});
test("empty native scan can gain true chart-only seconds from a capped finalized read, with no false complete coverage",async()=>{
 let now=1_800_000_000_000;
 const methods:unknown[]=[];
 const svc=createHistoryService({now:()=>now,later:()=>{},coolingDown:()=>false,
 indexedHints:async()=>[{signature:a,slot}],
 rpc:async<T,>(method:string,args:unknown[],priority?:number):Promise<T>=>{
  methods.push([method,priority]);
  if(method==="getSignaturesForAddress")return [] as T;
  assert.equal(method,"getBlock");
  assert.equal(args[0],slot);
  assert.equal((args[1] as any).commitment,"finalized");
  return block as T;
 }});
 svc.history(m,m.id,1);
 await svc._inflight(m.id);
 svc.history(m,m.id,1);
 await new Promise(setImmediate);
 const r=svc.history(m,m.id,1);
 assert.equal(r.swaps,2);
 assert.equal(r.coverage,"incomplete");
 assert.equal(r.provisionalSwaps,0);
 assert.deepEqual(r.candles.map(x=>[x.t,x.o,x.c,x.buys]),[[sec,2,1,2]]);
 assert.deepEqual(methods,[["getSignaturesForAddress",1],["getBlock",1]]);
 assert.equal(svc.stats.indexedSeedSwaps,2);
});
